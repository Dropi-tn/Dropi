import { pathToFileURL } from "node:url";
import { and, eq, isNull } from "drizzle-orm";
import { db, pool, usersTable, type UserRole } from "@workspace/db";
import { grantRole, removeRole } from "../lib/auth/sessions";

// Grant or remove a staff/courier role (#160). Roles are never grantable over HTTP
// (ADR 0007); this runs only from the manual "Grant or remove a role" workflow
// (production Environment, PROD_DEPLOYERS) or against a throwaway database:
//
//   ROLE_UID=<firebase uid> ROLE_NAME=ops ROLE_ACTION=grant ROLE_OPERATOR=<github login> \
//     pnpm --filter @workspace/api-server exec tsx src/cli/grant-role.ts
//
// The change and its audit event are written in one transaction; re-running is a
// no-op. Removing a role ends the user's sessions (#97). Prints ids only.

export const MANAGED_ROLES = ["ops", "support", "admin", "courier"] as const satisfies readonly UserRole[];
export type ManagedRole = (typeof MANAGED_ROLES)[number];

export type RoleChange = { uid: string; role: string; action: string; operator: string };
export type RoleChangeResult = { userId: string; role: ManagedRole; action: "grant" | "remove"; changed: boolean };

export class RoleChangeError extends Error {}

export async function changeRole(input: RoleChange): Promise<RoleChangeResult> {
  const uid = input.uid.trim();
  if (!/^[A-Za-z0-9]{1,128}$/.test(uid)) throw new RoleChangeError("ROLE_UID must be a Firebase uid (letters and digits).");
  if (!(MANAGED_ROLES as readonly string[]).includes(input.role)) {
    throw new RoleChangeError(`ROLE_NAME must be one of ${MANAGED_ROLES.join(", ")}.`);
  }
  if (input.action !== "grant" && input.action !== "remove") throw new RoleChangeError("ROLE_ACTION must be grant or remove.");
  if (!/^[A-Za-z0-9-]{1,39}$/.test(input.operator)) throw new RoleChangeError("ROLE_OPERATOR must be a GitHub login.");
  const role = input.role as ManagedRole;
  const action = input.action;

  const [user] = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(and(eq(usersTable.firebaseUid, uid), isNull(usersTable.deletedAt)))
    .limit(1);
  if (!user) {
    throw new RoleChangeError(
      "No active Dropi user with this Firebase uid. The person must sign in once in the app (POST /api/v1/me) first.",
    );
  }

  const actor = { userId: null, role: "system" as const, githubLogin: input.operator };
  const changed = await db.transaction((tx) =>
    action === "grant" ? grantRole(tx, user.id, role, actor) : removeRole(tx, user.id, role, actor),
  );
  return { userId: user.id, role, action, changed };
}

async function main(): Promise<number> {
  try {
    const result = await changeRole({
      uid: process.env.ROLE_UID ?? "",
      role: process.env.ROLE_NAME ?? "",
      action: process.env.ROLE_ACTION ?? "",
      operator: process.env.ROLE_OPERATOR ?? "",
    });
    const verb = result.action === "grant" ? "granted to" : "removed from";
    console.log(
      result.changed
        ? `Role ${result.role} ${verb} user ${result.userId} (audited).`
        : `No change: user ${result.userId} ${result.action === "grant" ? "already has" : "does not have"} role ${result.role}.`,
    );
    return 0;
  } catch (err) {
    if (err instanceof RoleChangeError) {
      console.error(`::error::${err.message}`);
      return 1;
    }
    throw err;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
