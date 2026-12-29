import { sql } from "drizzle-orm";
import { bigserial, check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { ordersTable } from "./orders";
import { usersTable } from "./users";

// Internal notes on an order by support staff (#185): what was said on the phone,
// what was promised. Only staff read them; never shown to customers or recipients.
// The API only adds notes (no edit, no delete): corrections are new notes.
//
// Personal data: `body` is free text and may hold some (staff are told to write the
// minimum). Deleted with the order's anonymisation after 12 months (retention job
// #115); listed in docs/privacy/retention.md.
export const orderNotesTable = pgTable(
  "order_notes",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => ordersTable.id),
    // Kept as null when the author's account is purged.
    authorId: uuid("author_id").references(() => usersTable.id, { onDelete: "set null" }),
    // The staff role the author wrote with (`support`, `ops`, `admin`), shown instead of their identity.
    authorRole: text("author_role").notNull(),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("order_notes_order_created_idx").on(table.orderId, table.createdAt),
    check("order_notes_body_length", sql`length(btrim(${table.body})) between 1 and 1000`),
    check("order_notes_author_role_format", sql`${table.authorRole} ~ '^[a-z_]{1,30}$'`),
  ],
);

export const insertOrderNoteSchema = createInsertSchema(orderNotesTable).omit({ id: true, createdAt: true });
export type InsertOrderNote = z.infer<typeof insertOrderNoteSchema>;
export type OrderNote = typeof orderNotesTable.$inferSelect;
