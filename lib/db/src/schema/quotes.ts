import { sql } from "drizzle-orm";
import { bigint, check, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { addressesTable } from "./addresses";
import { priceTablesTable } from "./price-tables";
import { DEFAULT_WEIGHT_BRACKET, type ParcelSize, type WeightBracket } from "./prices";
import { slotsTable } from "./slots";
import { usersTable } from "./users";
import { zonesTable } from "./zones";

// Price quotes (#146, epic #11). POST /api/v1/quotes computes the price server-side
// from the active price table and stores it here with an expiry, so booking (#147)
// can verify the price the customer saw instead of trusting the client. A quote
// changes nothing else (no slot is reserved). The amounts are integer millimes.
//
// No personal data of its own: the user and the address ids only link to rows that
// hold it. The links never block a purge: deleting the user deletes their quotes and
// purging an address (#115) clears the link. Expired quotes have no use; they are
// purged with the clean-up job (#115) (retention register: docs/privacy/retention.md).
export const quotesTable = pgTable(
  "quotes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    priceTableId: uuid("price_table_id")
      .notNull()
      .references(() => priceTablesTable.id),
    fromZoneId: uuid("from_zone_id")
      .notNull()
      .references(() => zonesTable.id),
    toZoneId: uuid("to_zone_id")
      .notNull()
      .references(() => zonesTable.id),
    pickupAddressId: uuid("pickup_address_id").references(() => addressesTable.id, { onDelete: "set null" }),
    deliveryAddressId: uuid("delivery_address_id").references(() => addressesTable.id, { onDelete: "set null" }),
    slotId: bigint("slot_id", { mode: "number" }).references(() => slotsTable.id),
    size: text("size").$type<ParcelSize>().notNull(),
    // #466: rows created before weight brackets existed are the lightest one.
    weightBracket: text("weight_bracket").$type<WeightBracket>().notNull().default(DEFAULT_WEIGHT_BRACKET),
    deliveryFeeMillimes: integer("delivery_fee_millimes").notNull(),
    totalMillimes: integer("total_millimes").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Purge of expired quotes (#115).
    index("quotes_expires_at_idx").on(table.expiresAt),
    check("quotes_amounts_non_negative", sql`${table.deliveryFeeMillimes} >= 0 and ${table.totalMillimes} >= 0`),
    check("quotes_size_format", sql`${table.size} ~ '^[a-z0-9_]{1,20}$'`),
    check("quotes_weight_bracket_format", sql`${table.weightBracket} ~ '^[a-z0-9_]{1,20}$'`),
    check("quotes_expiry_after_creation", sql`${table.expiresAt} > ${table.createdAt}`),
  ],
);

export const insertQuoteSchema = createInsertSchema(quotesTable).omit({ id: true, createdAt: true });
export type InsertQuote = z.infer<typeof insertQuoteSchema>;
export type Quote = typeof quotesTable.$inferSelect;
