import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { courierApplicationsTable } from "./courier-applications";
import { couriersTable } from "./couriers";
import { usersTable } from "./users";

// Courier documents (#175): identity documents and the like, uploaded to the private
// documents bucket (#105). Only the object path is stored, never the file. A document
// belongs to an application, to a courier, or both. Sensitive personal data: the
// retention register sets when the object is deleted (`deleted_at`; the row stays).
// Only these two, decided 2026-12-08 (#52 item 16). Nothing may be collected before the
// retention period of courier documents is decided (retention register).
export const COURIER_DOCUMENT_TYPES = ["national_id", "driving_licence"] as const;
export type CourierDocumentType = (typeof COURIER_DOCUMENT_TYPES)[number];

export const COURIER_DOCUMENT_STATUSES = ["pending", "accepted", "rejected"] as const;
export type CourierDocumentStatus = (typeof COURIER_DOCUMENT_STATUSES)[number];

export const courierDocumentsTable = pgTable(
  "courier_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id").references(() => courierApplicationsTable.id),
    courierId: uuid("courier_id").references(() => couriersTable.id),
    type: text("type").$type<CourierDocumentType>().notNull(),
    // Object path in the private documents bucket (#105), e.g. "couriers/<uuid>/national_id-1.jpg".
    storagePath: text("storage_path").notNull(),
    status: text("status").$type<CourierDocumentStatus>().notNull().default("pending"),
    reviewedBy: uuid("reviewed_by").references(() => usersTable.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Set when the Storage object is deleted (retention); the row stays as a trace.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("courier_documents_storage_path_unique").on(table.storagePath),
    index("courier_documents_application_idx").on(table.applicationId),
    index("courier_documents_courier_idx").on(table.courierId),
    check("courier_documents_owner", sql`${table.applicationId} is not null or ${table.courierId} is not null`),
    check("courier_documents_type_format", sql`${table.type} ~ '^[a-z_]{1,30}$'`),
    check("courier_documents_status_format", sql`${table.status} ~ '^[a-z_]{1,30}$'`),
    // Relative path, safe characters only, no "..".
    check(
      "courier_documents_storage_path_format",
      sql`length(${table.storagePath}) <= 300 and ${table.storagePath} ~ '^[a-z0-9][a-z0-9/_.-]*$' and ${table.storagePath} !~ '\\.\\.'`,
    ),
    check(
      "courier_documents_review_consistent",
      sql`${table.status} = 'pending' or (${table.reviewedBy} is not null and ${table.reviewedAt} is not null)`,
    ),
  ],
);

export const insertCourierDocumentSchema = createInsertSchema(courierDocumentsTable).omit({ id: true, createdAt: true });
export type InsertCourierDocument = z.infer<typeof insertCourierDocumentSchema>;
export type CourierDocument = typeof courierDocumentsTable.$inferSelect;
