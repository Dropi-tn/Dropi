import { and, eq, gte, isNotNull, lt, sql } from "drizzle-orm";
import { couriersTable, db, orderEventsTable, ordersTable, type Order } from "@workspace/db";
import type { Request } from "express";
import { ApiHttpError, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";
import { flags } from "../flags";
import { amountDueMillimes, feeFromDeliveryCashMillimes, pickupFeeMillimes } from "../orders/amounts";
import { postCodCollection, postFeeCollection, postRemittance } from "./ledger";

// Pilot cash on delivery (#169, decision #52 item 7). The courier collects cash from
// the recipient; Dropi keeps the delivery fee (the order price) and remits the rest
// to the sender. Ops record both steps here, each audited in the same transaction
// (E2: a correction is a new audited change with a reason, never a silent edit;
// nothing changes once the sender has been paid). The double-entry ledger (#107)
// replaces this after the pilot: with the `courier_cash` setting on (#180), every
// recorded collection also posts its ledger journal (./ledger.ts), and couriers record
// their own collections; daily closes are in ./closes.ts.

export type CashActor = { userId: string; role: "ops" | "admin" | "courier" };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type OrderCash = {
  orderId: string;
  publicCode: string;
  status: string;
  codMillimes: number;
  feeMillimes: number;
  /** Who pays the delivery (ADR 0025): `sender` at pickup, `recipient` at delivery. */
  payer: "sender" | "recipient";
  /** What the recipient pays at delivery, as one amount (goods value + fee if they pay it). */
  amountDueMillimes: number;
  /** What the sender pays at pickup (the fee when `payer = sender`), and when it was recorded. */
  pickupFeeMillimes: number;
  pickupFeeCollectedAt: string | null;
  cashCollectedMillimes: number | null;
  collectedAt: string | null;
  dueToSenderMillimes: number | null;
  remittedAt: string | null;
  remittanceRef: string | null;
};

const conflict = (reason: string, message: string) => new ApiHttpError(409, "conflict", message, { reason });

export function toOrderCash(order: Order): OrderCash {
  const collected = order.cashCollectedMillimes;
  return {
    orderId: order.id,
    publicCode: order.publicCode,
    status: order.status,
    codMillimes: order.codMillimes,
    feeMillimes: order.priceMillimes,
    payer: order.payer,
    amountDueMillimes: amountDueMillimes(order),
    pickupFeeMillimes: pickupFeeMillimes(order),
    pickupFeeCollectedAt: order.feeCollectedAt?.toISOString() ?? null,
    cashCollectedMillimes: collected,
    collectedAt: order.cashCollectedAt?.toISOString() ?? null,
    // Fee deducted from the collected cash unless the sender paid it at pickup; negative
    // means the sender owes Dropi.
    dueToSenderMillimes: collected === null ? null : collected - feeFromDeliveryCashMillimes(order),
    remittedAt: order.cashRemittedAt?.toISOString() ?? null,
    remittanceRef: order.cashRemittanceRef,
  };
}

/**
 * Record the cash a courier collected for a delivered order. A second call is a
 * correction: it needs a reason code and is refused once the sender was paid.
 */
export async function recordCashCollection(
  orderId: string,
  input: { amountMillimes: number; reason?: string },
  actor: CashActor,
  req?: Pick<Request, "id">,
  now = new Date(),
): Promise<OrderCash> {
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(ordersTable).where(eq(ordersTable.id, orderId)).for("update");
    if (!order) throw notFound();
    if (order.status !== "delivered") throw conflict("not_delivered", "Cash is recorded for delivered orders only.");
    if (order.cashRemittedAt) throw conflict("already_remitted", "The sender has already been paid for this order.");
    const correction = order.cashCollectedMillimes !== null;
    if (correction && !input.reason) {
      throw new ApiHttpError(400, "validation_failed", "A correction needs a reason.", { invalid: ["reason"] });
    }
    return applyCollection(tx, order, input, actor, req, now);
  });
}

/**
 * The courier records the cash they collected for their own delivered COD order (#180).
 * Once: a repeat with the same amount returns the record, another amount is refused
 * (ops correct it). Only with the `courier_cash` setting on.
 */
export async function recordCourierCollection(
  courierId: string,
  orderId: string,
  amountMillimes: number,
  actor: CashActor,
  req?: Pick<Request, "id">,
  now = new Date(),
): Promise<OrderCash> {
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(ordersTable).where(eq(ordersTable.id, orderId)).for("update");
    if (!order || order.courierId !== courierId) throw notFound(); // another courier's order does not exist for them
    if (order.status !== "delivered") throw conflict("not_delivered", "Cash is recorded for delivered orders only.");
    if (amountDueMillimes(order) === 0) throw conflict("no_cod", "This order has no cash to collect.");
    if (order.cashCollectedMillimes !== null) {
      if (order.cashCollectedMillimes === amountMillimes) return toOrderCash(order);
      throw conflict("already_recorded", "The cash for this order is already recorded. Call ops to correct it.");
    }
    return applyCollection(tx, order, { amountMillimes }, actor, req, now);
  });
}

async function applyCollection(
  tx: Tx,
  order: Order,
  input: { amountMillimes: number; reason?: string },
  actor: CashActor,
  req: Pick<Request, "id"> | undefined,
  now: Date,
): Promise<OrderCash> {
  const orderId = order.id;
  const correction = order.cashCollectedMillimes !== null;
  const [updated] = await tx
    .update(ordersTable)
    .set({
      cashCollectedMillimes: input.amountMillimes,
      cashCollectedAt: order.cashCollectedAt ?? now,
      cashCollectedBy: actor.userId,
      updatedAt: now,
    })
    .where(eq(ordersTable.id, orderId))
    .returning();
  await recordAuditEvent(
    tx,
    {
      actorId: actor.userId,
      actorRole: actor.role,
      action: correction ? "order.cash_corrected" : "order.cash_collected",
      entityType: "order",
      entityId: orderId,
      summary: {
        amountMillimes: input.amountMillimes,
        codMillimes: order.codMillimes,
        ...(correction ? { previousMillimes: order.cashCollectedMillimes, reason: input.reason } : {}),
      },
    },
    req,
  );
  if ((await flags.get()).courier_cash) await postCodCollection(tx, updated!, input.amountMillimes, actor.userId, now);
  return toOrderCash(updated!);
}

/** Record that Dropi paid the sender (bank transfer or receipt reference). Once only. */
export async function recordRemittance(
  orderId: string,
  reference: string,
  actor: CashActor,
  req?: Pick<Request, "id">,
  now = new Date(),
): Promise<OrderCash> {
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(ordersTable).where(eq(ordersTable.id, orderId)).for("update");
    if (!order) throw notFound();
    if (order.cashCollectedMillimes === null) throw conflict("not_collected", "Record the collected cash first.");
    if (order.cashRemittedAt) throw conflict("already_remitted", "The sender has already been paid for this order.");
    const [updated] = await tx
      .update(ordersTable)
      .set({ cashRemittedAt: now, cashRemittedBy: actor.userId, cashRemittanceRef: reference, updatedAt: now })
      .where(eq(ordersTable.id, orderId))
      .returning();
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "order.cash_remitted",
        entityType: "order",
        entityId: orderId,
        summary: { reference, dueMillimes: order.cashCollectedMillimes - feeFromDeliveryCashMillimes(order) },
      },
      req,
    );
    if ((await flags.get()).courier_cash) {
      await postRemittance(tx, order, order.cashCollectedMillimes - feeFromDeliveryCashMillimes(order), actor.userId, now);
    }
    return toOrderCash(updated!);
  });
}

// Statuses in which the parcel is with the courier or past them: the sender has handed
// it over, so the fee collected at pickup can be recorded (assigned: at the door).
const PICKUP_FEE_STATUSES = new Set(["assigned", "picked_up", "in_transit", "failed_attempt", "delivered", "returned"]);

/**
 * Record that the sender paid the delivery price at pickup (`payer = sender`, ADR 0025).
 * The amount is the order's price, never a client value. Once: a repeat returns the
 * record. Refused once the delivery cash is recorded (the fee was then taken from it;
 * ops correct that instead). With `courierId`, only that courier's order exists.
 */
export async function recordPickupFee(
  orderId: string,
  actor: CashActor,
  options: { courierId?: string; req?: Pick<Request, "id">; now?: Date } = {},
): Promise<OrderCash> {
  const now = options.now ?? new Date();
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(ordersTable).where(eq(ordersTable.id, orderId)).for("update");
    if (!order || (options.courierId !== undefined && order.courierId !== options.courierId)) throw notFound();
    if (order.payer !== "sender") throw conflict("recipient_pays", "The recipient pays this delivery, at delivery.");
    if (order.feeCollectedAt) return toOrderCash(order);
    if (!PICKUP_FEE_STATUSES.has(order.status)) throw conflict("not_picked_up", "The parcel has not been handed over yet.");
    if (order.cashCollectedMillimes !== null) {
      throw conflict("cash_already_recorded", "The fee was already taken from the cash collected at delivery.");
    }
    const [updated] = await tx
      .update(ordersTable)
      .set({ feeCollectedAt: now, feeCollectedBy: actor.userId, updatedAt: now })
      .where(eq(ordersTable.id, orderId))
      .returning();
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "order.fee_collected",
        entityType: "order",
        entityId: orderId,
        summary: { amountMillimes: order.priceMillimes },
      },
      options.req,
    );
    if ((await flags.get()).courier_cash) await postFeeCollection(tx, updated!, actor.userId, now);
    return toOrderCash(updated!);
  });
}

export type CashReport = {
  date: string;
  totals: { orders: number; collectedMillimes: number; feeMillimes: number; dueMillimes: number; remittedMillimes: number };
  byCourier: { courierId: string | null; courierName: string | null; orders: number; collectedMillimes: number }[];
  bySender: {
    customerId: string;
    shopId: string | null;
    orders: number;
    collectedMillimes: number;
    feeMillimes: number;
    dueMillimes: number;
    remittedMillimes: number;
  }[];
};

/** The bounds of a Tunis day (UTC+1, no daylight saving); 400 for a date that does not exist. */
function tunisDay(date: string): { from: Date; to: Date } {
  // A real calendar date ("2026-02-30" would silently roll over to March).
  const calendar = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== date) {
    throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["date"] });
  }
  const from = new Date(`${date}T00:00:00+01:00`);
  return { from, to: new Date(from.getTime() + 24 * 60 * 60 * 1000) };
}

export type CashOrderLine = { order: OrderCash; courierId: string | null; courierName: string | null; deliveredAt: string };

/**
 * The cash-on-delivery orders delivered on a Tunis day, with their cash state, for the
 * console's cash page (#449): what is still to record, recorded, or paid to the sender.
 */
export async function cashOrdersForDay(date: string): Promise<CashOrderLine[]> {
  const { from, to } = tunisDay(date);
  const deliveredAt = sql<Date>`max(${orderEventsTable.at})`;
  const rows = await db
    .select({ order: ordersTable, courierName: couriersTable.name, deliveredAt })
    .from(ordersTable)
    .innerJoin(orderEventsTable, eq(orderEventsTable.orderId, ordersTable.id))
    .leftJoin(couriersTable, eq(couriersTable.id, ordersTable.courierId))
    .where(
      and(
        eq(ordersTable.status, "delivered"),
        // Cash to collect at delivery: a goods value, or the fee when the recipient pays it.
        sql`(${ordersTable.codMillimes} > 0 or ${ordersTable.payer} = 'recipient')`,
        eq(orderEventsTable.toStatus, "delivered"),
      ),
    )
    .groupBy(ordersTable.id, couriersTable.name)
    .having(and(gte(deliveredAt, from), lt(deliveredAt, to)))
    .orderBy(couriersTable.name, deliveredAt);
  return rows.map((r) => ({
    order: toOrderCash(r.order),
    courierId: r.order.courierId,
    courierName: r.courierName,
    deliveredAt: new Date(r.deliveredAt).toISOString(),
  }));
}

/** Collections recorded on one day in Tunis (UTC+1, no daylight saving), per courier and per sender. */
export async function dailyCashReport(date: string): Promise<CashReport> {
  const { from, to } = tunisDay(date);
  const day = and(
    isNotNull(ordersTable.cashCollectedAt),
    gte(ordersTable.cashCollectedAt, from),
    lt(ordersTable.cashCollectedAt, to),
  );
  const collected = sql<number>`coalesce(sum(${ordersTable.cashCollectedMillimes}), 0)::int`;
  // The fee kept out of the delivery cash: none when the sender paid it at pickup (ADR 0025).
  const feeFromCash = sql`(case when ${ordersTable.feeCollectedAt} is null then ${ordersTable.priceMillimes} else 0 end)`;
  const fee = sql<number>`coalesce(sum(${feeFromCash}), 0)::int`;
  const remitted = sql<number>`coalesce(sum(${ordersTable.cashCollectedMillimes} - ${feeFromCash}) filter (where ${ordersTable.cashRemittedAt} is not null), 0)::int`;
  const count = sql<number>`count(*)::int`;

  const [couriers, senders] = await Promise.all([
    db
      .select({ courierId: ordersTable.courierId, courierName: couriersTable.name, orders: count, collectedMillimes: collected })
      .from(ordersTable)
      .leftJoin(couriersTable, eq(couriersTable.id, ordersTable.courierId))
      .where(day)
      .groupBy(ordersTable.courierId, couriersTable.name)
      .orderBy(couriersTable.name),
    db
      .select({
        customerId: ordersTable.customerId,
        shopId: ordersTable.shopId,
        orders: count,
        collectedMillimes: collected,
        feeMillimes: fee,
        remittedMillimes: remitted,
      })
      .from(ordersTable)
      .where(day)
      .groupBy(ordersTable.customerId, ordersTable.shopId)
      .orderBy(ordersTable.customerId),
  ]);
  const bySender = senders.map((s) => ({ ...s, dueMillimes: s.collectedMillimes - s.feeMillimes }));
  const sum = (k: "orders" | "collectedMillimes" | "feeMillimes" | "dueMillimes" | "remittedMillimes") =>
    bySender.reduce((total, s) => total + s[k], 0);
  return {
    date,
    totals: {
      orders: sum("orders"),
      collectedMillimes: sum("collectedMillimes"),
      feeMillimes: sum("feeMillimes"),
      dueMillimes: sum("dueMillimes"),
      remittedMillimes: sum("remittedMillimes"),
    },
    byCourier: couriers,
    bySender,
  };
}
