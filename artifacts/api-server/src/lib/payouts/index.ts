import { createHash } from "node:crypto";
import { and, asc, between, eq, lt, sql } from "drizzle-orm";
import { db, ledgerAccountsTable, ledgerEntriesTable, ledgerJournalsTable, ordersTable, shopsTable } from "@workspace/db";
import type { Request } from "express";
import { ApiHttpError, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";
import { LedgerError, postJournal, tunisBusinessDate } from "../ledger";

// Cash-on-delivery statements and payouts for shops (#192), read from and written to
// the ledger (#107). Each shop has one liability account, `payable:shop:<shopId>`:
// cash collected for the shop net of the delivery fee is credited to it (posted by
// #180), payouts made outside the app (bank transfer or cash) are debited from it,
// against `cash:dropi`. What is owed to the shop is minus the account's balance
// (debits are positive). Payouts move real money: they stay behind the
// `shop_payouts` setting until the E2 sign-off (#52).

export const shopPayableAccount = (shopId: string) => `payable:shop:${shopId}`;
export const DROPI_CASH_ACCOUNT = "cash:dropi";
export const MAX_STATEMENT_DAYS = 366;

export type StatementLine = {
  journalId: string;
  businessDate: string;
  kind: string;
  orderId: string | null;
  orderCode: string | null;
  amountMillimes: number;
};

export type ShopStatement = {
  shopId: string;
  from: string;
  to: string;
  openingMillimes: number;
  lines: StatementLine[];
  creditedMillimes: number;
  paidMillimes: number;
  closingMillimes: number;
};

type Reader = Pick<typeof db, "select">;
const invalid = (fields: string[]) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: fields });
const conflict = (reason: string, message: string, details: Record<string, unknown> = {}) =>
  new ApiHttpError(409, "conflict", message, { reason, ...details });

const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);
const dayNumber = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;

async function assertShop(reader: Reader, shopId: string) {
  const [shop] = await reader.select({ id: shopsTable.id }).from(shopsTable).where(eq(shopsTable.id, shopId));
  if (!shop) throw notFound();
}

/** What Dropi owes the shop (minus the account balance), up to and including `upTo`, or before `before`. */
export async function owedToShop(reader: Reader, shopId: string, range: { upTo?: string; before?: string } = {}) {
  const [row] = await reader
    .select({ total: sql<string>`coalesce(sum(${ledgerEntriesTable.amountMillimes}), 0)` })
    .from(ledgerEntriesTable)
    .innerJoin(ledgerAccountsTable, eq(ledgerAccountsTable.id, ledgerEntriesTable.accountId))
    .innerJoin(ledgerJournalsTable, eq(ledgerJournalsTable.id, ledgerEntriesTable.journalId))
    .where(
      and(
        eq(ledgerAccountsTable.code, shopPayableAccount(shopId)),
        range.upTo ? sql`${ledgerJournalsTable.businessDate} <= ${range.upTo}` : undefined,
        range.before ? lt(ledgerJournalsTable.businessDate, range.before) : undefined,
      ),
    );
  return 0 - Number(row.total);
}

/**
 * Every shop by name with what Dropi owes it now (#605): one query, the shop's payable
 * account joined by its code and summed (minus the balance, as in owedToShop).
 */
export async function shopsWithOwed(reader: Reader = db) {
  const rows = await reader
    .select({
      id: shopsTable.id,
      name: shopsTable.name,
      active: shopsTable.active,
      total: sql<string>`coalesce(sum(${ledgerEntriesTable.amountMillimes}), 0)`,
    })
    .from(shopsTable)
    .leftJoin(ledgerAccountsTable, eq(ledgerAccountsTable.code, sql`'payable:shop:' || ${shopsTable.id}::text`))
    .leftJoin(ledgerEntriesTable, eq(ledgerEntriesTable.accountId, ledgerAccountsTable.id))
    .groupBy(shopsTable.id)
    .orderBy(asc(shopsTable.name), asc(shopsTable.id));
  return rows.map(({ total, ...shop }) => ({ ...shop, owedMillimes: 0 - Number(total) }));
}

/** The statement of business days `from`..`to` (Tunis), one line per journal touching the shop's account. */
export async function shopStatement(shopId: string, from: string, to: string, reader: Reader = db): Promise<ShopStatement> {
  const bad = [!isDay(from) && "from", !isDay(to) && "to"].filter((f): f is string => Boolean(f));
  if (bad.length) throw invalid(bad);
  if (dayNumber(to) < dayNumber(from) || dayNumber(to) - dayNumber(from) > MAX_STATEMENT_DAYS) throw invalid(["to"]);
  await assertShop(reader, shopId);

  const openingMillimes = await owedToShop(reader, shopId, { before: from });
  const rows = await reader
    .select({
      journalId: ledgerJournalsTable.id,
      businessDate: ledgerJournalsTable.businessDate,
      kind: ledgerJournalsTable.kind,
      orderId: ledgerJournalsTable.orderId,
      orderCode: ordersTable.publicCode,
      total: sql<string>`sum(${ledgerEntriesTable.amountMillimes})`,
    })
    .from(ledgerEntriesTable)
    .innerJoin(ledgerAccountsTable, eq(ledgerAccountsTable.id, ledgerEntriesTable.accountId))
    .innerJoin(ledgerJournalsTable, eq(ledgerJournalsTable.id, ledgerEntriesTable.journalId))
    .leftJoin(ordersTable, eq(ordersTable.id, ledgerJournalsTable.orderId))
    .where(and(eq(ledgerAccountsTable.code, shopPayableAccount(shopId)), between(ledgerJournalsTable.businessDate, from, to)))
    .groupBy(ledgerJournalsTable.id, ordersTable.publicCode)
    .orderBy(asc(ledgerJournalsTable.businessDate), asc(ledgerJournalsTable.id));

  // A journal that both credits and debits the account nets to 0: it is still listed (it happened).
  const lines = rows.map((r) => ({
    journalId: String(r.journalId),
    businessDate: r.businessDate,
    kind: r.kind,
    orderId: r.orderId,
    orderCode: r.orderCode,
    amountMillimes: 0 - Number(r.total),
  }));
  const creditedMillimes = lines.reduce((s, l) => s + Math.max(l.amountMillimes, 0), 0);
  const paidMillimes = lines.reduce((s, l) => s + Math.max(-l.amountMillimes, 0), 0);
  return {
    shopId,
    from,
    to,
    openingMillimes,
    lines,
    creditedMillimes,
    paidMillimes,
    closingMillimes: openingMillimes + creditedMillimes - paidMillimes,
  };
}

/** Dinars with 3 decimals ("1234.500", "-7.000"). */
export const dinars = (millimes: number) =>
  `${millimes < 0 ? "-" : ""}${Math.floor(Math.abs(millimes) / 1000)}.${String(Math.abs(millimes) % 1000).padStart(3, "0")}`;

/** The statement as CSV. Every value is a date, a code or a number: nothing a spreadsheet could run as a formula. */
export function statementCsv(s: ShopStatement): string {
  const rows = [["business_date", "kind", "order_code", "amount_tnd", "owed_tnd"]];
  let owed = s.openingMillimes;
  rows.push([s.from, "opening_balance", "", "", dinars(owed)]);
  for (const l of s.lines) {
    owed += l.amountMillimes;
    rows.push([l.businessDate, l.kind, l.orderCode ?? "", dinars(l.amountMillimes), dinars(owed)]);
  }
  rows.push([s.to, "closing_balance", "", "", dinars(s.closingMillimes)]);
  return rows.map((r) => r.join(",")).join("\r\n") + "\r\n";
}

export type PayoutActor = { userId: string; role: "ops" | "admin" };

/**
 * Records a payout made to the shop: one `shop_payout` journal on today's Tunis day,
 * never above what is owed now, audited in the same transaction. The ledger key comes
 * from the caller's Idempotency-Key, so a retry can never pay twice.
 */
export async function recordShopPayout(
  input: { shopId: string; amountMillimes: number; reference: string; idempotencyKey: string },
  actor: PayoutActor,
  req?: Pick<Request, "id">,
  now = new Date(),
) {
  const account = shopPayableAccount(input.shopId);
  const idemKey = `shop_payout:${createHash("sha256").update(`${actor.userId}:${input.idempotencyKey}`).digest("hex")}`;
  const businessDate = tunisBusinessDate(now);
  return db.transaction(async (tx) => {
    await assertShop(tx, input.shopId);
    // One payout of a shop at a time, so two can never both pass the balance check.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${account}))`);
    const owed = await owedToShop(tx, input.shopId);
    if (input.amountMillimes > owed) {
      throw conflict("amount_above_balance", "This is more than what is owed to the shop.", { owedMillimes: owed });
    }
    let posted;
    try {
      posted = await postJournal(tx, {
        idemKey,
        businessDate,
        kind: "shop_payout",
        createdBy: actor.userId,
        entries: [
          { account, kind: "liability", amountMillimes: input.amountMillimes },
          { account: DROPI_CASH_ACCOUNT, kind: "asset", amountMillimes: -input.amountMillimes },
        ],
      });
    } catch (err) {
      if (err instanceof LedgerError && err.reason === "day_closed")
        throw conflict("day_closed", "Today's ledger day is already closed.");
      throw err;
    }
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "shop.payout_recorded",
        entityType: "shop",
        entityId: input.shopId,
        summary: {
          journalId: String(posted.journal.id),
          amountMillimes: input.amountMillimes,
          reference: input.reference,
          businessDate,
        },
      },
      req,
    );
    return {
      journalId: String(posted.journal.id),
      shopId: input.shopId,
      amountMillimes: input.amountMillimes,
      businessDate,
      owedAfterMillimes: owed - input.amountMillimes,
    };
  });
}
