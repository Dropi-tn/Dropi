import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { couriersTable, db, ordersTable, shiftsTable, slotsTable, type Order, type OrderStatus } from "@workspace/db";
import { ApiHttpError, forbidden, notFound } from "../api-error";
import { isUniqueViolation } from "../db-errors";
import { applyTransition } from "../orders/apply-transition";
import { flags } from "../flags";
import { amountDueMillimes, collectAtReturnMillimes, pickupFeeMillimes } from "../orders/amounts";
import { MAX_DELIVERY_ATTEMPTS } from "../orders/transitions";
import { checkDeliveryCode } from "../tracking";

// The courier app's API (#177, ADR 0014): shifts, the courier's current jobs and
// the field status changes (pickup, departure, delivery, failed attempt, return).
// Status changes go through applyTransition() (#143), which checks that the order
// is assigned to this courier (404 otherwise), the lifecycle and the version.

/** Orders a courier is still working on. */
export const ACTIVE_JOB_STATUSES: OrderStatus[] = ["assigned", "picked_up", "in_transit", "failed_attempt"];

const conflict = (reason: string, message: string, details: Record<string, unknown> = {}) =>
  new ApiHttpError(409, "conflict", message, { reason, ...details });

/** The active courier profile linked to the signed-in user, or 403. */
export async function courierOf(userId: string): Promise<{ id: string }> {
  const [courier] = await db
    .select({ id: couriersTable.id })
    .from(couriersTable)
    .where(and(eq(couriersTable.userId, userId), eq(couriersTable.active, true)));
  if (!courier) throw forbidden("No active courier profile is linked to this account.", { reason: "courier_profile_missing" });
  return courier;
}

const toShift = (s: { id: number; startedAt: Date; endedAt: Date | null }) => ({
  id: String(s.id),
  startedAt: s.startedAt,
  endedAt: s.endedAt,
});

async function openShift(courierId: string) {
  const [shift] = await db
    .select()
    .from(shiftsTable)
    .where(and(eq(shiftsTable.courierId, courierId), isNull(shiftsTable.endedAt)));
  return shift ?? null;
}

export async function startShift(courierId: string) {
  try {
    const [shift] = await db.insert(shiftsTable).values({ courierId }).returning();
    return toShift(shift);
  } catch (err) {
    if (isUniqueViolation(err, "shifts_courier_open_unique")) throw conflict("shift_open", "A shift is already open.");
    throw err;
  }
}

export async function endShift(courierId: string) {
  const [shift] = await db
    .update(shiftsTable)
    // greatest(): a shift started and ended within the same instant still satisfies end > start.
    .set({ endedAt: sql`greatest(now(), ${shiftsTable.startedAt} + interval '1 millisecond')` })
    .where(and(eq(shiftsTable.courierId, courierId), isNull(shiftsTable.endedAt)))
    .returning();
  if (!shift) throw conflict("no_open_shift", "No shift is open.");
  return toShift(shift);
}

type JobRow = { order: Order; slot: { id: number; startsAt: Date; endsAt: Date } | null };
const toJob =
  (returnFeePercent: number) =>
  ({ order, slot }: JobRow) => ({
    id: order.id,
    publicCode: order.publicCode,
    status: order.status,
    version: order.version,
    pickup: order.pickup,
    delivery: order.dropoff,
    slot: slot ? { id: String(slot.id), startsAt: slot.startsAt, endsAt: slot.endsAt } : null,
    size: order.size,
    weightBracket: order.weightBracket,
    codMillimes: order.codMillimes,
    payer: order.payer,
    collectAtPickupMillimes: pickupFeeMillimes(order),
    collectAtDeliveryMillimes: amountDueMillimes(order),
    pickupFeeCollectedAt: order.feeCollectedAt,
    needsDeliveryCode: order.deliveryCodeHash !== null,
    deliveryAttempts: order.deliveryAttempts,
    maxDeliveryAttempts: MAX_DELIVERY_ATTEMPTS,
    collectAtReturnMillimes: collectAtReturnMillimes(order, returnFeePercent),
  });

const selectJobs = () =>
  db
    .select({ order: ordersTable, slot: { id: slotsTable.id, startsAt: slotsTable.startsAt, endsAt: slotsTable.endsAt } })
    .from(ordersTable)
    .leftJoin(slotsTable, eq(slotsTable.id, ordersTable.slotId));

export async function listJobs(courierId: string) {
  const [shift, rows, current] = await Promise.all([
    openShift(courierId),
    selectJobs()
      .where(and(eq(ordersTable.courierId, courierId), inArray(ordersTable.status, ACTIVE_JOB_STATUSES)))
      .orderBy(sql`${slotsTable.startsAt} asc nulls last`, asc(ordersTable.createdAt)),
    flags.get(),
  ]);
  return { shift: shift ? toShift(shift) : null, items: rows.map(toJob(current.return_fee_percent)) };
}

export type CourierStatusChange = {
  orderId: string;
  to: "picked_up" | "in_transit" | "delivered" | "failed_attempt" | "returned";
  expectedVersion: number;
  deliveryCode?: string;
  reason?: string;
};

export async function setJobStatus(userId: string, courierId: string, input: CourierStatusChange) {
  if ((input.to === "failed_attempt" || input.to === "returned") && !input.reason) {
    throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["reason"] });
  }
  // The shift check is not part of the transition's transaction: a shift ended a moment
  // before still lets this change through. Accepted: shifts are for planning, not access.
  if (!(await openShift(courierId))) throw conflict("not_on_shift", "Start your shift first.");
  const [order] = await db
    .select({ courierId: ordersTable.courierId, status: ordersTable.status, codeHash: ordersTable.deliveryCodeHash })
    .from(ordersTable)
    .where(eq(ordersTable.id, input.orderId));
  // Not this courier's order: the same answer as an order that does not exist.
  if (!order || order.courierId !== courierId) throw notFound();

  // Whenever the order has a code, delivering needs it, whatever status was read above:
  // that read is outside the transition's transaction, so a concurrent change (a retry
  // to in_transit, an ops action) must not let a delivery skip the check (review #396).
  if (input.to === "delivered" && order.codeHash !== null) {
    if (!input.deliveryCode) {
      throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["deliveryCode"] });
    }
    const check = await checkDeliveryCode(input.orderId, input.deliveryCode, { userId, role: "courier" });
    if (!check.ok) {
      throw conflict("wrong_delivery_code", "This code is not right.", { attemptsLeft: check.attemptsLeft });
    }
  }
  const updated = await applyTransition({
    orderId: input.orderId,
    expectedVersion: input.expectedVersion,
    to: input.to,
    reason: input.reason,
    actor: { role: "courier", userId },
  });
  // No contact data: this answer is stored with the Idempotency-Key for 48 h and
  // replayed, also after the job is finished (review on #396). The app refetches
  // GET /v1/courier/jobs for the details.
  return { id: updated.id, status: updated.status, version: updated.version };
}
