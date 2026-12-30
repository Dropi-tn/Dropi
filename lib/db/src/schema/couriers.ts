import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { boolean, check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { z } from "zod/v4";
import { usersTable } from "./users";
import { zonesTable } from "./zones";

// Couriers for the ops-assisted pilot (#157, epic #18). Ops assign orders to named
// couriers before the courier app exists, so `user_id` is optional: it is linked once
// the courier signs in (one courier row per user). `active = false` takes a courier out
// of assignment without losing the history of their past orders: rows are never
// deleted. The assignment endpoint (#158) must refuse inactive couriers.
//
// Personal data: `name`, `phone_e164`. Listed in the retention register.
export const couriersTable = pgTable(
  "couriers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .references(() => usersTable.id)
      .unique("couriers_user_id_unique"),
    name: text("name").notNull(),
    phoneE164: text("phone_e164").notNull().unique("couriers_phone_e164_unique"),
    // Home zone used to suggest assignments; null = any zone.
    zoneId: uuid("zone_id").references(() => zonesTable.id),
    active: boolean("active").notNull().default(true),
    // When the courier was offboarded (#402); courier documents are deleted 90 days
    // later (#176, retention register). Null while active.
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("couriers_name_not_blank", sql`length(btrim(${table.name})) between 1 and 120`),
    check("couriers_phone_e164_format", sql`${table.phoneE164} ~ '^\\+[1-9][0-9]{6,14}$'`),
  ],
);

export const insertCourierSchema = createInsertSchema(couriersTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertCourier = z.infer<typeof insertCourierSchema>;
export type Courier = typeof couriersTable.$inferSelect;
