import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { db, ordersTable, slotsTable } from "@workspace/db";
import { ApiHttpError, notFound } from "../api-error";
import type { Flags } from "../flags";
import { applyTransition } from "./apply-transition";
import { getOrder } from "./read";

// The customer cancels or reschedules their own order before pickup (#153, epic #13).
// Both are allowed until `change_cutoff_minutes` before the current pickup slot
// starts. Cancelling goes through applyTransition() (lifecycle, optimistic locking,
// timeline, slot place released in the same transaction). Rescheduling keeps the
// status: the place moves from the old slot to the new one in ONE transaction, with
// the same guarded UPDATE as booking (#147), so a slot can never be overbooked.

const conflict = (reason: string, message: string, details: Record<string, unknown> = {}) =>
  new ApiHttpError(409, "conflict", message, { reason, ...details });
const cutoffPassed = (cutoffMinutes: number) =>
  conflict("cutoff_passed", "It is too late to change this order. Please call us.", { cutoffMinutes });

/** True when `now` is past the cutoff before the slot starts (orders without a slot have none). */
const pastCutoff = (slotStartsAt: Date | null, now: Date, cutoffMinutes: number) =>
  slotStartsAt !== null && now.getTime() > slotStartsAt.getTime() - cutoffMinutes * 60_000;

async function ownOrderWithSlot(customerId: string, orderId: string) {
  const [row] = await db
    .select({ order: ordersTable, slotStartsAt: slotsTable.startsAt })
    .from(ordersTable)
    .leftJoin(slotsTable, eq(slotsTable.id, ordersTable.slotId))
    .where(and(eq(ordersTable.id, orderId), eq(ordersTable.customerId, customerId)));
  if (!row) throw notFound();
  return row;
}

type CancelInput = { orderId: string; expectedVersion: number; reason?: string };

export async function cancelOwnOrder(customerId: string, input: CancelInput, flags: Flags, now = new Date()) {
  const { order, slotStartsAt } = await ownOrderWithSlot(customerId, input.orderId);
  // Only for an order that could still be cancelled: otherwise the lifecycle answers.
  if ((order.status === "booked" || order.status === "assigned") && pastCutoff(slotStartsAt, now, flags.change_cutoff_minutes)) {
    throw cutoffPassed(flags.change_cutoff_minutes);
  }
  await applyTransition({
    orderId: order.id,
    expectedVersion: input.expectedVersion,
    to: "cancelled",
    reason: input.reason ?? "customer_cancelled",
    actor: { role: "customer", userId: customerId },
  });
  return getOrder(customerId, order.id);
}

type RescheduleInput = { orderId: string; expectedVersion: number; slotId: string };

export async function rescheduleOwnOrder(customerId: string, input: RescheduleInput, flags: Flags, now = new Date()) {
  const newSlotId = Number(input.slotId);
  await db.transaction(async (tx) => {
    // Lock the order: a concurrent cancel or reschedule waits, then sees the new version.
    const [order] = await tx
      .select()
      .from(ordersTable)
      .where(and(eq(ordersTable.id, input.orderId), eq(ordersTable.customerId, customerId)))
      .for("update");
    if (!order) throw notFound();
    if (order.version !== input.expectedVersion) {
      throw conflict("stale_version", "This order has changed. Please reload it.", { version: order.version });
    }
    if (order.status !== "booked") {
      throw conflict("not_reschedulable", "This order can no longer be moved. Please call us.", { status: order.status });
    }
    const [current] =
      order.slotId === null
        ? [null]
        : await tx.select({ startsAt: slotsTable.startsAt }).from(slotsTable).where(eq(slotsTable.id, order.slotId));
    if (pastCutoff(current?.startsAt ?? null, now, flags.change_cutoff_minutes)) throw cutoffPassed(flags.change_cutoff_minutes);
    const invalidSlot = () => new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["slotId"] });
    if (order.slotId === newSlotId) throw invalidSlot();

    // The new slot must leave the customer the same chance to change their mind: it
    // starts after the cutoff, otherwise the order would be frozen at once (review #391).
    const earliest = new Date(now.getTime() + flags.change_cutoff_minutes * 60_000);
    // Claim a place in the new slot: pickup zone only, after the cutoff, below capacity.
    const [claimed] = await tx
      .update(slotsTable)
      .set({ booked: sql`${slotsTable.booked} + 1` })
      .where(
        and(
          eq(slotsTable.id, newSlotId),
          eq(slotsTable.zoneId, order.pickupZoneId),
          gt(slotsTable.startsAt, earliest),
          lt(slotsTable.booked, slotsTable.capacity),
          isNull(slotsTable.closedAt), // a closed slot takes no booking (#469)
        ),
      )
      .returning({ id: slotsTable.id });
    if (!claimed) {
      const [slot] = await tx
        .select({ zoneId: slotsTable.zoneId, startsAt: slotsTable.startsAt })
        .from(slotsTable)
        .where(eq(slotsTable.id, newSlotId));
      if (!slot || slot.zoneId !== order.pickupZoneId || slot.startsAt <= now) throw invalidSlot();
      if (slot.startsAt <= earliest) {
        throw new ApiHttpError(400, "validation_failed", "This slot starts too soon. Please choose a later one.", {
          invalid: ["slotId"],
          reason: "slot_too_soon",
          cutoffMinutes: flags.change_cutoff_minutes,
        });
      }
      throw conflict("slot_full", "This pickup slot is full. Please choose another one.");
    }
    if (order.slotId !== null) {
      await tx
        .update(slotsTable)
        .set({ booked: sql`${slotsTable.booked} - 1` })
        .where(and(eq(slotsTable.id, order.slotId), sql`${slotsTable.booked} > 0`));
    }
    await tx
      .update(ordersTable)
      .set({ slotId: newSlotId, version: sql`${ordersTable.version} + 1`, updatedAt: new Date() })
      .where(eq(ordersTable.id, order.id));
  });
  return getOrder(customerId, input.orderId);
}
