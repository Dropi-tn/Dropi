import { sql } from "drizzle-orm";
import { bigint, check, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Addresses that must not be sent to again (#228): permanent recipient failures (hard
// bounces). Keyed by the SHA-256 of the trimmed, lower-cased address, as `rate_limits`
// does, so the table never holds the address itself; the relay hashes each recipient and
// skips a match. Listed in the retention register.
export const EMAIL_SUPPRESSION_REASONS = ["bounce"] as const;
export type EmailSuppressionReason = (typeof EMAIL_SUPPRESSION_REASONS)[number];

export const emailSuppressionsTable = pgTable(
  "email_suppressions",
  {
    addressSha256: text("address_sha256").primaryKey(),
    reason: text("reason").$type<EmailSuppressionReason>().notNull(),
    smtpCode: text("smtp_code"),
    // The outbox row whose failure suppressed the address (no foreign key: outbox rows are purged).
    outboxId: bigint("outbox_id", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check("email_suppressions_sha256_hex", sql`${table.addressSha256} ~ '^[0-9a-f]{64}$'`)],
);

export type EmailSuppression = typeof emailSuppressionsTable.$inferSelect;
