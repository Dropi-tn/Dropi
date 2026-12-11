import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { couriersTable } from "./couriers";
import { usersTable } from "./users";
import { zonesTable } from "./zones";

// Courier applications for the courier app (#175, epics #18/#19).
//
// An application is made by a signed-in user; ops review it and, on approval, link
// it to a `couriers` row (#157). Documents (ID card, licence…) live in Cloud Storage
// (#105); only their object path is stored here, never the file. Shifts record when a
// courier is on duty (#177).
//
// Statuses are plain text validated in code (as orders), so adding one needs no
// contract migration.
//
// Personal data: applications (`name`, `phone_e164`) and the documents themselves
// (identity documents, sensitive). Retention register: rejected applications and
// all documents have explicit deletion rules (`deleted_at` marks the object removed).

export const COURIER_APPLICATION_STATUSES = ["submitted", "approved", "rejected", "withdrawn"] as const;
export type CourierApplicationStatus = (typeof COURIER_APPLICATION_STATUSES)[number];

export const courierApplicationsTable = pgTable(
  "courier_applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id),
    name: text("name").notNull(),
    phoneE164: text("phone_e164").notNull(),
    zoneId: uuid("zone_id").references(() => zonesTable.id),
    // e.g. "motorbike", "car", "bicycle"; a code, validated in code.
    vehicle: text("vehicle").notNull(),
    status: text("status").$type<CourierApplicationStatus>().notNull().default("submitted"),
    reviewedBy: uuid("reviewed_by").references(() => usersTable.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    // A code (e.g. "documents_unreadable"), never free text.
    rejectionReason: text("rejection_reason"),
    // Set on approval: the courier record this application became.
    courierId: uuid("courier_id").references(() => couriersTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One open application per user.
    uniqueIndex("courier_applications_user_open_unique")
      .on(table.userId)
      .where(sql`${table.status} = 'submitted'`),
    // Ops review queue.
    index("courier_applications_status_created_idx").on(table.status, table.createdAt),
    check("courier_applications_status_format", sql`${table.status} ~ '^[a-z_]{1,30}$'`),
    check("courier_applications_name_not_blank", sql`length(btrim(${table.name})) between 1 and 120`),
    check("courier_applications_phone_e164_format", sql`${table.phoneE164} ~ '^\\+[1-9][0-9]{6,14}$'`),
    check("courier_applications_vehicle_format", sql`${table.vehicle} ~ '^[a-z_]{1,30}$'`),
    check(
      "courier_applications_rejection_reason_format",
      sql`${table.rejectionReason} is null or ${table.rejectionReason} ~ '^[a-z0-9_]{1,40}$'`,
    ),
    // A reviewed application names its reviewer and time; an approved one its courier.
    check(
      "courier_applications_review_consistent",
      sql`(${table.status} in ('submitted', 'withdrawn')) or (${table.reviewedBy} is not null and ${table.reviewedAt} is not null)`,
    ),
    check("courier_applications_approved_has_courier", sql`${table.status} <> 'approved' or ${table.courierId} is not null`),
  ],
);

export const insertCourierApplicationSchema = createInsertSchema(courierApplicationsTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertCourierApplication = z.infer<typeof insertCourierApplicationSchema>;
export type CourierApplication = typeof courierApplicationsTable.$inferSelect;
