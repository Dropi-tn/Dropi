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

/**
 * Everything a real booking needs (#155), idempotent, safe to run from every project
 * in parallel: the E2E zones open for booking (`booking` on, both zones in
 * `pilot_cities`), a small-parcel price between them in the active price table (the
 * same amounts the ops price-table spec saves, so a table it activates in parallel
 * prices the route the same) and pickup slots in the north zone for the next 7 days.
 * Throwaway database only: this turns `booking` on for the whole run.
 */
export function seedBooking() {
  seedZones();
  const script = `
    import { pool } from "@workspace/db";
    const q = (text, values = []) => pool.query(text, values);
    const zone = async (code) => (await q("select id from zones where code = $1", [code])).rows[0].id;
    const [north, south] = [await zone("e2e-nord"), await zone("e2e-sud")];
    let active = (await q("select id from price_tables where status = 'active'")).rows[0]?.id;
    if (!active) {
      await q("insert into price_tables (name, status, activated_at) values ('E2E booking', 'active', now()) on conflict do nothing");
      active = (await q("select id from price_tables where status = 'active'")).rows[0].id;
    }
    await q(
      "insert into prices (price_table_id, from_zone_id, to_zone_id, size, amount_millimes) values ($1, $2, $3, 'small', 7500), ($1, $3, $2, 'small', 8000) on conflict do nothing",
      [active, north, south],
    );
    await q("insert into runtime_config (key, value, updated_by) values ('booking', 'true', 'e2e') on conflict (key) do update set value = 'true'");
    const cities = (await q("select value from runtime_config where key = 'pilot_cities'")).rows[0]?.value ?? [];
    const open = JSON.stringify([...new Set([...cities, "e2e-nord", "e2e-sud"])]);
    await q("insert into runtime_config (key, value, updated_by) values ('pilot_cities', $1, 'e2e') on conflict (key) do update set value = $1", [open]);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tunis" }).format(new Date());
    for (let i = 1; i <= 7; i++) {
      const day = new Date(Date.parse(today + "T12:00:00Z") + i * 86400000).toISOString().slice(0, 10);
      await q(
        "insert into slots (zone_id, starts_at, ends_at, capacity) values ($1, $2, $3, 100000) on conflict (zone_id, starts_at) do update set capacity = greatest(slots.capacity, 100000)",
        [north, day + "T09:00:00+01:00", day + "T11:00:00+01:00"],
      );
    }
    await pool.end();`;
  apiServer(["tsx", "--input-type=module", "-e", script], {});
}
