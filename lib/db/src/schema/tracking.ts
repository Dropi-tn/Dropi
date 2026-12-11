import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { ordersTable } from "./orders";

// Public tracking links for recipients, who have no account (#102, epic #16).
//
// The link carries a random token (128 bits, #103); only its SHA-256 (hex) is stored,
// so a database leak exposes no working link. A plain digest is enough here because
// the token itself is unguessable (unlike the short delivery code on `orders`).
// `expires_at` is null while the order is live and set when it reaches a final
// status (N days later, #103); an expired token answers like an unknown one.
//
// Not personal data by itself; rows go with their order (retention register).
export const trackingTokensTable = pgTable(
  "tracking_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => ordersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (table) => [
    index("tracking_tokens_order_idx").on(table.orderId),
    // Purge of expired tokens.
    index("tracking_tokens_expires_idx")
      .on(table.expiresAt)
      .where(sql`${table.expiresAt} is not null`),
    check("tracking_tokens_hash_format", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

export type TrackingToken = typeof trackingTokensTable.$inferSelect;
