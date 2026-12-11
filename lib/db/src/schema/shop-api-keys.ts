import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { shopsTable } from "./shops";
import { usersTable } from "./users";

// Shop API keys (#193, ADR 0020). The key itself (`dsk_live_` + 43 base64url chars) is
// shown once at creation and never stored: only its SHA-256 (hex) and a non-secret
// prefix for display. Revoked keys keep their row (audit, last use); never deleted.
// No personal data: user ids only.
export const SHOP_API_SCOPES = ["orders:read", "orders:write", "webhooks:manage"] as const;
export type ShopApiScope = (typeof SHOP_API_SCOPES)[number];

const scopeList = sql.raw(SHOP_API_SCOPES.map((s) => `'${s}'`).join(", "));

export const shopApiKeysTable = pgTable(
  "shop_api_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shopsTable.id),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    scopes: text("scopes").array().$type<ShopApiScope[]>().notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => usersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => usersTable.id),
  },
  (table) => [
    uniqueIndex("shop_api_keys_key_hash_unique").on(table.keyHash),
    index("shop_api_keys_shop_active_idx")
      .on(table.shopId)
      .where(sql`${table.revokedAt} is null`),
    check("shop_api_keys_name_not_blank", sql`length(btrim(${table.name})) between 1 and 60`),
    check("shop_api_keys_key_prefix_format", sql`${table.keyPrefix} ~ '^dsk_live_[A-Za-z0-9_-]{12}$'`),
    check("shop_api_keys_key_hash_format", sql`${table.keyHash} ~ '^[0-9a-f]{64}$'`),
    check(
      "shop_api_keys_scopes_valid",
      sql`cardinality(${table.scopes}) between 1 and ${sql.raw(String(SHOP_API_SCOPES.length))} and ${table.scopes} <@ array[${scopeList}]::text[]`,
    ),
    check("shop_api_keys_revoked_by", sql`(${table.revokedAt} is null) = (${table.revokedBy} is null)`),
  ],
);

export type ShopApiKey = typeof shopApiKeysTable.$inferSelect;
