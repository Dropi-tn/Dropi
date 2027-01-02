import { and, desc, eq, gte, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, ordersTable, slotsTable, zonesTable, type Order, type OrderPayer, type OrderStatus } from "@workspace/db";
import { ApiHttpError } from "../api-error";
import { flags } from "../flags";
import { maskAddress } from "../privacy/mask";
import { amountDueMillimes, collectAtReturnMillimes } from "./amounts";
import { MAX_DELIVERY_ATTEMPTS } from "./transitions";

// The ops console's order list (#156, used by #159): every customer's orders, most
// recently changed first, with masked contacts (#104). Polling: the caller keeps the
// `asOf` of a refresh's first page and sends it back as `updatedSince`.

/**
 * How far `asOf` lags behind now. Orders are stamped with the writer's clock before
 * its transaction commits, so a change can become visible with an `updatedAt`
 * slightly in the past; the overlap re-sends those instead of missing them. Clients
 * keep the copy with the highest `version`.
 */
export const POLL_OVERLAP_MS = 30_000;

export type OpsOrderFilters = {
  status?: OrderStatus;
  zone?: string;
  /** Who pays the delivery (ADR 0025, #465). */
  payer?: OrderPayer;
  /** The order's public code, exact but in any letter case (#636). */
  code?: string;
  /** A day in Tunis (UTC+1, no daylight saving), YYYY-MM-DD: the pickup slot's day. */
  date?: string;
  updatedSince?: Date;
  limit: number;
  cursor?: string;
};

// Cursor: base64url("<updated_at with microseconds, UTC>|<id>") of the last item. It
// keeps Postgres's microseconds (a JS Date has milliseconds), so the list can order
// by the raw column and `orders_updated_idx` / `orders_status_updated_idx` serve both
// the filters and the sort.
const CURSOR_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const encodeOpsCursor = (updatedAt: string, id: string) => Buffer.from(`${updatedAt}|${id}`).toString("base64url");
function decodeOpsCursor(cursor: string): { updatedAt: string; id: string } | null {
  const [updatedAt, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  if (!CURSOR_TS.test(updatedAt ?? "") || !/^[0-9a-f-]{36}$/i.test(id ?? "")) return null;
  return { updatedAt: updatedAt!, id: id! };
}

const invalid = (path: string) => new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: [path] });

/** [start, end) of a Tunis calendar day, or a 400 for a date that does not exist ("2026-02-30"). */
function tunisDay(date: string): [Date, Date] {
  const calendar = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== date) throw invalid("date");
  const from = new Date(`${date}T00:00:00+01:00`);
  return [from, new Date(from.getTime() + 24 * 60 * 60 * 1000)];
}

/**
 * Orders with their zone codes and slot, for staff lists (ops list here, support
 * search #185). Callers add `where`, `orderBy` and `limit`; map rows with toOpsOrder().
 * `cursorTs` is `updated_at` with microseconds (UTC), for the ops list cursor.
 */
export function selectMaskedOrders() {
  const pickupZone = alias(zonesTable, "pickup_zone");
  const dropoffZone = alias(zonesTable, "dropoff_zone");
  const query = db
    .select({
      order: ordersTable,
      cursorTs: sql<string>`to_char(${ordersTable.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      pickupZoneCode: pickupZone.code,
      deliveryZoneCode: dropoffZone.code,
      slot: { id: slotsTable.id, startsAt: slotsTable.startsAt, endsAt: slotsTable.endsAt },
    })
    .from(ordersTable)
    .innerJoin(pickupZone, eq(pickupZone.id, ordersTable.pickupZoneId))
    .innerJoin(dropoffZone, eq(dropoffZone.id, ordersTable.dropoffZoneId))
    .leftJoin(slotsTable, eq(slotsTable.id, ordersTable.slotId));
  return { pickupZone, dropoffZone, query };
}

type MaskedRow = {
  order: Order;
  pickupZoneCode: string;
  deliveryZoneCode: string;
  slot: { id: number; startsAt: Date; endsAt: Date } | null;
};

/** The `OpsOrder` shape: contacts masked (#104). `returnFeePercent` is the `return_fee_percent` setting. */
export const toOpsOrder =
  (returnFeePercent: number) =>
  ({ order, pickupZoneCode, deliveryZoneCode, slot }: MaskedRow) => ({
    id: order.id,
    publicCode: order.publicCode,
    status: order.status,
    version: order.version,
    courierId: order.courierId,
    pickupZoneCode,
    deliveryZoneCode,
    pickup: maskAddress(order.pickup),
    delivery: maskAddress(order.dropoff),
    slot: slot ? { id: String(slot.id), startsAt: slot.startsAt, endsAt: slot.endsAt } : null,
    size: order.size,
    weightBracket: order.weightBracket,
    priceMillimes: order.priceMillimes,
    codMillimes: order.codMillimes,
    payer: order.payer,
    amountDueMillimes: amountDueMillimes(order),
    deliveryAttempts: order.deliveryAttempts,
    maxDeliveryAttempts: MAX_DELIVERY_ATTEMPTS,
    returnFeeMillimes: order.returnFeeMillimes,
    collectAtReturnMillimes: collectAtReturnMillimes(order, returnFeePercent),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  });

export async function listOpsOrders(filters: OpsOrderFilters, now: Date = new Date()) {
  const after = filters.cursor === undefined ? undefined : decodeOpsCursor(filters.cursor);
  if (after === null) throw invalid("cursor");
  const day = filters.date === undefined ? undefined : tunisDay(filters.date);

  const { pickupZone, dropoffZone, query } = selectMaskedOrders();
  const where: (SQL | undefined)[] = [
    filters.status ? eq(ordersTable.status, filters.status) : undefined,
    filters.zone ? or(eq(pickupZone.code, filters.zone), eq(dropoffZone.code, filters.zone)) : undefined,
    filters.payer ? eq(ordersTable.payer, filters.payer) : undefined,
    filters.code ? eq(ordersTable.publicCode, filters.code.toUpperCase()) : undefined,
    day ? and(gte(slotsTable.startsAt, day[0]), lt(slotsTable.startsAt, day[1])) : undefined,
    filters.updatedSince ? gte(ordersTable.updatedAt, filters.updatedSince) : undefined,
    after ? sql`(${ordersTable.updatedAt}, ${ordersTable.id}) < (${after.updatedAt}::timestamptz, ${after.id}::uuid)` : undefined,
  ];

  const rows = await query
    .where(and(...where))
    .orderBy(desc(ordersTable.updatedAt), desc(ordersTable.id))
    .limit(filters.limit + 1);

  const items = rows.slice(0, filters.limit);
  const last = items.at(-1);
  return {
    items: items.map(toOpsOrder((await flags.get()).return_fee_percent)),
    nextCursor: rows.length > filters.limit && last ? encodeOpsCursor(last.cursorTs, last.order.id) : null,
    asOf: new Date(now.getTime() - POLL_OVERLAP_MS),
  };
}
