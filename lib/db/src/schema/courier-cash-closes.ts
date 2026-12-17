import { sql } from "drizzle-orm";
import { bigint, check, date, index, integer, pgTable, primaryKey, timestamp, uuid } from "drizzle-orm/pg-core";
import { couriersTable } from "./couriers";
import { ledgerJournalsTable } from "./ledger";
import { usersTable } from "./users";

// Daily cash close per courier (#180, E2). At the end of a Tunis day the courier hands
// over the cash they hold: one person declares the counted amount (the courier, or ops
// on their behalf during the pilot), a second person (ops/admin, never the declarer)
// counts again and confirms. Confirming fixes what the ledger expected the courier to
// hold (the balance of `cash:courier:<id>`), the discrepancy, and the `cash_handover`
// journal that moves the counted cash to `cash:dropi`.
// A confirmed close never changes: rejected by a trigger for every role (migration
// 0026), except the `SET NULL` of `declared_by`/`confirmed_by` when a user is purged.
// No DELETE. No personal data besides user ids (retention register).
export const courierCashClosesTable = pgTable(
  "courier_cash_closes",
  {
    courierId: uuid("courier_id")
      .notNull()
      .references(() => couriersTable.id),
    businessDate: date("business_date", { mode: "string" }).notNull(),
    // What the declarer counted (millimes). Replaced by a new declaration until confirmed.
    declaredMillimes: integer("declared_millimes").notNull(),
    declaredBy: uuid("declared_by").references(() => usersTable.id, { onDelete: "set null" }),
    declaredAt: timestamp("declared_at", { withTimezone: true }).notNull(),
    // Set together at confirmation.
    expectedMillimes: bigint("expected_millimes", { mode: "number" }),
    // expected - counted: positive = cash missing, negative = more cash than expected.
    discrepancyMillimes: bigint("discrepancy_millimes", { mode: "number" }),
    confirmedBy: uuid("confirmed_by").references(() => usersTable.id, { onDelete: "set null" }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    // The `cash_handover` journal; null when nothing was handed over (0 counted).
    handoverJournalId: bigint("handover_journal_id", { mode: "number" }).references(() => ledgerJournalsTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "courier_cash_closes_pk", columns: [table.courierId, table.businessDate] }),
    check("courier_cash_closes_declared_range", sql`${table.declaredMillimes} between 0 and 100000000`),
    check(
      "courier_cash_closes_confirmed_consistent",
      sql`(${table.confirmedAt} is null) = (${table.expectedMillimes} is null) and (${table.confirmedAt} is null) = (${table.discrepancyMillimes} is null) and (${table.confirmedAt} is not null or ${table.handoverJournalId} is null)`,
    ),
    check(
      "courier_cash_closes_discrepancy_math",
      sql`${table.confirmedAt} is null or ${table.discrepancyMillimes} = ${table.expectedMillimes} - ${table.declaredMillimes}`,
    ),
    // Dual confirmation: the confirmer is never the declarer.
    check("courier_cash_closes_two_people", sql`${table.confirmedBy} is null or ${table.confirmedBy} <> ${table.declaredBy}`),
    index("courier_cash_closes_date_idx").on(table.businessDate),
  ],
);

export type CourierCashClose = typeof courierCashClosesTable.$inferSelect;
