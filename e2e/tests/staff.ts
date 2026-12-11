import { spawnSync } from "node:child_process";
import path from "node:path";

// Test-only staff setup for the ops console specs, against the emulators' throwaway
// Postgres (DATABASE_URL, CI or local Docker; never production). Roles are never
// granted over HTTP (ADR 0007), so this runs the same CLI as the grant-role workflow.
const root = path.resolve(import.meta.dirname, "../..");
export const hasDatabase = Boolean(process.env.DATABASE_URL);

function apiServer(args: string[], env: Record<string, string>) {
  const run = spawnSync("pnpm", ["--filter", "@workspace/api-server", "exec", ...args], {
    cwd: root,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  if (run.status !== 0) throw new Error(`${args.join(" ")} failed: ${run.stderr || run.stdout}`);
}

/** Grants `role` to the Dropi user of this Firebase uid (the user must have signed in once). */
export function grantRole(uid: string, role: "ops" | "admin") {
  apiServer(["tsx", "src/cli/grant-role.ts"], { ROLE_UID: uid, ROLE_NAME: role, ROLE_ACTION: "grant", ROLE_OPERATOR: "e2e" });
}

/** Two active test zones (idempotent), so the price grid has rows and columns. */
export const E2E_ZONES = [
  { code: "e2e-nord", fr: "Nord E2E", ar: "الشمال E2E", en: "North E2E", sortOrder: 9001 },
  { code: "e2e-sud", fr: "Sud E2E", ar: "الجنوب E2E", en: "South E2E", sortOrder: 9002 },
] as const;

export function seedZones() {
  const values = E2E_ZONES.map((z) => ({ code: z.code, nameFr: z.fr, nameAr: z.ar, nameEn: z.en, sortOrder: z.sortOrder }));
  const script = `
    import { db, pool, zonesTable } from "@workspace/db";
    await db.insert(zonesTable).values(${JSON.stringify(values)}).onConflictDoNothing();
    await pool.end();`;
  apiServer(["tsx", "--input-type=module", "-e", script], {});
}
