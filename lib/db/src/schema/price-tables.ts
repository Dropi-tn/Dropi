import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { check, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { z } from "zod/v4";

// Versions of the price grid (#99). Ops edit a `draft`, then activate it in one
// transaction (#140): the old active table becomes `archived`. A partial unique
// index makes a second `active` table impossible. Orders keep a snapshot of their
// price, so archiving never changes an existing order.
export const PRICE_TABLE_STATUSES = ["draft", "active", "archived"] as const;
export type PriceTableStatus = (typeof PRICE_TABLE_STATUSES)[number];

export const priceTablesTable = pgTable(
  "price_tables",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    status: text("status").$type<PriceTableStatus>().notNull().default("draft"),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: text("created_by"),
  },
  (table) => [
    check("price_tables_status_check", sql`${table.status} in ('draft', 'active', 'archived')`),
    uniqueIndex("price_tables_one_active")
      .on(table.status)
      .where(sql`${table.status} = 'active'`),
  ],
);

export const insertPriceTableSchema = createInsertSchema(priceTablesTable).omit({ id: true, createdAt: true });
export type InsertPriceTable = z.infer<typeof insertPriceTableSchema>;
export type PriceTable = typeof priceTablesTable.$inferSelect;
