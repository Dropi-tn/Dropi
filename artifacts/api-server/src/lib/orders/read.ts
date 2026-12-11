import { and, asc, desc, eq, lt, or, sql, type SQL } from "drizzle-orm";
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

export async function listOrders(customerId: string, limit: number, cursor?: string) {
  const after = cursor === undefined ? undefined : decodeCursor(cursor);
  if (after === null) throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["cursor"] });
  const rows = await selectOrders(
    and(
      eq(ordersTable.customerId, customerId),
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
