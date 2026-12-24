import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { check, integer, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { z } from "zod/v4";
import { priceTablesTable } from "./price-tables";
import { zonesTable } from "./zones";

// One cell of a price grid (#99, #466): pickup zone × delivery zone × parcel size ×
// weight bracket, in integer millimes (1 TND = 1000). The API computes prices from
// this table only, never from client values.
//
// Parcel sizes are validated in TypeScript (PARCEL_SIZES), not by a DB CHECK, so
// adding a size needs no contract migration (same approach as `outbox.kind`).
export const PARCEL_SIZES = ["small", "medium", "large"] as const;
export type ParcelSize = (typeof PARCEL_SIZES)[number];

// Weight brackets (#466, decision #461): the price depends on size, weight and route.
// Same approach as sizes: a code list checked in TypeScript. Each code names its upper
// limit in kg (w5 = over 2 kg up to 5 kg). Over 20 kg is not accepted in the pilot.
// Rows created before #466 have `w2` (the column default), the lightest bracket.
export const WEIGHT_BRACKETS = ["w2", "w5", "w10", "w20"] as const;
export type WeightBracket = (typeof WEIGHT_BRACKETS)[number];
export const DEFAULT_WEIGHT_BRACKET: WeightBracket = "w2";

export const pricesTable = pgTable(
  "prices",
  {
    priceTableId: uuid("price_table_id")
      .notNull()
      .references(() => priceTablesTable.id, { onDelete: "cascade" }),
    fromZoneId: uuid("from_zone_id")
      .notNull()
      .references(() => zonesTable.id),
    toZoneId: uuid("to_zone_id")
      .notNull()
      .references(() => zonesTable.id),
    size: text("size").$type<ParcelSize>().notNull(),
    weightBracket: text("weight_bracket").$type<WeightBracket>().notNull().default(DEFAULT_WEIGHT_BRACKET),
    amountMillimes: integer("amount_millimes").notNull(),
  },
  (table) => [
    primaryKey({
      name: "prices_pkey",
      columns: [table.priceTableId, table.fromZoneId, table.toZoneId, table.size, table.weightBracket],
    }),
    check("prices_amount_non_negative", sql`${table.amountMillimes} >= 0`),
    check("prices_size_format", sql`${table.size} ~ '^[a-z0-9_]{1,20}$'`),
    check("prices_weight_bracket_format", sql`${table.weightBracket} ~ '^[a-z0-9_]{1,20}$'`),
  ],
);

export const insertPriceSchema = createInsertSchema(pricesTable, {
  size: z.enum(PARCEL_SIZES),
  weightBracket: z.enum(WEIGHT_BRACKETS),
  amountMillimes: z.number().int().min(0),
});
export type InsertPrice = z.infer<typeof insertPriceSchema>;
export type Price = typeof pricesTable.$inferSelect;
