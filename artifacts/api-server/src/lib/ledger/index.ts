import { and, eq, inArray, lte, sql } from "drizzle-orm";
import {
  db,
  ledgerAccountsTable,
  ledgerClosedDaysTable,
  ledgerEntriesTable,
  ledgerJournalsTable,
  type LedgerAccountKind,
  type LedgerJournal,
} from "@workspace/db";

// Append-only double-entry cash ledger (#107, E2). The database enforces the rules
// (migration 0023): every journal sums to zero at COMMIT, nothing is updated or
// deleted, entries only arrive with their journal, closed days take no new journal,
// and a reversal mirrors its original exactly. This module adds friendly errors for
// the same rules, idempotent posting and the helpers callers need (#180, #192, #210).
// Posting cash collections, fees and payouts is left to those issues.

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Reader = Pick<typeof db, "select">;

export class LedgerError extends Error {
  constructor(
    readonly reason:
      "unbalanced" | "empty" | "invalid_amount" | "idempotency_mismatch" | "day_closed" | "account_kind_mismatch" | "not_found",
    message: string,
  ) {
    super(message);
    this.name = "LedgerError";
  }
}

/** The Tunis calendar day (YYYY-MM-DD) of an instant: the ledger's business date. */
export function tunisBusinessDate(at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tunis", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    at,
  );
}

/** The account with this code, created on first use. A code always keeps its kind. */
export async function ensureAccount(tx: Tx, code: string, kind: LedgerAccountKind): Promise<string> {
  await tx.insert(ledgerAccountsTable).values({ code, kind }).onConflictDoNothing({ target: ledgerAccountsTable.code });
  const [row] = await tx.select().from(ledgerAccountsTable).where(eq(ledgerAccountsTable.code, code));
  if (row.kind !== kind) throw new LedgerError("account_kind_mismatch", `Account ${code} is a ${row.kind} account, not ${kind}.`);
  return row.id;
}

export type EntryInput = { account: string; kind: LedgerAccountKind; amountMillimes: number };
export type JournalInput = {
  /** Same key = same business event: a repeat returns the first journal (if it matches). */
  idemKey: string;
  businessDate: string;
  /** Short code such as `cod_collected`; never free text. */
  kind: string;
  entries: EntryInput[];
  orderId?: string | null;
  createdBy?: string | null;
};
export type PostedJournal = { journal: LedgerJournal; created: boolean };

function checkEntries(entries: { amountMillimes: number }[]): void {
  if (entries.length === 0) throw new LedgerError("empty", "A journal needs entries.");
  for (const e of entries) {
    if (!Number.isSafeInteger(e.amountMillimes) || e.amountMillimes === 0 || Math.abs(e.amountMillimes) > 1e12) {
      throw new LedgerError("invalid_amount", "Amounts are non-zero integer millimes.");
    }
  }
  const total = entries.reduce((sum, e) => sum + e.amountMillimes, 0);
  if (total !== 0) throw new LedgerError("unbalanced", `The entries sum to ${total}, not 0.`);
}

const signature = (rows: { accountId: string; amountMillimes: number }[]) =>
  rows
    .map((r) => `${r.accountId}:${r.amountMillimes}`)
    .sort()
    .join(",");

async function entriesOf(tx: Reader, journalId: number) {
  return tx
    .select({ accountId: ledgerEntriesTable.accountId, amountMillimes: ledgerEntriesTable.amountMillimes })
    .from(ledgerEntriesTable)
    .where(eq(ledgerEntriesTable.journalId, journalId));
}

async function insertJournal(
  tx: Tx,
  values: typeof ledgerJournalsTable.$inferInsert,
  entries: { accountId: string; amountMillimes: number }[],
): Promise<PostedJournal> {
  // A repeat of the same event returns the first journal, unless it says something different.
  const repeat = async (): Promise<PostedJournal | null> => {
    const [existing] = await tx.select().from(ledgerJournalsTable).where(eq(ledgerJournalsTable.idemKey, values.idemKey));
    if (!existing) return null;
    const same =
      existing.businessDate === values.businessDate &&
      existing.kind === values.kind &&
      (existing.orderId ?? null) === (values.orderId ?? null) &&
      (existing.reversalOf ?? null) === (values.reversalOf ?? null) &&
      signature(await entriesOf(tx, existing.id)) === signature(entries);
    if (!same) throw new LedgerError("idempotency_mismatch", `Journal ${values.idemKey} was already posted with other content.`);
    return { journal: existing, created: false };
  };
  const earlier = await repeat();
  if (earlier) return earlier;
  // Checked here for a clear error; the insert trigger refuses it anyway.
  const [closed] = await tx
    .select({ d: ledgerClosedDaysTable.businessDate })
    .from(ledgerClosedDaysTable)
    .where(eq(ledgerClosedDaysTable.businessDate, values.businessDate));
  if (closed) throw new LedgerError("day_closed", `The ledger day ${values.businessDate} is closed.`);
  const [inserted] = await tx
    .insert(ledgerJournalsTable)
    .values(values)
    .onConflictDoNothing({ target: ledgerJournalsTable.idemKey })
    .returning();
  if (!inserted) return (await repeat())!; // a concurrent post of the same event won
  await tx.insert(ledgerEntriesTable).values(entries.map((e) => ({ ...e, journalId: inserted.id })));
  return { journal: inserted, created: true };
}

/**
 * Posts one balanced journal in the caller's transaction (so it commits with the
 * business change it records). Accounts are created on first use.
 */
export async function postJournal(tx: Tx, input: JournalInput): Promise<PostedJournal> {
  checkEntries(input.entries);
  const entries = [];
  for (const e of input.entries)
    entries.push({ accountId: await ensureAccount(tx, e.account, e.kind), amountMillimes: e.amountMillimes });
  return insertJournal(
    tx,
    {
      idemKey: input.idemKey,
      businessDate: input.businessDate,
      kind: input.kind,
      orderId: input.orderId ?? null,
      createdBy: input.createdBy ?? null,
    },
    entries,
  );
}

/** Cancels a journal with its mirror image (kind `reversal`). A journal is reversed at most once. */
export async function reverseJournal(
  tx: Tx,
  input: { journalId: number; idemKey: string; businessDate: string; createdBy?: string | null },
): Promise<PostedJournal> {
  const [original] = await tx.select().from(ledgerJournalsTable).where(eq(ledgerJournalsTable.id, input.journalId));
  if (!original) throw new LedgerError("not_found", `No journal ${input.journalId}.`);
  const mirrored = (await entriesOf(tx, original.id)).map((e) => ({ accountId: e.accountId, amountMillimes: -e.amountMillimes }));
  return insertJournal(
    tx,
    {
      idemKey: input.idemKey,
      businessDate: input.businessDate,
      kind: "reversal",
      orderId: original.orderId,
      reversalOf: original.id,
      createdBy: input.createdBy ?? null,
    },
    mirrored,
  );
}

/** Sum of an account's entries (debits positive), optionally up to a business date. 0 for an unknown account. */
export async function accountBalance(reader: Reader, code: string, upTo?: string): Promise<number> {
  const [row] = await reader
    .select({ total: sql<string>`coalesce(sum(${ledgerEntriesTable.amountMillimes}), 0)` })
    .from(ledgerEntriesTable)
    .innerJoin(ledgerAccountsTable, eq(ledgerAccountsTable.id, ledgerEntriesTable.accountId))
    .innerJoin(ledgerJournalsTable, eq(ledgerJournalsTable.id, ledgerEntriesTable.journalId))
    .where(and(eq(ledgerAccountsTable.code, code), upTo ? lte(ledgerJournalsTable.businessDate, upTo) : undefined));
  return Number(row.total);
}

/** Balances of several accounts at once (codes without entries are 0). */
export async function accountBalances(reader: Reader, codes: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = Object.fromEntries(codes.map((c) => [c, 0]));
  if (codes.length === 0) return out;
  const rows = await reader
    .select({ code: ledgerAccountsTable.code, total: sql<string>`sum(${ledgerEntriesTable.amountMillimes})` })
    .from(ledgerEntriesTable)
    .innerJoin(ledgerAccountsTable, eq(ledgerAccountsTable.id, ledgerEntriesTable.accountId))
    .where(inArray(ledgerAccountsTable.code, codes))
    .groupBy(ledgerAccountsTable.code);
  for (const r of rows) out[r.code] = Number(r.total);
  return out;
}

/** Closes a business day: no journal can be posted on it afterwards. Closing twice is a no-op. */
export async function closeDay(tx: Tx, businessDate: string, closedBy: string | null): Promise<void> {
  await tx.insert(ledgerClosedDaysTable).values({ businessDate, closedBy }).onConflictDoNothing();
}
