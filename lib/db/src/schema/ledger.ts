import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  check,
  date,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { ordersTable } from "./orders";
import { usersTable } from "./users";

// Append-only double-entry cash ledger (#107, E2). Money as integer millimes.
// - A journal is one business event (a cash collection, a remittance, a fee). Its
//   entries sum to zero: checked at COMMIT by a deferred constraint trigger.
// - Nothing is edited or deleted. A mistake is corrected by a reversal journal
//   (`reversal_of`, at most one per journal), plus a new correct journal.
// - Entries can only be added in the transaction that created their journal.
// - A closed business day (`ledger_closed_days`) accepts no new journal.
// - The app role has no UPDATE/DELETE/TRUNCATE on journals, entries or closed days,
//   and triggers reject them for every role (migration 0023).
// No personal data: account codes, ids and amounts.

export const LEDGER_ACCOUNT_KINDS = ["asset", "liability", "revenue", "expense", "equity"] as const;
export type LedgerAccountKind = (typeof LEDGER_ACCOUNT_KINDS)[number];

const kindList = sql.raw(LEDGER_ACCOUNT_KINDS.map((k) => `'${k}'`).join(", "));

export const ledgerAccountsTable = pgTable(
  "ledger_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Stable machine code, e.g. `cash:courier:<uuid>`, `payable:sender:<uuid>`, `revenue:delivery`.
    code: text("code").notNull(),
    kind: text("kind").$type<LedgerAccountKind>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("ledger_accounts_code_unique").on(table.code),
    check(
      "ledger_accounts_code_format",
      sql`${table.code} ~ '^[a-z][a-z0-9_]*(:[A-Za-z0-9_-]+)*$' and length(${table.code}) <= 120`,
    ),
    check("ledger_accounts_kind_valid", sql`${table.kind} in (${kindList})`),
  ],
);

export const ledgerJournalsTable = pgTable(
  "ledger_journals",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    // Caller-chosen key: posting the same business event twice returns the first journal.
    idemKey: text("idem_key").notNull(),
    // The Tunis calendar day the event belongs to (reconciliation and closing).
    businessDate: date("business_date", { mode: "string" }).notNull(),
    // What happened, as a short code (`cod_collected`, `reversal`, ...); never free text.
    kind: text("kind").notNull(),
    orderId: uuid("order_id").references(() => ordersTable.id),
    reversalOf: bigint("reversal_of", { mode: "number" }).references((): AnyPgColumn => ledgerJournalsTable.id),
    // Null for system jobs. Kept when a user is purged.
    createdBy: uuid("created_by").references(() => usersTable.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("ledger_journals_idem_key_unique").on(table.idemKey),
    unique("ledger_journals_reversal_of_unique").on(table.reversalOf),
    check("ledger_journals_kind_format", sql`${table.kind} ~ '^[a-z][a-z0-9_]{0,39}$'`),
    check("ledger_journals_idem_key_length", sql`length(${table.idemKey}) between 1 and 200`),
    index("ledger_journals_business_date_idx").on(table.businessDate),
    index("ledger_journals_order_idx")
      .on(table.orderId)
      .where(sql`${table.orderId} is not null`),
  ],
);

export const ledgerEntriesTable = pgTable(
  "ledger_entries",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    journalId: bigint("journal_id", { mode: "number" })
      .notNull()
      .references(() => ledgerJournalsTable.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => ledgerAccountsTable.id),
    // Debit positive, credit negative. Never zero. Bounded so sums stay exact in JS numbers.
    amountMillimes: bigint("amount_millimes", { mode: "number" }).notNull(),
  },
  (table) => [
    check("ledger_entries_amount_nonzero", sql`${table.amountMillimes} <> 0`),
    check("ledger_entries_amount_bounded", sql`abs(${table.amountMillimes}) <= 1000000000000`),
    index("ledger_entries_journal_idx").on(table.journalId),
    index("ledger_entries_account_idx").on(table.accountId, table.journalId),
  ],
);

export const ledgerClosedDaysTable = pgTable("ledger_closed_days", {
  businessDate: date("business_date", { mode: "string" }).primaryKey(),
  closedAt: timestamp("closed_at", { withTimezone: true }).notNull().defaultNow(),
  closedBy: uuid("closed_by").references(() => usersTable.id, { onDelete: "set null" }),
});

export type LedgerAccount = typeof ledgerAccountsTable.$inferSelect;
export type LedgerJournal = typeof ledgerJournalsTable.$inferSelect;
export type LedgerEntry = typeof ledgerEntriesTable.$inferSelect;
