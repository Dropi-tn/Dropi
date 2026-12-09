import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { bigserial, check, index, integer, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { z } from "zod/v4";
import { zonesTable } from "./zones";

// Pickup slots per zone with a capacity (#99). Booking increments `booked`; the
// CHECK makes overbooking impossible even under concurrency:
//   UPDATE slots SET booked = booked + 1 WHERE id = $1 AND booked < capacity
// (0 rows updated = slot full). Lowering `capacity` below `booked` is refused too.
export const slotsTable = pgTable(
  "slots",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    zoneId: uuid("zone_id")
      .notNull()
      .references(() => zonesTable.id),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    capacity: integer("capacity").notNull(),
    booked: integer("booked").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("slots_zone_start_unique").on(table.zoneId, table.startsAt),
    index("slots_starts_at_idx").on(table.startsAt),
    check("slots_time_order", sql`${table.endsAt} > ${table.startsAt}`),
    check("slots_capacity_non_negative", sql`${table.capacity} >= 0`),
    check("slots_booked_within_capacity", sql`${table.booked} >= 0 and ${table.booked} <= ${table.capacity}`),
  ],
);

export const insertSlotSchema = createInsertSchema(slotsTable).omit({ id: true, booked: true, createdAt: true });
export type InsertSlot = z.infer<typeof insertSlotSchema>;
export type Slot = typeof slotsTable.$inferSelect;
