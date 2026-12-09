import type { Request } from "express";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, userRolesTable, usersTable, type UserRole } from "@workspace/db";
import { recordAuditEvent } from "../audit";

// Session revocation, bans and role changes (ADR 0007, #97).
//
// Revocation is enforced in Postgres, not by Firebase: `users.tokens_valid_after`
// is compared with the ID token's `auth_time` (the original sign-in time, which a
// token refresh does not change) on every /v1 request, before any route runs. So a
// revoked session is refused immediately and its Firebase refresh token can no
// longer produce an accepted ID token; the user has to sign in again (SMS code).
// This needs no IAM on the runtime service account and no call to Firebase per request.
//
// Roles are read from Postgres on every request, so granting or removing a role
// takes effect at once. Removing a role additionally revokes the sessions (ADR 0007),
// so a demoted staff member also loses any screen opened with the old role.
//
// Every function takes the transaction of the business change and writes its audit
// event in it. Summaries hold ids and reasons only, never personal data.

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;

/**
 * Who made the change. `githubLogin` identifies a team member acting through a
 * manual GitHub workflow (e.g. granting the first staff role, #160).
 */
export type Actor = { userId: string | null; role: UserRole | "system"; githubLogin?: string };

export type RevocationReason = "ban" | "role_removed" | "phone_changed" | "account_deleted" | "manual";

const audit = (
  executor: Executor,
  actor: Actor,
  action: string,
  userId: string,
  summary: Record<string, unknown>,
  req?: Pick<Request, "id">,
) =>
  recordAuditEvent(
    executor,
    {
      actorId: actor.userId,
      actorRole: actor.role,
      action,
      entityType: "user",
      entityId: userId,
      summary: actor.githubLogin ? { ...summary, via: "github-workflow", githubLogin: actor.githubLogin } : summary,
    },
    req,
  );

/**
 * Refuse every ID token of `userId` signed in at or before now (or at or before
 * `before`, to keep the caller's own newer session, e.g. after a phone change).
 * Stored in whole seconds, like the token's `auth_time`.
 */
export async function revokeSessions(
  executor: Executor,
  userId: string,
  actor: Actor,
  reason: RevocationReason,
  options: { before?: Date; req?: Pick<Request, "id"> } = {},
): Promise<void> {
  const cutoff = options.before
    ? sql`date_trunc('second', ${options.before.toISOString()}::timestamptz)`
    : sql`date_trunc('second', now())`;
  await executor
    .update(usersTable)
    // Never move the cutoff backwards: an older `before` must not revive revoked sessions.
    .set({ tokensValidAfter: sql`greatest(${usersTable.tokensValidAfter}, ${cutoff})`, updatedAt: new Date() })
    .where(eq(usersTable.id, userId));
  await audit(executor, actor, "session.revoke", userId, { reason }, options.req);
}

/** Ban a user: refused (403) from now on, and current sessions end (401). */
export async function banUser(executor: Executor, userId: string, actor: Actor, req?: Pick<Request, "id">): Promise<void> {
  await executor.update(usersTable).set({ bannedAt: new Date(), updatedAt: new Date() }).where(eq(usersTable.id, userId));
  await audit(executor, actor, "user.ban", userId, {}, req);
  await revokeSessions(executor, userId, actor, "ban", { req });
}

export async function unbanUser(executor: Executor, userId: string, actor: Actor, req?: Pick<Request, "id">): Promise<void> {
  await executor.update(usersTable).set({ bannedAt: null, updatedAt: new Date() }).where(eq(usersTable.id, userId));
  await audit(executor, actor, "user.unban", userId, {}, req);
}

/** Grant a role (idempotent). Takes effect on the next request; no revocation needed. */
export async function grantRole(
  executor: Executor,
  userId: string,
  role: UserRole,
  actor: Actor,
  options: { shopId?: string; req?: Pick<Request, "id"> } = {},
): Promise<boolean> {
  const inserted = await executor
    .insert(userRolesTable)
    .values({ userId, role, shopId: options.shopId ?? null })
    .onConflictDoNothing()
    .returning({ id: userRolesTable.id });
  if (inserted.length === 0) return false;
  await audit(executor, actor, "role.grant", userId, { role, shopId: options.shopId ?? null }, options.req);
  return true;
}

/** Remove a role and end the user's sessions. Returns false if the user did not hold it. */
export async function removeRole(
  executor: Executor,
  userId: string,
  role: UserRole,
  actor: Actor,
  options: { shopId?: string; req?: Pick<Request, "id"> } = {},
): Promise<boolean> {
  const deleted = await executor
    .delete(userRolesTable)
    .where(
      and(
        eq(userRolesTable.userId, userId),
        eq(userRolesTable.role, role),
        options.shopId ? eq(userRolesTable.shopId, options.shopId) : isNull(userRolesTable.shopId),
      ),
    )
    .returning({ id: userRolesTable.id });
  if (deleted.length === 0) return false;
  await audit(executor, actor, "role.remove", userId, { role, shopId: options.shopId ?? null }, options.req);
  await revokeSessions(executor, userId, actor, "role_removed", { req: options.req });
  return true;
}

/** True when a token signed in at `authTimeSeconds` was issued before the revocation cutoff. */
export function isRevoked(authTimeSeconds: number, tokensValidAfter: Date | null): boolean {
  return tokensValidAfter !== null && authTimeSeconds * 1000 <= tokensValidAfter.getTime();
}
