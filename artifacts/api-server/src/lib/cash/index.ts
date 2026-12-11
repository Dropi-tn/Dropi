import { and, eq, gte, isNotNull, lt, sql } from "drizzle-orm";
import { couriersTable, db, ordersTable, type Order } from "@workspace/db";
import type { Request } from "express";
import { ApiHttpError, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";

// Pilot cash on delivery (#169, decision #52 item 7). The courier collects cash from
// the recipient; Dropi keeps the delivery fee (the order price) and remits the rest
// to the sender. Ops record both steps here, each audited in the same transaction
// (E2: a correction is a new audited change with a reason, never a silent edit;
// nothing changes once the sender has been paid). The double-entry ledger (#107)
// replaces this after the pilot.

export type CashActor = { userId: string; role: "ops" | "admin" };

export type OrderCash = {
  orderId: string;
  publicCode: string;
  status: string;
  codMillimes: number;
  feeMillimes: number;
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
    cashCollectedMillimes: collected,
    collectedAt: order.cashCollectedAt?.toISOString() ?? null,
    // Fee deducted from the collected cash; negative means the sender owes Dropi.
    dueToSenderMillimes: collected === null ? null : collected - order.priceMillimes,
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
    return toOrderCash(updated!);
  });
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
        summary: { reference, dueMillimes: order.cashCollectedMillimes - order.priceMillimes },
      },
      req,
    );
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

/** Collections recorded on one day in Tunis (UTC+1, no daylight saving), per courier and per sender. */
export async function dailyCashReport(date: string): Promise<CashReport> {
  // A real calendar date ("2026-02-30" would silently roll over to March).
  const calendar = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== date) {
    throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["date"] });
  }
  const from = new Date(`${date}T00:00:00+01:00`);
  const to = new Date(from.getTime() + 24 * 60 * 60 * 1000);
  const day = and(
    isNotNull(ordersTable.cashCollectedAt),
    gte(ordersTable.cashCollectedAt, from),
    lt(ordersTable.cashCollectedAt, to),
  );
  const collected = sql<number>`coalesce(sum(${ordersTable.cashCollectedMillimes}), 0)::int`;
  const fee = sql<number>`coalesce(sum(${ordersTable.priceMillimes}), 0)::int`;
  const remitted = sql<number>`coalesce(sum(${ordersTable.cashCollectedMillimes} - ${ordersTable.priceMillimes}) filter (where ${ordersTable.cashRemittedAt} is not null), 0)::int`;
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
