import { createInsertSchema } from "drizzle-zod";
import { sql } from "drizzle-orm";
import { boolean, check, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { z } from "zod/v4";

export const waitlistSignupsTable = pgTable(
  "waitlist_signups",
  {
    id: serial("id").primaryKey(),
    firstName: text("first_name"),
    email: text("email").notNull(),
    tag: text("tag").notNull(),
    monthlyOrders: text("monthly_orders"),
    // Time-calculator signup (#121, #5). All nullable (expand-only): rows from the
    // other forms leave them NULL. `report` holds the calculator inputs/results
    // (shape validated by the API, #122); `report_sent_at` is set once the report
    // email has been delivered.
    lang: text("lang"),
    sendReport: boolean("send_report"),
    report: jsonb("report").$type<Record<string, unknown>>(),
    reportSentAt: timestamp("report_sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("waitlist_signups_email_tag_unique").on(table.email, table.tag),
    // One email, one spelling (#59): the API stores it trimmed and lower-cased, and the
    // database refuses anything else, so `Sami@x.tn` and `sami@x.tn` can't be two rows.
    // Added NOT VALID in migration 0035: rows that would collide once lower-cased are left
    // as they are (see the collision report in the migration), every new write is checked.
    check("waitlist_signups_email_normalized", sql`${table.email} = lower(btrim(${table.email}))`),
  ],
);

export const insertWaitlistSignupSchema = createInsertSchema(waitlistSignupsTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertWaitlistSignup = z.infer<typeof insertWaitlistSignupSchema>;
export type WaitlistSignup = typeof waitlistSignupsTable.$inferSelect;
