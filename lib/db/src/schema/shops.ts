import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { boolean, check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { z } from "zod/v4";

// Online shops that send parcels (#189, epic #28). Membership is not here: as for
// every role, it lives in `user_roles` (`role = shop_member`, `shop_id`; ADR 0007),
// which the API reads on each request. Shops are deactivated, never deleted (their
// orders reference them).
//
// Personal data: `contact_phone_e164` may be a person's number (retention register).
export const shopsTable = pgTable(
  "shops",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    contactPhoneE164: text("contact_phone_e164"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("shops_name_not_blank", sql`length(btrim(${table.name})) between 1 and 120`),
    check(
      "shops_contact_phone_e164_format",
      sql`${table.contactPhoneE164} is null or ${table.contactPhoneE164} ~ '^\\+[1-9][0-9]{6,14}$'`,
    ),
  ],
);

export const insertShopSchema = createInsertSchema(shopsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertShop = z.infer<typeof insertShopSchema>;
export type Shop = typeof shopsTable.$inferSelect;
