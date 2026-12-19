import { asc, eq } from "drizzle-orm";
import { db, userRolesTable, usersTable, type UserLang, type UserRole } from "@workspace/db";

export type RoleGrant = { role: UserRole; shopId: string | null };

/** The signed-in user as stored in Postgres: the only source of roles (ADR 0007). */
export type Principal = {
  userId: string;
  firebaseUid: string;
  phoneE164: string | null;
  lang: UserLang | null;
  /** The name given once for pickups (#496); null until given. */
  name: string | null;
  roles: RoleGrant[];
  createdAt: Date;
  deletedAt: Date | null;
  /** Session revocation cutoff (#97); compared with the token's `auth_time`. */
  tokensValidAfter: Date | null;
  bannedAt: Date | null;
};

/** Load the user and roles for a verified Firebase uid, or null if not provisioned yet. */
export async function loadPrincipal(firebaseUid: string): Promise<Principal | null> {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.firebaseUid, firebaseUid)).limit(1);
  if (!user) return null;
  const roles = await db
    .select({ role: userRolesTable.role, shopId: userRolesTable.shopId })
    .from(userRolesTable)
    .where(eq(userRolesTable.userId, user.id))
    .orderBy(asc(userRolesTable.id));
  return {
    userId: user.id,
    firebaseUid: user.firebaseUid,
    phoneE164: user.phoneE164,
    lang: user.lang,
    name: user.name,
    roles,
    createdAt: user.createdAt,
    deletedAt: user.deletedAt,
    tokensValidAfter: user.tokensValidAfter,
    bannedAt: user.bannedAt,
  };
}

/** Whether the principal holds `role` (for `shop_member`, optionally in a given shop). */
export function hasRole(principal: Principal, role: UserRole, shopId?: string): boolean {
  return principal.roles.some((g) => g.role === role && (shopId === undefined || g.shopId === shopId));
}

export function hasAnyRole(principal: Principal, roles: readonly UserRole[]): boolean {
  return principal.roles.some((g) => roles.includes(g.role));
}
