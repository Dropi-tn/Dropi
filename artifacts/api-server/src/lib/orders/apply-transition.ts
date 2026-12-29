import type { Request } from "express";
import { and, eq, sql } from "drizzle-orm";
import { couriersTable, db, orderEventsTable, ordersTable, slotsTable, type Order, type OrderStatus } from "@workspace/db";
import { ApiHttpError, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";
import { enqueueOutbox, type EnqueueOutboxInput } from "../outbox";
import { expireTrackingTokens } from "../tracking";
import { flags } from "../flags";
import { enqueueOrderStatusChanged } from "../webhooks";
import { postReturnFee } from "../cash/ledger";
import {
  canRetryDelivery,
  canTransition,
  FINAL_STATUSES,
  MAX_DELIVERY_ATTEMPTS,
  returnFeeMillimes,
  type TransitionRole,
} from "./transitions";

// Applies one status change (#143): checks the transition map and who the actor is
// for this order, then in ONE transaction updates the order only if it still has the
// status and version the caller saw (optimistic locking), appends the order_events
// row, enqueues the caller's messages in the outbox, releases the slot place of a
// cancelled order (#153) and, for staff acting on someone else's order, writes an
// audit event. Two concurrent changes: exactly one wins; the
// other gets 409 (`stale_version`) and nothing of it is written.
//
// Delivery attempts (#468): each `failed_attempt` counts one, a retry after the last
// one is refused (409 `attempts_exhausted`), and `returned` sets the return fee once,
// posts it to the ledger (with the `courier_cash` setting, like cash collections) and
// audits it.

export type TransitionActor = { role: TransitionRole; userId: string | null };

export type TransitionInput = {
  orderId: string;
  /** The version the caller read (from GET); a different current version is a 409. */
  expectedVersion: number;
  to: OrderStatus;
  actor: TransitionActor;
  /** Required when moving to `assigned`: the courier, who must exist and be active. */
  courierId?: string;
  /** A code such as `recipient_absent` (no free text: order_events holds no personal data). */
  reason?: string;
  /** Messages to send if and only if the change commits (dedupe keys are the caller's). */
  outbox?: EnqueueOutboxInput[];
};

const conflict = (reason: string, details: Record<string, unknown> = {}) =>
  new ApiHttpError(409, "conflict", "This order has changed or cannot move to that status.", { reason, ...details });

const STAFF_ROLES: readonly TransitionRole[] = ["ops", "admin"];

export async function applyTransition(input: TransitionInput, req?: Pick<Request, "id">): Promise<Order> {
  const { orderId, expectedVersion, to, actor } = input;
  if (actor.role !== "system" && actor.userId === null) throw new Error("applyTransition: a user actor needs a userId");

  // Read before the transaction: on a cache miss the flag reader needs its own pool
  // connection, which must never be awaited while this transaction holds one.
  const currentFlags = await flags.get();
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(ordersTable).where(eq(ordersTable.id, orderId));
    if (!current) throw notFound();
    await assertActorMayAct(tx, current, actor);
    if (!canTransition(current.status, to, actor.role)) {
      throw conflict("transition_not_allowed", { from: current.status, to });
    }
    if (to === "assigned") {
      if (!input.courierId) throw new Error("applyTransition: moving to `assigned` needs a courierId");
      // FOR SHARE (#498): an offboarding in progress (FOR UPDATE, #402) is waited for, so a
      // courier being taken off duty never gets a job that its `openJobs` didn't count.
      const [courier] = await tx
        .select({ active: couriersTable.active })
        .from(couriersTable)
        .where(eq(couriersTable.id, input.courierId))
        .for("share");
      if (!courier?.active) throw conflict("courier_unavailable");
    }
    if (current.status === "failed_attempt" && to === "in_transit" && !canRetryDelivery(current.deliveryAttempts)) {
      throw conflict("attempts_exhausted", {
        deliveryAttempts: current.deliveryAttempts,
        maxDeliveryAttempts: MAX_DELIVERY_ATTEMPTS,
      });
    }
    // Set once: `returned` is final, so an order is returned at most once.
    const returnFee =
      to === "returned"
        ? (current.returnFeeMillimes ?? returnFeeMillimes(current.priceMillimes, currentFlags.return_fee_percent))
        : null;

    const [updated] = await tx
      .update(ordersTable)
      .set({
        status: to,
        version: sql`${ordersTable.version} + 1`,
        updatedAt: new Date(),
        // Assigning sets the courier; back to `booked` (unassign) frees it.
        ...(to === "assigned" ? { courierId: input.courierId } : {}),
        ...(to === "booked" ? { courierId: null } : {}),
        ...(to === "failed_attempt" ? { deliveryAttempts: sql`${ordersTable.deliveryAttempts} + 1` } : {}),
        ...(returnFee !== null ? { returnFeeMillimes: returnFee } : {}),
      })
      .where(and(eq(ordersTable.id, orderId), eq(ordersTable.status, current.status), eq(ordersTable.version, expectedVersion)))
      .returning();
    if (!updated) throw conflict("stale_version", { version: current.version });

    // The winner of the version check is the only writer of this order now, so the
    // next seq is free; the unique (order_id, seq) still guards against bugs.
    const [{ next }] = await tx
      .select({ next: sql<number>`coalesce(max(${orderEventsTable.seq}), 0) + 1` })
      .from(orderEventsTable)
      .where(eq(orderEventsTable.orderId, orderId));
    const [event] = await tx
      .insert(orderEventsTable)
      .values({
        orderId,
        seq: Number(next),
        fromStatus: current.status,
        toStatus: to,
        actorId: actor.userId,
        actorRole: actor.role,
        reason: input.reason ?? null,
      })
      .returning({ id: orderEventsTable.id, at: orderEventsTable.at });

    // Shop webhooks (#194, ADR 0021 §5): enqueued only if this change commits.
    await enqueueOrderStatusChanged(
      tx,
      {
        order: updated,
        previousStatus: current.status,
        orderEventId: event.id,
        occurredAt: event.at,
      },
      { flags: currentFlags },
    );
    for (const message of input.outbox ?? []) await enqueueOutbox(tx, message);
    // A cancelled order gives its pickup slot place back (#153), whoever cancels it.
    // Cancelling is only possible before pickup, so the place is still counted.
    if (to === "cancelled" && current.slotId !== null) {
      await tx
        .update(slotsTable)
        .set({ booked: sql`${slotsTable.booked} - 1` })
        .where(and(eq(slotsTable.id, current.slotId), sql`${slotsTable.booked} > 0`));
    }
    // The return fee (#468): in the ledger with cash on, and always audited.
    if (returnFee !== null) {
      if (currentFlags.courier_cash) await postReturnFee(tx, updated, returnFee, actor.userId);
      await recordAuditEvent(
        tx,
        {
          actorId: actor.userId,
          actorRole: actor.role,
          action: "order.return_fee",
          entityType: "order",
          entityId: orderId,
          summary: {
            returnFeeMillimes: returnFee,
            percent: currentFlags.return_fee_percent,
            priceMillimes: current.priceMillimes,
            deliveryAttempts: updated.deliveryAttempts,
            ledger: currentFlags.courier_cash,
          },
        },
        req,
      );
    }
    // Final status: tracking links keep working TRACKING_TTL_DAYS more, then stop (#103).
    if (FINAL_STATUSES.includes(to)) await expireTrackingTokens(tx, orderId);
    // Staff changing a status on someone's behalf is a sensitive action (#98).
    if (STAFF_ROLES.includes(actor.role)) {
      await recordAuditEvent(
        tx,
        {
          actorId: actor.userId,
          actorRole: actor.role,
          action: "order.status",
          entityType: "order",
          entityId: orderId,
          summary: {
            from: current.status,
            to,
            reason: input.reason ?? null,
            version: updated.version,
            ...(to === "assigned" ? { courierId: input.courierId } : {}),
          },
        },
        req,
      );
    }
    return updated;
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The customer must own the order and the courier must be the one assigned to it.
 * Anything else answers 404, like an order that does not exist (ADR 0006/0007).
 * Staff and system act on any order; their role itself is checked by the route.
 */
async function assertActorMayAct(tx: Tx, order: Order, actor: TransitionActor): Promise<void> {
  if (actor.role === "customer" && order.customerId !== actor.userId) throw notFound();
  if (actor.role === "courier") {
    if (!order.courierId || !actor.userId) throw notFound();
    const [courier] = await tx
      .select({ id: couriersTable.id })
      .from(couriersTable)
      .where(and(eq(couriersTable.id, order.courierId), eq(couriersTable.userId, actor.userId)));
    if (!courier) throw notFound();
  }
}
