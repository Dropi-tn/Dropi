import { createInsertSchema } from "drizzle-zod";
import { bigserial, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { z } from "zod/v4";

// Generic transactional outbox (#112) for emails, SMS and outbound webhooks.
// A side effect is written here in the same transaction as the business change
// and delivered later by a worker, so it happens if and only if the change
// committed. `dedupe_key` is unique: enqueueing the same logical message twice
// is a no-op, which makes retries of the business operation safe.
//
// `kind` and `status` are plain text validated in TypeScript (as in audit_events)
// so that adding a kind or status never needs a contract migration.
// `payload` may contain personal data (recipient, message text): never log it,
// and purge sent rows according to the retention register (#85, #115).
export const OUTBOX_KINDS = ["email", "sms", "webhook"] as const;
export type OutboxKind = (typeof OUTBOX_KINDS)[number];

export const OUTBOX_STATUSES = ["pending", "processing", "sent", "failed"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const outboxTable = pgTable(
  "outbox",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    kind: text("kind").$type<OutboxKind>().notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status").$type<OutboxStatus>().notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    // Earliest time a worker may (re)try this row; push it forward to back off.
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    // Last delivery error, without personal data (provider error code/message only).
    lastError: text("last_error"),
    dedupeKey: text("dedupe_key").notNull().unique("outbox_dedupe_key_unique"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("outbox_due_idx").on(table.status, table.nextAttemptAt)],
);

export const insertOutboxSchema = createInsertSchema(outboxTable).omit({
  id: true,
  createdAt: true,
});

export type InsertOutbox = z.infer<typeof insertOutboxSchema>;
export type OutboxRow = typeof outboxTable.$inferSelect;
