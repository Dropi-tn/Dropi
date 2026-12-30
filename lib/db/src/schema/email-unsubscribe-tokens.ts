import { sql } from "drizzle-orm";
import { bigint, check, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { waitlistSignupsTable } from "./waitlist-signups";

// Unsubscribe links of optional emails (#229). Each optional email carries its own random
// 256-bit token; this table keeps only its SHA-256. The token itself is in the email's outbox
// payload until the relay hands it to the mail queue, then removed there (an email never
// handed over keeps it until its outbox row is deleted); the Firestore `mail` document keeps
// it until its 7-day TTL. After that, a database copy gives no working
// link. The token is the whole credential: the link works without signing in and can't be forged.
//
// Who it unsubscribes: a waitlist signup today. Users join when they have a verified email
// address (#233), as a new nullable column. ON DELETE SET NULL: unsubscribing deletes the
// waitlist row (retention register), and the token stays to answer "already unsubscribed"
// to a second click, holding nothing personal any more.
export const emailUnsubscribeTokensTable = pgTable(
  "email_unsubscribe_tokens",
  {
    tokenSha256: text("token_sha256").primaryKey(),
    waitlistSignupId: integer("waitlist_signup_id").references(() => waitlistSignupsTable.id, { onDelete: "set null" }),
    // The email that carried the link (no foreign key: outbox rows are purged).
    outboxId: bigint("outbox_id", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (table) => [
    check("email_unsubscribe_tokens_sha256_hex", sql`${table.tokenSha256} ~ '^[0-9a-f]{64}$'`),
    index("email_unsubscribe_tokens_waitlist_idx").on(table.waitlistSignupId),
  ],
);

export type EmailUnsubscribeToken = typeof emailUnsubscribeTokensTable.$inferSelect;
