import { sql } from "drizzle-orm";
import { bigint, check, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { outboxTable } from "./outbox";

// Email delivery outcomes (#228, ADR 0011 §1). An `email` outbox row that is `sent` has
// only been handed to the Firestore `mail` queue; the 30-minute `outboxSweep` reads what
// Trigger Email then did (`delivery.*` on the mail document) back into this table.
//
// No personal data: the SMTP error text can quote the recipient, so only its class and
// status code are kept. A row goes with its outbox row (ON DELETE CASCADE), so it follows
// the outbox's retention (#85, #115).
//
// `state` and `error_class` are plain text validated in TypeScript (as `outbox.status`),
// so adding a value never needs a contract migration.
export const EMAIL_DELIVERY_STATES = ["pending", "retrying", "delivered", "failed", "unknown"] as const;
export type EmailDeliveryState = (typeof EMAIL_DELIVERY_STATES)[number];

/**
 * Why a delivery did not succeed:
 * - `transient`: connection error or SMTP 4xx (retried up to a maximum);
 * - `recipient`: the address is refused for good (SMTP 5.1.x, 5.2.1, all recipients
 *   rejected): the address is suppressed;
 * - `rejected`: another permanent SMTP error (authentication, policy): not the address's
 *   fault, so it is not suppressed, and it is logged as an error;
 * - `lease_expired`: the sender died mid-send; the provider may have sent it, so it is
 *   never retried automatically;
 * - `missing`: the mail document is gone (TTL or manual deletion) before an outcome was read;
 * - `unknown`: an error text that matches none of the above.
 */
export const EMAIL_ERROR_CLASSES = ["transient", "recipient", "rejected", "lease_expired", "missing", "unknown"] as const;
export type EmailErrorClass = (typeof EMAIL_ERROR_CLASSES)[number];

export const emailDeliveriesTable = pgTable(
  "email_deliveries",
  {
    outboxId: bigint("outbox_id", { mode: "number" })
      .primaryKey()
      .references(() => outboxTable.id, { onDelete: "cascade" }),
    state: text("state").$type<EmailDeliveryState>().notNull(),
    // `delivery.attempts` on the mail document: send attempts by Trigger Email.
    smtpAttempts: integer("smtp_attempts").notNull().default(0),
    // How many times the sync wrote RETRY on the document.
    retriesRequested: integer("retries_requested").notNull().default(0),
    errorClass: text("error_class").$type<EmailErrorClass>(),
    // The SMTP status code only (`5.1.1` or `550`), never the error text.
    smtpCode: text("smtp_code"),
    // The provider's message id, to find the message in the provider's logs.
    messageId: text("message_id"),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
    // Set once the outcome is final (delivered, failed, unknown): the sync stops reading it.
    finalAt: timestamp("final_at", { withTimezone: true }),
  },
  (table) => [
    index("email_deliveries_open_idx")
      .on(table.outboxId)
      .where(sql`${table.finalAt} is null`),
    check("email_deliveries_attempts_nonnegative", sql`${table.smtpAttempts} >= 0 and ${table.retriesRequested} >= 0`),
  ],
);

export type EmailDelivery = typeof emailDeliveriesTable.$inferSelect;
