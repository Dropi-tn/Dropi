import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Feature flags and runtime settings (ADR 0012, #75). One row per key; a missing
// row means "use the default" (every flag off). No personal data. Written only by
// the audited set-config workflow (and later an admin-only ops endpoint).
export const runtimeConfigTable = pgTable("runtime_config", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by"),
});

export type RuntimeConfigRow = typeof runtimeConfigTable.$inferSelect;
