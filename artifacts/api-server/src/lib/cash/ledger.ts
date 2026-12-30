import { and, desc, eq, sql } from "drizzle-orm";
import { db, ledgerJournalsTable, type Order } from "@workspace/db";
import { ApiHttpError } from "../api-error";
import { LedgerError, postJournal, reverseJournal, tunisBusinessDate, type EntryInput } from "../ledger";
import { feeFromDeliveryCashMillimes } from "../orders/amounts";
import { shopPayableAccount } from "../payouts";

// Cash on delivery in the ledger (#180, E2), behind the `courier_cash` setting. Every
// recorded collection posts one `cod_collected` journal: the cash is now held by the
// courier, Dropi earned the delivery fee, and the rest is owed to the sender. A
// correction reverses the previous journal and posts a new one; nothing is edited.

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const DELIVERY_REVENUE_ACCOUNT = "revenue:delivery";
export const DROPI_CASH = "cash:dropi";
export const courierCashAccount = (courierId: string) => `cash:courier:${courierId}`;
/** Individual senders (no shop) are owed through their own account; shops through #192's. */
export const senderPayableAccount = (order: Pick<Order, "shopId" | "customerId">) =>
  order.shopId ? shopPayableAccount(order.shopId) : `payable:sender:${order.customerId}`;

type LedgerOrder = Pick<Order, "id" | "courierId" | "shopId" | "customerId" | "priceMillimes" | "feeCollectedAt">;

/**
 * The entries of a collection (debits positive): the holder's cash goes up by the amount,
 * the fee is revenue unless the sender paid it at pickup (ADR 0025), the rest is owed to
 * the sender (a debit when the amount is below the fee: the sender then owes Dropi).
 * Zero lines are left out; no lines = nothing to post.
 */
export function codEntries(order: Omit<LedgerOrder, "id">, amountMillimes: number): EntryInput[] {
  const holder = order.courierId ? courierCashAccount(order.courierId) : DROPI_CASH;
  const fee = feeFromDeliveryCashMillimes(order);
  const rest = amountMillimes - fee;
  const lines: EntryInput[] = [
    { account: holder, kind: "asset", amountMillimes },
    { account: DELIVERY_REVENUE_ACCOUNT, kind: "revenue", amountMillimes: -fee },
    { account: senderPayableAccount(order), kind: "liability", amountMillimes: -rest },
  ];
  return lines.filter((l) => l.amountMillimes !== 0);
}

/**
 * Posts the per-order payment to the sender (#169 remittance) in the caller's transaction:
 * what was owed for the order leaves the sender's payable account and Dropi's cash. A
 * negative amount (the sender owed Dropi) is the mirror. Nothing when the amount is 0.
 */
export async function postRemittance(
  tx: Tx,
  order: Pick<Order, "id" | "shopId" | "customerId">,
  dueMillimes: number,
  createdBy: string | null,
  now = new Date(),
): Promise<void> {
  if (dueMillimes === 0) return;
  try {
    await postJournal(tx, {
      idemKey: `cod_remitted:${order.id}`,
      businessDate: tunisBusinessDate(now),
      kind: "cod_remitted",
      orderId: order.id,
      createdBy,
      entries: [
        { account: senderPayableAccount(order), kind: "liability", amountMillimes: dueMillimes },
        { account: DROPI_CASH, kind: "asset", amountMillimes: -dueMillimes },
      ],
    });
  } catch (err) {
    ledgerConflict(err);
  }
}

/** A ledger rule refused the posting: a 409 the caller can act on, never a 500. */
export function ledgerConflict(err: unknown): never {
  if (err instanceof LedgerError && (err.reason === "day_closed" || err.reason === "idempotency_mismatch")) {
    throw new ApiHttpError(409, "conflict", "The ledger refused this change.", { reason: `ledger_${err.reason}` });
  }
  throw err;
}

/**
 * Posts (or, for a correction, re-posts) the collection of an order in the caller's
 * transaction, so it commits with the order change and its audit event. The order row
 * must already be locked by the caller.
 */
export async function postCodCollection(
  tx: Tx,
  order: LedgerOrder,
  amountMillimes: number,
  createdBy: string | null,
  now = new Date(),
): Promise<void> {
  const businessDate = tunisBusinessDate(now);
  // The latest collection journal of this order that is not reversed yet.
  const previous = await tx
    .select({ id: ledgerJournalsTable.id })
    .from(ledgerJournalsTable)
    .where(
      and(
        eq(ledgerJournalsTable.orderId, order.id),
        eq(ledgerJournalsTable.kind, "cod_collected"),
        sql`not exists (select 1 from ${ledgerJournalsTable} r where r.reversal_of = ${ledgerJournalsTable.id})`,
      ),
    )
    .orderBy(desc(ledgerJournalsTable.id));
  const [{ revisions }] = await tx
    .select({ revisions: sql<number>`count(*)::int` })
    .from(ledgerJournalsTable)
    .where(and(eq(ledgerJournalsTable.orderId, order.id), eq(ledgerJournalsTable.kind, "cod_collected")));
  try {
    for (const p of previous) {
      await reverseJournal(tx, { journalId: p.id, idemKey: `cod_reversal:${order.id}:${p.id}`, businessDate, createdBy });
    }
    const entries = codEntries(order, amountMillimes);
    if (entries.length === 0) return;
    await postJournal(tx, {
      idemKey: `cod_collected:${order.id}:${revisions + 1}`,
      businessDate,
      kind: "cod_collected",
      orderId: order.id,
      createdBy,
      entries,
    });
  } catch (err) {
    ledgerConflict(err);
  }
}

/**
 * Posts the delivery price the sender paid at pickup (ADR 0025, #464) in the caller's
 * transaction: the holder's cash goes up, Dropi earned the fee. Once per order.
 */
export async function postFeeCollection(
  tx: Tx,
  order: Pick<Order, "id" | "courierId" | "priceMillimes">,
  createdBy: string | null,
  now = new Date(),
): Promise<void> {
  if (order.priceMillimes === 0) return;
  const holder = order.courierId ? courierCashAccount(order.courierId) : DROPI_CASH;
  // A fee recorded again after a reversal is a new journal.
  const [{ revisions }] = await tx
    .select({ revisions: sql<number>`count(*)::int` })
    .from(ledgerJournalsTable)
    .where(and(eq(ledgerJournalsTable.orderId, order.id), eq(ledgerJournalsTable.kind, "fee_collected")));
  try {
    await postJournal(tx, {
      idemKey: `fee_collected:${order.id}:${revisions + 1}`,
      businessDate: tunisBusinessDate(now),
      kind: "fee_collected",
      orderId: order.id,
      createdBy,
      entries: [
        { account: holder, kind: "asset", amountMillimes: order.priceMillimes },
        { account: DELIVERY_REVENUE_ACCOUNT, kind: "revenue", amountMillimes: -order.priceMillimes },
      ],
    });
  } catch (err) {
    ledgerConflict(err);
  }
}

/**
 * Reverses the fee-at-pickup journal of an order (ops correction, #464) in the caller's
 * transaction; then, if the delivery cash is already recorded, re-posts it so the fee is
 * taken from it again. Nothing is edited: reversals only.
 */
export async function postFeeReversal(
  tx: Tx,
  order: LedgerOrder & { cashCollectedMillimes: number | null },
  createdBy: string | null,
  now = new Date(),
): Promise<void> {
  const businessDate = tunisBusinessDate(now);
  const open = await tx
    .select({ id: ledgerJournalsTable.id })
    .from(ledgerJournalsTable)
    .where(
      and(
        eq(ledgerJournalsTable.orderId, order.id),
        eq(ledgerJournalsTable.kind, "fee_collected"),
        sql`not exists (select 1 from ${ledgerJournalsTable} r where r.reversal_of = ${ledgerJournalsTable.id})`,
      ),
    );
  try {
    for (const j of open) {
      await reverseJournal(tx, { journalId: j.id, idemKey: `fee_reversal:${order.id}:${j.id}`, businessDate, createdBy });
    }
  } catch (err) {
    ledgerConflict(err);
  }
  if (order.cashCollectedMillimes !== null) await postCodCollection(tx, order, order.cashCollectedMillimes, createdBy, now);
}

export const RETURN_REVENUE_ACCOUNT = "revenue:return";

/**
 * The entries of a return fee (#468, decision #461): Dropi earns the fee, and the sender
 * pays it. A shop owes it on its statement (its payable account goes down); an individual
 * pays it in cash when the parcel is handed back, so it is in the cash of whoever hands it
 * back (the courier, else Dropi) and the courier's daily close expects it. Nothing for 0.
 */
export function returnFeeEntries(order: Pick<Order, "courierId" | "shopId" | "customerId">, feeMillimes: number): EntryInput[] {
  if (feeMillimes === 0) return [];
  const payer: EntryInput = order.shopId
    ? { account: senderPayableAccount(order), kind: "liability", amountMillimes: feeMillimes }
    : { account: order.courierId ? courierCashAccount(order.courierId) : DROPI_CASH, kind: "asset", amountMillimes: feeMillimes };
  return [payer, { account: RETURN_REVENUE_ACCOUNT, kind: "revenue", amountMillimes: -feeMillimes }];
}

/** Posts the return fee of an order in the caller's transaction (once per order). */
export async function postReturnFee(
  tx: Tx,
  order: Pick<Order, "id" | "courierId" | "shopId" | "customerId">,
  feeMillimes: number,
  createdBy: string | null,
  now = new Date(),
): Promise<void> {
  const entries = returnFeeEntries(order, feeMillimes);
  if (entries.length === 0) return;
  try {
    await postJournal(tx, {
      idemKey: `return_fee:${order.id}`,
      businessDate: tunisBusinessDate(now),
      kind: "return_fee",
      orderId: order.id,
      createdBy,
      entries,
    });
  } catch (err) {
    ledgerConflict(err);
  }
}
