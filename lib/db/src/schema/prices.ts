import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { check, integer, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { z } from "zod/v4";
import { priceTablesTable } from "./price-tables";
import { zonesTable } from "./zones";

// One cell of a price grid (#99): pickup zone × delivery zone × parcel size, in
// integer millimes (1 TND = 1000). The API computes prices from this table only,
// never from client values.
//
// Parcel sizes are validated in TypeScript (PARCEL_SIZES), not by a DB CHECK, so
// adding a size needs no contract migration (same approach as `outbox.kind`).
export const PARCEL_SIZES = ["small", "medium", "large"] as const;
export type ParcelSize = (typeof PARCEL_SIZES)[number];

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
    amountMillimes: integer("amount_millimes").notNull(),
  },
  (table) => [
    primaryKey({ name: "prices_pkey", columns: [table.priceTableId, table.fromZoneId, table.toZoneId, table.size] }),
    check("prices_amount_non_negative", sql`${table.amountMillimes} >= 0`),
    check("prices_size_format", sql`${table.size} ~ '^[a-z0-9_]{1,20}$'`),
  ],
);

export const insertPriceSchema = createInsertSchema(pricesTable, {
  size: z.enum(PARCEL_SIZES),
  amountMillimes: z.number().int().min(0),
});
export type InsertPrice = z.infer<typeof insertPriceSchema>;
export type Price = typeof pricesTable.$inferSelect;
