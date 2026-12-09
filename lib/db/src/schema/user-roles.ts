import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { bigserial, check, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { z } from "zod/v4";
import { usersTable } from "./users";

// Roles of a user (ADR 0007, #95). The API reads them from here on every request;
// Firebase custom claims may mirror them only as a UI hint. Granting the first
// staff role happens through the audited seed workflow (#160), never over HTTP.

// Role values are enforced by a CHECK constraint (#95). Adding a role relaxes the
// constraint (expand-only: old code keeps working); removing one is a contract step.
export const USER_ROLES = ["customer", "courier", "ops", "support", "admin", "shop_member"] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** Roles that act on other people's data (ops console). */
export const STAFF_ROLES = ["ops", "support", "admin"] as const satisfies readonly UserRole[];

const roleList = sql.raw(USER_ROLES.map((r) => `'${r}'`).join(", "));

export const userRolesTable = pgTable(
  "user_roles",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id),
    role: text("role").$type<UserRole>().notNull(),
    // Only for `shop_member` (shops arrive with #28; no foreign key until then).
    shopId: uuid("shop_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // One row per (user, role, shop); NULL shop ids compare equal, so a user holds a
    // global role at most once. Its leading column also serves lookups by user_id.
    unique("user_roles_user_role_shop_unique").on(table.userId, table.role, table.shopId).nullsNotDistinct(),
    check("user_roles_role_check", sql`${table.role} in (${roleList})`),
    // A shop id exactly when the role is shop_member.
    check("user_roles_shop_check", sql`(${table.role} = 'shop_member') = (${table.shopId} is not null)`),
  ],
);

export const insertUserRoleSchema = createInsertSchema(userRolesTable).omit({ id: true, createdAt: true });
export type InsertUserRole = z.infer<typeof insertUserRoleSchema>;
export type UserRoleRow = typeof userRolesTable.$inferSelect;
