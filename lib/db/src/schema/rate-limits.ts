import { index, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

// Shared fixed-window counters for rate limits (#119). Works across all function
// instances (in-memory limits don't). `key` is a SHA-256 of the logical key
// ("waitlist:ip:203.0.113.7"), never the IP or email itself. Rows are deleted
// once `expires_at` has passed (see the retention register).
export const rateLimitsTable = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ name: "rate_limits_pkey", columns: [table.key, table.windowStart] }),
    index("rate_limits_expires_at_idx").on(table.expiresAt),
  ],
);

export type RateLimitRow = typeof rateLimitsTable.$inferSelect;
