import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { check, doublePrecision, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { z } from "zod/v4";
import { usersTable } from "./users";
import { zonesTable } from "./zones";

// Saved addresses of a user (#100, epic #9): the user's OWN addresses (ADR 0025).
// Recipients are typed on each order and live only in the order's snapshot. Tunisian
// addresses are informal, so a landmark ("near the Total station") is mandatory, and a
// map pin is optional. `recipient_name` / `recipient_phone_e164` are no longer written
// (ADR 0025 §3): only addresses saved before keep them; nullable since migration 0028,
// dropped in a later contract step. `zone_id` is set server-side from the governorate/pin
// when the address falls in a served zone (null = not served yet).
//
// Rows are never hard-deleted by the app: `deleted_at` hides an address from the
// user, while orders keep their own snapshot of the address (copied at booking), so
// deleting an address never changes a past order.
//
// Personal data: optional contact name and phone, the address itself and the coordinates.
// Listed in the retention register (docs/privacy/retention.md).
export const addressesTable = pgTable(
  "addresses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id),
    // Free label chosen by the user ("Home", "Shop").
    label: text("label"),
    governorate: text("governorate").notNull(),
    delegation: text("delegation"),
    area: text("area"),
    landmark: text("landmark").notNull(),
    street: text("street"),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    zoneId: uuid("zone_id").references(() => zonesTable.id),
    recipientName: text("recipient_name"),
    recipientPhoneE164: text("recipient_phone_e164"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    // The user's live addresses (the only listing query).
    index("addresses_user_id_live_idx")
      .on(table.userId)
      .where(sql`${table.deletedAt} is null`),
    check("addresses_landmark_not_blank", sql`length(btrim(${table.landmark})) between 1 and 200`),
    check("addresses_governorate_not_blank", sql`length(btrim(${table.governorate})) between 1 and 60`),
    check("addresses_recipient_name_not_blank", sql`length(btrim(${table.recipientName})) between 1 and 120`),
    check("addresses_recipient_phone_e164_format", sql`${table.recipientPhoneE164} ~ '^\\+[1-9][0-9]{6,14}$'`),
    // A pin is both coordinates or neither, and inside the valid ranges.
    check("addresses_pin_complete", sql`(${table.lat} is null) = (${table.lng} is null)`),
    check("addresses_lat_range", sql`${table.lat} between -90 and 90`),
    check("addresses_lng_range", sql`${table.lng} between -180 and 180`),
  ],
);

export const insertAddressSchema = createInsertSchema(addressesTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
});
export type InsertAddress = z.infer<typeof insertAddressSchema>;
export type Address = typeof addressesTable.$inferSelect;
