import { and, eq, gte, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { couriersTable, db, orderEventsTable, ordersTable } from "@workspace/db";
import { ApiHttpError } from "../api-error";

// Anomaly report for fraud review (#108): signals of the main cash-on-delivery risks
// (skimmed cash, fake failed attempts) for a human to look at. Never a sanction by
// itself. Read-only; staff already see courier names (cash report, #169). The
// thresholds are proposals for the pilot, to tune with real data.

export const THRESHOLDS = {
  /** An order with this many failed attempts. */
  orderFailedAttempts: 2,
  /** A courier with at least this many failed attempts in the period… */
  courierFailedAttempts: 3,
  /** …that are at least this share of their delivered + failed attempts. */
  courierFailurePercent: 30,
  /** A delivered COD order with no cash recorded this long after delivery. */
  uncollectedAfterHours: 24,
} as const;

export const MAX_DAYS = 31;

const TYPE_ORDER = ["cash_shortfall", "cash_not_collected", "courier_failure_rate", "repeated_failed_attempts"] as const;
export type AnomalyType = (typeof TYPE_ORDER)[number];
export type Anomaly = {
  type: AnomalyType;
  courierId: string | null;
  courierName: string | null;
  orderId: string | null;
  orderCode: string | null;
  count: number | null;
  amountMillimes: number | null;
  at: Date;
};

const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);
/** Start of a Tunis day (UTC+1, no daylight saving). */
const tunisStart = (d: string) => new Date(`${d}T00:00:00+01:00`);

export async function anomalyReport(from: string, to: string, now: Date = new Date()) {
  const bad = [!isDay(from) && "from", !isDay(to) && "to"].filter((f): f is string => Boolean(f));
  const start = tunisStart(from);
  const end = new Date(tunisStart(to).getTime() + 86_400_000);
  if (!bad.length && (end <= start || end.getTime() - start.getTime() > MAX_DAYS * 86_400_000)) bad.push("to");
  if (bad.length) throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: bad });

  const inPeriod = (col: typeof orderEventsTable.at | typeof ordersTable.cashCollectedAt) => and(gte(col, start), lt(col, end));
  const failed = sql<number>`count(*) filter (where ${orderEventsTable.toStatus} = 'failed_attempt')::int`;
  const delivered = sql<number>`count(*) filter (where ${orderEventsTable.toStatus} = 'delivered')::int`;
  const lastAt = sql<Date>`max(${orderEventsTable.at})`;
  const uncollectedBefore = new Date(now.getTime() - THRESHOLDS.uncollectedAfterHours * 3_600_000);

  // What the recipient pays at delivery, as one amount (ADR 0025): goods + fee when they pay it.
  const dueAtDelivery = sql<number>`(${ordersTable.codMillimes} + case when ${ordersTable.payer} = 'recipient' then ${ordersTable.priceMillimes} else 0 end)`;
  const [repeated, couriers, shortfalls, uncollected, pickupFees] = await Promise.all([
    // Orders whose failed attempts reach the threshold, the latest one in the period.
    db
      .select({
        orderId: ordersTable.id,
        orderCode: ordersTable.publicCode,
        courierId: ordersTable.courierId,
        courierName: couriersTable.name,
        count: failed,
        at: lastAt,
      })
      .from(orderEventsTable)
      .innerJoin(ordersTable, eq(ordersTable.id, orderEventsTable.orderId))
      .leftJoin(couriersTable, eq(couriersTable.id, ordersTable.courierId))
      .where(eq(orderEventsTable.toStatus, "failed_attempt"))
      .groupBy(ordersTable.id, couriersTable.name)
      .having(
        and(
          sql`count(*) >= ${THRESHOLDS.orderFailedAttempts}`,
          sql`max(${orderEventsTable.at}) >= ${start.toISOString()}`,
          sql`max(${orderEventsTable.at}) < ${end.toISOString()}`,
        ),
      ),
    // Couriers with many failed attempts that are also a large share of their work.
    db
      .select({ courierId: ordersTable.courierId, courierName: couriersTable.name, failed, delivered, at: lastAt })
      .from(orderEventsTable)
      .innerJoin(ordersTable, eq(ordersTable.id, orderEventsTable.orderId))
      .leftJoin(couriersTable, eq(couriersTable.id, ordersTable.courierId))
      .where(and(inPeriod(orderEventsTable.at), isNotNull(ordersTable.courierId)))
      .groupBy(ordersTable.courierId, couriersTable.name)
      .having(
        and(
          sql`${failed} >= ${THRESHOLDS.courierFailedAttempts}`,
          sql`${failed} * 100 >= ${THRESHOLDS.courierFailurePercent} * (${failed} + ${delivered})`,
        ),
      ),
    // Cash recorded below what was to be collected.
    db
      .select({
        orderId: ordersTable.id,
        orderCode: ordersTable.publicCode,
        courierId: ordersTable.courierId,
        courierName: couriersTable.name,
        missing: sql<number>`(${dueAtDelivery} - ${ordersTable.cashCollectedMillimes})::int`,
        at: ordersTable.cashCollectedAt,
      })
      .from(ordersTable)
      .leftJoin(couriersTable, eq(couriersTable.id, ordersTable.courierId))
      .where(and(inPeriod(ordersTable.cashCollectedAt), sql`${ordersTable.cashCollectedMillimes} < ${dueAtDelivery}`)),
    // Delivered with cash to collect, nothing recorded a day later.
    db
      .select({
        orderId: ordersTable.id,
        orderCode: ordersTable.publicCode,
        courierId: ordersTable.courierId,
        courierName: couriersTable.name,
        cod: sql<number>`${dueAtDelivery}::int`,
        at: lastAt,
      })
      .from(orderEventsTable)
      .innerJoin(ordersTable, eq(ordersTable.id, orderEventsTable.orderId))
      .leftJoin(couriersTable, eq(couriersTable.id, ordersTable.courierId))
      .where(
        and(
          eq(orderEventsTable.toStatus, "delivered"),
          inPeriod(orderEventsTable.at),
          lt(orderEventsTable.at, uncollectedBefore),
          eq(ordersTable.status, "delivered"),
          sql`${dueAtDelivery} > 0`,
          isNull(ordersTable.cashCollectedAt),
        ),
      )
      .groupBy(ordersTable.id, couriersTable.name),
    // Sender pays (ADR 0025), picked up a day ago and finished (delivered or returned), no
    // fee recorded at pickup, and no delivery cash that could cover it: nobody paid. A
    // returned parcel has no delivery cash at all, whatever its goods value.
    db
      .select({
        orderId: ordersTable.id,
        orderCode: ordersTable.publicCode,
        courierId: ordersTable.courierId,
        courierName: couriersTable.name,
        fee: ordersTable.priceMillimes,
        at: lastAt,
      })
      .from(orderEventsTable)
      .innerJoin(ordersTable, eq(ordersTable.id, orderEventsTable.orderId))
      .leftJoin(couriersTable, eq(couriersTable.id, ordersTable.courierId))
      .where(
        and(
          eq(orderEventsTable.toStatus, "picked_up"),
          inPeriod(orderEventsTable.at),
          lt(orderEventsTable.at, uncollectedBefore),
          eq(ordersTable.payer, "sender"),
          eq(ordersTable.legacyFeeRule, false),
          sql`${ordersTable.priceMillimes} > 0`,
          sql`(${ordersTable.status} = 'returned' or ${ordersTable.codMillimes} < ${ordersTable.priceMillimes})`,
          isNull(ordersTable.feeCollectedAt),
          isNull(ordersTable.cashCollectedAt),
          sql`${ordersTable.status} in ('delivered', 'returned')`,
        ),
      )
      .groupBy(ordersTable.id, couriersTable.name),
  ]);

  const toDate = (v: Date | string | null) => new Date(v ?? 0);
  const items: Anomaly[] = [
    ...shortfalls.map((r) => ({
      type: "cash_shortfall" as const,
      ...r,
      count: null,
      amountMillimes: r.missing,
      at: toDate(r.at),
    })),
    ...uncollected.map((r) => ({
      type: "cash_not_collected" as const,
      ...r,
      count: null,
      amountMillimes: r.cod,
      at: toDate(r.at),
    })),
    ...pickupFees.map((r) => ({
      type: "cash_not_collected" as const,
      ...r,
      count: null,
      amountMillimes: r.fee,
      at: toDate(r.at),
    })),
    ...couriers.map((r) => ({
      type: "courier_failure_rate" as const,
      courierId: r.courierId,
      courierName: r.courierName,
      orderId: null,
      orderCode: null,
      count: r.failed,
      amountMillimes: null,
      at: toDate(r.at),
    })),
    ...repeated.map((r) => ({ type: "repeated_failed_attempts" as const, ...r, amountMillimes: null, at: toDate(r.at) })),
  ].map(({ type, courierId, courierName, orderId, orderCode, count, amountMillimes, at }) => ({
    type,
    courierId,
    courierName,
    orderId,
    orderCode,
    count,
    amountMillimes,
    at,
  }));
  items.sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || b.at.getTime() - a.at.getTime());
  return { from, to, thresholds: { ...THRESHOLDS }, items };
}
