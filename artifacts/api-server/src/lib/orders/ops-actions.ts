import type { Request } from "express";
import { and, asc, eq, sql } from "drizzle-orm";
import { couriersTable, db, ordersTable, zonesTable, type Order, type OrderStatus } from "@workspace/db";
import { ApiHttpError, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";
import { applyTransition } from "./apply-transition";

// Ops actions on orders for the ops-assisted pilot (#158): assign or reassign a
// courier, and change a status on a courier's or customer's behalf. Status changes go
// through applyTransition() (#143: lifecycle map, optimistic locking, timeline row,
// webhooks, audit). A reassignment keeps the status, so it is not a timeline event:
// it bumps the version under the same lock and is audited as `order.reassign`.

export type OpsActor = { userId: string; role: "ops" | "admin" };

const conflict = (reason: string, details: Record<string, unknown> = {}) =>
  new ApiHttpError(409, "conflict", "This order has changed or cannot move to that status.", { reason, ...details });

/** What an ops action answers (`OpsOrderChange`): no personal data. */
export const toOpsChange = (order: Order) => ({
  id: order.id,
  status: order.status,
  version: order.version,
  courierId: order.courierId,
  updatedAt: order.updatedAt,
});

/** The active couriers, by name, with their home zone code. */
export async function listActiveCouriers() {
  const items = await db
    .select({ id: couriersTable.id, name: couriersTable.name, zoneCode: zonesTable.code })
    .from(couriersTable)
    .leftJoin(zonesTable, eq(zonesTable.id, couriersTable.zoneId))
    .where(eq(couriersTable.active, true))
    .orderBy(asc(couriersTable.name), asc(couriersTable.id));
  return { items };
}

type AssignInput = { orderId: string; courierId: string; expectedVersion: number; reason?: string };

/** `booked` → `assigned` to the courier, or an `assigned` order moved to another courier. */
export async function assignCourier(input: AssignInput, actor: OpsActor, req?: Pick<Request, "id">): Promise<Order> {
  const [current] = await db.select({ status: ordersTable.status }).from(ordersTable).where(eq(ordersTable.id, input.orderId));
  if (!current) throw notFound();
  if (current.status !== "assigned") {
    // booked → assigned, or a 409 `transition_not_allowed` from the lifecycle map.
    return applyTransition(
      {
        orderId: input.orderId,
        expectedVersion: input.expectedVersion,
        to: "assigned",
        courierId: input.courierId,
        reason: input.reason,
        actor,
      },
      req,
    );
  }
  return reassign(input, actor, req);
}

async function reassign(input: AssignInput, actor: OpsActor, req?: Pick<Request, "id">): Promise<Order> {
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(ordersTable).where(eq(ordersTable.id, input.orderId));
    if (!order) throw notFound();
    // The status may have moved between the first read and this transaction.
    if (order.status !== "assigned") throw conflict("stale_version", { version: order.version });
    if (order.courierId === input.courierId) throw conflict("already_assigned");
    // FOR SHARE (#498): waits for an offboarding that holds the courier (FOR UPDATE, #402)
    // and then sees `active = false`; an offboarding that starts later counts this job.
    const [courier] = await tx
      .select({ active: couriersTable.active })
      .from(couriersTable)
      .where(eq(couriersTable.id, input.courierId))
      .for("share");
    if (!courier?.active) throw conflict("courier_unavailable");

    const [updated] = await tx
      .update(ordersTable)
      .set({ courierId: input.courierId, version: sql`${ordersTable.version} + 1`, updatedAt: new Date() })
      .where(
        and(
          eq(ordersTable.id, input.orderId),
          eq(ordersTable.status, "assigned"),
          eq(ordersTable.version, input.expectedVersion),
        ),
      )
      .returning();
    if (!updated) throw conflict("stale_version", { version: order.version });

    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "order.reassign",
        entityType: "order",
        entityId: order.id,
        summary: {
          fromCourierId: order.courierId,
          toCourierId: input.courierId,
          reason: input.reason ?? null,
          version: updated.version,
        },
      },
      req,
    );
    return updated;
  });
}

type StatusInput = { orderId: string; to: Exclude<OrderStatus, "assigned">; expectedVersion: number; reason: string };

/** A status change on a courier's or customer's behalf (pickup, delivery, failed attempt, return, unassign, cancel). */
export function setStatusAsOps(input: StatusInput, actor: OpsActor, req?: Pick<Request, "id">): Promise<Order> {
  return applyTransition(
    { orderId: input.orderId, expectedVersion: input.expectedVersion, to: input.to, reason: input.reason, actor },
    req,
  );
}
