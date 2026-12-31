import { and, asc, desc, eq, lt, notInArray, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, orderEventsTable, ordersTable, slotsTable, zonesTable } from "@workspace/db";
import { ApiHttpError, notFound } from "../api-error";
import { decodeCursor, encodeCursor } from "../pagination";
import { toOrderView } from "./view";

// The customer's own orders (#148): list (newest first, cursor), one order and its
// timeline. Every query is scoped to the owner; another user's order is a 404.

// Built on first use, not at import (unit tests mock @workspace/db).
const createdMs = () => sql`date_trunc('milliseconds', ${ordersTable.createdAt})`;

function selectOrders(where: SQL | undefined) {
  const pickupZone = alias(zonesTable, "pickup_zone");
  const dropoffZone = alias(zonesTable, "dropoff_zone");
  return db
    .select({
      order: ordersTable,
      pickupZoneCode: pickupZone.code,
      deliveryZoneCode: dropoffZone.code,
      slot: { id: slotsTable.id, startsAt: slotsTable.startsAt, endsAt: slotsTable.endsAt },
    })
    .from(ordersTable)
    .innerJoin(pickupZone, eq(pickupZone.id, ordersTable.pickupZoneId))
    .innerJoin(dropoffZone, eq(dropoffZone.id, ordersTable.dropoffZoneId))
    .leftJoin(slotsTable, eq(slotsTable.id, ordersTable.slotId))
    .where(where);
}

type Row = Awaited<ReturnType<typeof selectOrders>>[number];
const view = (r: Row) =>
  toOrderView(r.order, { pickupZoneCode: r.pickupZoneCode, deliveryZoneCode: r.deliveryZoneCode, slot: r.slot });

/** Part of the customer's orders (#684): still moving, or waiting after a failed attempt. */
export type OrdersView = "active" | "attention";
const inView = (which: OrdersView | undefined) =>
  which === "active"
    ? notInArray(ordersTable.status, ["delivered", "returned", "cancelled"])
    : which === "attention"
      ? eq(ordersTable.status, "failed_attempt")
      : undefined;

export async function listOrders(customerId: string, limit: number, cursor?: string, which?: OrdersView) {
  const after = cursor === undefined ? undefined : decodeCursor(cursor);
  if (after === null) throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["cursor"] });
  const rows = await selectOrders(
    and(
      eq(ordersTable.customerId, customerId),
      inView(which),
      after
        ? or(
            lt(createdMs(), after.createdAt.toISOString()),
            and(eq(createdMs(), after.createdAt.toISOString()), lt(ordersTable.id, after.id)),
          )
        : undefined,
    ),
  )
    .orderBy(desc(createdMs()), desc(ordersTable.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items: items.map(view),
    nextCursor: rows.length > limit && last ? encodeCursor(last.order.createdAt, last.order.id) : null,
  };
}

export async function getOrder(customerId: string, orderId: string) {
  const [row] = await selectOrders(and(eq(ordersTable.id, orderId), eq(ordersTable.customerId, customerId)));
  if (!row) throw notFound();
  return view(row);
}

export async function listOrderEvents(customerId: string, orderId: string) {
  const [owned] = await db
    .select({ id: ordersTable.id })
    .from(ordersTable)
    .where(and(eq(ordersTable.id, orderId), eq(ordersTable.customerId, customerId)));
  if (!owned) throw notFound();
  const items = await db
    .select({
      seq: orderEventsTable.seq,
      fromStatus: orderEventsTable.fromStatus,
      toStatus: orderEventsTable.toStatus,
      actorRole: orderEventsTable.actorRole,
      reason: orderEventsTable.reason,
      at: orderEventsTable.at,
    })
    .from(orderEventsTable)
    .where(eq(orderEventsTable.orderId, orderId))
    .orderBy(asc(orderEventsTable.seq));
  return { items };
}

// bigint, not int: a large shop's cash over 30 days can pass int4's 2.1 billion millimes.
const N = (q: SQL) => sql<number>`coalesce(${q}, 0)::bigint`.mapWith(Number);

/** The caller's figures for the home dashboard (#645): two scans of their own orders, nothing else. */
export async function summarizeOrders(customerId: string) {
  const o = ordersTable;
  const [open] = await db
    .select({
      inProgress: N(sql`count(*) filter (where ${o.status} in ('booked', 'assigned', 'picked_up', 'in_transit'))`),
      needsAttention: N(sql`count(*) filter (where ${o.status} = 'failed_attempt')`),
      codInProgressMillimes: N(
        sql`sum(${o.codMillimes}) filter (where ${o.status} not in ('delivered', 'returned', 'cancelled'))`,
      ),
    })
    .from(o)
    .where(eq(o.customerId, customerId));
  // Delivered in the last 30 days, by the time of the `delivered` event (not the last update of the row).
  const [delivered] = await db
    .select({ count: N(sql`count(*)`), codMillimes: N(sql`sum(${o.codMillimes})`) })
    .from(o)
    .where(
      and(
        eq(o.customerId, customerId),
        eq(o.status, "delivered"),
        sql`exists (select 1 from ${orderEventsTable} e where e.order_id = ${o.id} and e.to_status = 'delivered' and e.at >= now() - interval '30 days')`,
      ),
    );
  return {
    inProgress: open?.inProgress ?? 0,
    needsAttention: open?.needsAttention ?? 0,
    deliveredLast30Days: delivered?.count ?? 0,
    codInProgressMillimes: open?.codInProgressMillimes ?? 0,
    codDeliveredLast30DaysMillimes: delivered?.codMillimes ?? 0,
  };
}
