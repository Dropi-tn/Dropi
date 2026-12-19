import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { z } from "zod/v4";

// Users (ADR 0007, #95); their roles are in user-roles.ts. Firebase Authentication proves the identity
// (phone number + SMS code); PostgreSQL is the source of truth for who the user
// is in Dropi and what they may do. A row is created lazily by `POST /api/v1/me`.
//
// Personal data: `phone_e164` (and `lang`). Listed in the retention register
// (docs/privacy/retention.md): kept until the account is deleted, then anonymised.

export const USER_LANGS = ["fr", "ar", "en"] as const;
export type UserLang = (typeof USER_LANGS)[number];

export const usersTable = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Firebase Auth uid (the `sub` of the ID token).
    firebaseUid: text("firebase_uid").notNull().unique("users_firebase_uid_unique"),
    // E.164 (`+216` and 8 digits for Tunisia), taken from the verified token, never
    // from the request body. Nullable so that account deletion can anonymise it.
    phoneE164: text("phone_e164").unique("users_phone_e164_unique"),
    lang: text("lang").$type<UserLang>(),
    // The account holder's name (#496), asked once: copied into each order's pickup so the
    // courier knows whom to ask for. Null until given; cleared when the account is anonymised.
    name: text("name"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    // Set by account deletion (#165); a deleted user can no longer call the API.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // Session revocation (#97): ID tokens whose sign-in time (`auth_time`) is not
    // after this instant are refused. Set on ban, role removal, phone change and
    // deletion; whole seconds, like `auth_time`.
    tokensValidAfter: timestamp("tokens_valid_after", { withTimezone: true }),
    // Banned by ops (#97): the user is refused (403) even with a fresh sign-in.
    bannedAt: timestamp("banned_at", { withTimezone: true }),
  },
  (table) => [
    check("users_phone_e164_format", sql`${table.phoneE164} ~ '^\\+[1-9][0-9]{6,14}$'`),
    check("users_lang_check", sql`${table.lang} in ('fr', 'ar', 'en')`),
    check("users_name_length", sql`${table.name} is null or char_length(btrim(${table.name})) between 1 and 120`),
  ],
);

export const insertUserSchema = createInsertSchema(usersTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof usersTable.$inferSelect;
