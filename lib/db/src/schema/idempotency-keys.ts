import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

// Idempotency-Key records (ADR 0006 §5, #145). One row per (user, key): the first
// request claims it (`in_progress`), its response is stored (`completed`) and
// replayed to retries for 48 h. `request_hash` is a SHA-256 of method, path and
// canonical body, never the body itself.
//
// Personal data: `response_body` may contain what the endpoint returned (an order
// with addresses). Kept 48 h, then deleted (docs/privacy/retention.md).
export const IDEMPOTENCY_STATUSES = ["in_progress", "completed"] as const;

export const idempotencyKeysTable = pgTable(
  "idempotency_keys",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    requestHash: text("request_hash").notNull(),
    status: text("status").$type<(typeof IDEMPOTENCY_STATUSES)[number]>().notNull(),
    responseCode: integer("response_code"),
    responseBody: jsonb("response_body").$type<unknown>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ name: "idempotency_keys_pkey", columns: [table.userId, table.key] }),
    index("idempotency_keys_created_at_idx").on(table.createdAt),
    check("idempotency_keys_status_check", sql`${table.status} in ('in_progress', 'completed')`),
    check(
      "idempotency_keys_completed_check",
      sql`${table.status} = 'in_progress' or (${table.responseCode} is not null and ${table.completedAt} is not null)`,
    ),
  ],
);

export type IdempotencyKeyRow = typeof idempotencyKeysTable.$inferSelect;
