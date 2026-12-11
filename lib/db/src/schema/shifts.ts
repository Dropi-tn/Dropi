import { sql } from "drizzle-orm";
import { bigserial, check, index, pgTable, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { couriersTable } from "./couriers";

// Courier shifts (#175): when a courier is on duty, started and ended from the
// courier app (#177). At most one open shift per courier. No personal data beyond
// the courier link.
export const shiftsTable = pgTable(
  "shifts",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    courierId: uuid("courier_id")
      .notNull()
      .references(() => couriersTable.id),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [
    // At most one open shift per courier (start twice → unique violation).
    uniqueIndex("shifts_courier_open_unique")
      .on(table.courierId)
      .where(sql`${table.endedAt} is null`),
    index("shifts_courier_started_idx").on(table.courierId, table.startedAt),
    check("shifts_end_after_start", sql`${table.endedAt} is null or ${table.endedAt} > ${table.startedAt}`),
  ],
);

export const insertShiftSchema = createInsertSchema(shiftsTable).omit({ id: true });
export type InsertShift = z.infer<typeof insertShiftSchema>;
export type Shift = typeof shiftsTable.$inferSelect;
