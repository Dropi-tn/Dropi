import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { boolean, check, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { z } from "zod/v4";

// Delivery zones (#99, epic #10). Reference data, no personal data. The rows
// themselves (pilot zones of Grand Tunis) come from reviewed data (#142).
// `code` is the stable identifier used by the API and by the `pilot_cities`
// runtime setting (ADR 0012): lowercase letters, digits and dashes.
// `governorates`: the governorates the zone covers, by the French name that addresses
// and order snapshots store ("Ariana", "Ben Arous"). A typed recipient must be in one of
// them (#490). Empty = not checked yet (until the reviewed zone data of #142 lists them).
/**
 * The 24 governorates by the exact French name the apps store (same list and spelling
 * as `artifacts/web/src/app/addresses/governorates.ts`; a test checks they match).
 * `zones.governorates` may only hold these, so a typo in the zone data ("Beja") is
 * refused when loaded instead of silently refusing every recipient there (#490).
 */
export const TUNISIA_GOVERNORATES = [
  "Tunis",
  "Ariana",
  "Ben Arous",
  "Manouba",
  "Nabeul",
  "Zaghouan",
  "Bizerte",
  "Béja",
  "Jendouba",
  "Le Kef",
  "Siliana",
  "Sousse",
  "Monastir",
  "Mahdia",
  "Sfax",
  "Kairouan",
  "Kasserine",
  "Sidi Bouzid",
  "Gabès",
  "Médenine",
  "Tataouine",
  "Gafsa",
  "Tozeur",
  "Kébili",
] as const;

export const zonesTable = pgTable(
  "zones",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull().unique("zones_code_unique"),
    nameFr: text("name_fr").notNull(),
    nameAr: text("name_ar").notNull(),
    nameEn: text("name_en").notNull(),
    active: boolean("active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    governorates: text("governorates")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("zones_code_format", sql`${table.code} ~ '^[a-z0-9-]{1,40}$'`),
    check(
      "zones_governorates_known",
      sql`${table.governorates} <@ ARRAY[${sql.raw(TUNISIA_GOVERNORATES.map((n) => `'${n}'`).join(", "))}]::text[]`,
    ),
  ],
);

export const insertZoneSchema = createInsertSchema(zonesTable).omit({ id: true, createdAt: true });
export type InsertZone = z.infer<typeof insertZoneSchema>;
export type Zone = typeof zonesTable.$inferSelect;
