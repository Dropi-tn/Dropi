import { and, eq, inArray, like, lte, sql } from "drizzle-orm";
import {
  couriersTable,
  courierCashClosesTable,
  db,
  ledgerAccountsTable,
  ledgerEntriesTable,
  ledgerJournalsTable,
  type CourierCashClose,
} from "@workspace/db";
import type { Request } from "express";
import { ApiHttpError, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";
import { accountBalance, postJournal, tunisBusinessDate } from "../ledger";
import { logger } from "../logger";
import { courierCashAccount, DROPI_CASH, ledgerConflict } from "./ledger";

// Daily cash close per courier (#180, E2), behind the `courier_cash` setting. The courier
// (or ops on their behalf) declares the cash handed over; a second person counts again and
// confirms with the same amount. Confirming fixes what the ledger expected the courier to
// hold, the discrepancy, and posts the `cash_handover` journal (courier cash -> Dropi cash).
// A confirmed close is final (database trigger); repeating a confirmation returns it.

export type CloseActor = { userId: string; role: "ops" | "admin" | "courier" };

export type CashClose = {
  courierId: string;
  businessDate: string;
  declaredMillimes: number;
  declaredAt: string;
  declaredByRole: "courier" | "staff";
  confirmed: boolean;
  confirmedAt: string | null;
  expectedMillimes: number | null;
  discrepancyMillimes: number | null;
};

export type CourierCashDay = {
  courierId: string;
  courierName: string;
  /** What the ledger says the courier holds at the end of the day (before any handover of that day). */
  holdingMillimes: number;
  close: CashClose | null;
};

const conflict = (reason: string, message: string) => new ApiHttpError(409, "conflict", message, { reason });
const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

/** A real calendar date, not in the future (Tunis). */
export function assertCloseDate(date: string, now = new Date()): void {
  if (!isDay(date) || date > tunisBusinessDate(now)) {
    throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["date"] });
  }
}

function toClose(row: CourierCashClose, courierUserId: string | null): CashClose {
  return {
    courierId: row.courierId,
    businessDate: row.businessDate,
    declaredMillimes: row.declaredMillimes,
    declaredAt: row.declaredAt.toISOString(),
    declaredByRole: courierUserId !== null && row.declaredBy === courierUserId ? "courier" : "staff",
    confirmed: row.confirmedAt !== null,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    expectedMillimes: row.expectedMillimes,
    discrepancyMillimes: row.discrepancyMillimes,
  };
}

async function courierRow(courierId: string) {
  const [courier] = await db
    .select({ id: couriersTable.id, userId: couriersTable.userId })
    .from(couriersTable)
    .where(eq(couriersTable.id, courierId));
  if (!courier) throw notFound();
  return courier;
}

/** Declares (or, until it is confirmed, re-declares) the cash a courier hands over for a day. */
export async function declareClose(
  courierId: string,
  date: string,
  countedMillimes: number,
  actor: CloseActor,
  req?: Pick<Request, "id">,
  now = new Date(),
): Promise<CashClose> {
  assertCloseDate(date, now);
  const courier = await courierRow(courierId);
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(courierCashClosesTable)
      .where(and(eq(courierCashClosesTable.courierId, courierId), eq(courierCashClosesTable.businessDate, date)))
      .for("update");
    if (existing?.confirmedAt) {
      if (existing.declaredMillimes === countedMillimes) return toClose(existing, courier.userId);
      throw conflict("already_confirmed", "This day is already closed.");
    }
    const values = { declaredMillimes: countedMillimes, declaredBy: actor.userId, declaredAt: now };
    const [row] = existing
      ? await tx
          .update(courierCashClosesTable)
          .set(values)
          .where(and(eq(courierCashClosesTable.courierId, courierId), eq(courierCashClosesTable.businessDate, date)))
          .returning()
      : await tx
          .insert(courierCashClosesTable)
          .values({ courierId, businessDate: date, ...values })
          .returning();
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "cash.close_declared",
        entityType: "courier",
        entityId: courierId,
        summary: {
          businessDate: date,
          declaredMillimes: countedMillimes,
          ...(existing ? { previousMillimes: existing.declaredMillimes } : {}),
        },
      },
      req,
    );
    return toClose(row!, courier.userId);
  });
}

/**
 * Confirms a declared close: a second person (never the declarer) counted the same amount.
 * Repeating a confirmation with the same amount returns the same close and journal.
 */
export async function confirmClose(
  courierId: string,
  date: string,
  countedMillimes: number,
  actor: CloseActor,
  req?: Pick<Request, "id">,
  now = new Date(),
): Promise<CashClose> {
  assertCloseDate(date, now);
  const courier = await courierRow(courierId);
  return db.transaction(async (tx) => {
    const [close] = await tx
      .select()
      .from(courierCashClosesTable)
      .where(and(eq(courierCashClosesTable.courierId, courierId), eq(courierCashClosesTable.businessDate, date)))
      .for("update");
    if (!close) throw conflict("not_declared", "Nothing was declared for this day yet.");
    if (close.confirmedAt) {
      if (close.declaredMillimes === countedMillimes) return toClose(close, courier.userId);
      throw conflict("already_confirmed", "This day is already closed.");
    }
    if (close.declaredBy === actor.userId) throw conflict("same_person", "Another person must count and confirm.");
    if (close.declaredMillimes !== countedMillimes)
      throw conflict("counts_differ", "The two counts differ. Count again together.");

    const account = courierCashAccount(courierId);
    const expected = await accountBalance(tx, account, date);
    let handoverJournalId: number | null = null;
    if (countedMillimes > 0) {
      try {
        const posted = await postJournal(tx, {
          idemKey: `cash_handover:${courierId}:${date}`,
          businessDate: date,
          kind: "cash_handover",
          createdBy: actor.userId,
          entries: [
            { account: DROPI_CASH, kind: "asset", amountMillimes: countedMillimes },
            { account, kind: "asset", amountMillimes: -countedMillimes },
          ],
        });
        handoverJournalId = posted.journal.id;
      } catch (err) {
        ledgerConflict(err);
      }
    }
    const discrepancy = expected - countedMillimes;
    const [row] = await tx
      .update(courierCashClosesTable)
      .set({
        expectedMillimes: expected,
        discrepancyMillimes: discrepancy,
        confirmedBy: actor.userId,
        confirmedAt: now,
        handoverJournalId,
      })
      .where(and(eq(courierCashClosesTable.courierId, courierId), eq(courierCashClosesTable.businessDate, date)))
      .returning();
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: discrepancy === 0 ? "cash.close_confirmed" : "cash.close_discrepancy",
        entityType: "courier",
        entityId: courierId,
        summary: { businessDate: date, expectedMillimes: expected, countedMillimes, discrepancyMillimes: discrepancy },
      },
      req,
    );
    if (discrepancy !== 0) {
      // ERROR so the error alert policy (#61) e-mails the team. Ids and amounts only.
      logger.error(
        { event: "cash_discrepancy", courierId, businessDate: date, expectedMillimes: expected, countedMillimes },
        "cash discrepancy at a courier's daily close",
      );
    }
    return toClose(row!, courier.userId);
  });
}

/**
 * The couriers to close on a day: everyone holding cash at the end of it (before that
 * day's handover), plus everyone with a close for it.
 */
export async function closesForDay(date: string, now = new Date()): Promise<CourierCashDay[]> {
  assertCloseDate(date, now);
  const prefix = "cash:courier:";
  const holdings = await db
    .select({
      code: ledgerAccountsTable.code,
      total: sql<string>`coalesce(sum(${ledgerEntriesTable.amountMillimes}) filter (where not (${ledgerJournalsTable.kind} = 'cash_handover' and ${ledgerJournalsTable.businessDate} = ${date})), 0)`,
    })
    .from(ledgerEntriesTable)
    .innerJoin(ledgerAccountsTable, eq(ledgerAccountsTable.id, ledgerEntriesTable.accountId))
    .innerJoin(ledgerJournalsTable, eq(ledgerJournalsTable.id, ledgerEntriesTable.journalId))
    .where(and(like(ledgerAccountsTable.code, `${prefix}%`), lte(ledgerJournalsTable.businessDate, date)))
    .groupBy(ledgerAccountsTable.code);
  // Codes are written by ./ledger.ts with a courier uuid; anything else is not a courier.
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const holding = new Map(
    holdings.map((h) => [h.code.slice(prefix.length), Number(h.total)] as const).filter(([id]) => uuid.test(id)),
  );
  const closes = await db.select().from(courierCashClosesTable).where(eq(courierCashClosesTable.businessDate, date));
  const byCourier = new Map(closes.map((c) => [c.courierId, c]));
  const ids = [...new Set([...[...holding].filter(([, v]) => v !== 0).map(([k]) => k), ...byCourier.keys()])];
  if (ids.length === 0) return [];
  const couriers = await db
    .select({ id: couriersTable.id, name: couriersTable.name, userId: couriersTable.userId })
    .from(couriersTable)
    .where(inArray(couriersTable.id, ids))
    .orderBy(couriersTable.name);
  return couriers.map((c) => {
    const row = byCourier.get(c.id);
    return {
      courierId: c.id,
      courierName: c.name,
      holdingMillimes: holding.get(c.id) ?? 0,
      close: row ? toClose(row, c.userId) : null,
    };
  });
}

/**
 * The evening check (scheduled, Africa/Tunis): couriers still holding cash without a
 * confirmed close, and confirmed closes with a discrepancy. Logs ids and amounts only.
 */
export async function eveningCloseCheck(now = new Date()) {
  const date = tunisBusinessDate(now);
  const day = await closesForDay(date, now);
  const unclosed = day.filter((d) => d.holdingMillimes !== 0 && !d.close?.confirmed).map((d) => d.courierId);
  const discrepancies = day.filter((d) => d.close?.confirmed && d.close.discrepancyMillimes !== 0).map((d) => d.courierId);
  const report = { event: "cash_close_report", businessDate: date, couriers: day.length, unclosed, discrepancies };
  if (unclosed.length || discrepancies.length) logger.warn(report, "cash close report: action needed");
  else logger.info(report, "cash close report");
  return report;
}
