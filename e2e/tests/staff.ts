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
  return run.stdout;
}

/** Grants `role` to the Dropi user of this Firebase uid (the user must have signed in once). */
export function grantRole(uid: string, role: "ops" | "admin" | "support") {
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

/**
 * One booked order for tomorrow 09:00 (Tunis) in the E2E zones, and one active courier,
 * both new on every call (ops console #159). Returns the order's public code, the
 * courier's name and the pickup day. `payer`: who pays the delivery (ADR 0025). Throwaway
 * database only.
 */
export function seedOpsOrder(
  tag: string,
  payer: "sender" | "recipient" = "sender",
): { code: string; courier: string; day: string; recipientPhone: string } {
  seedZones();
  const script = `
    import { randomInt } from "node:crypto";
    import { pool } from "@workspace/db";
    const q = (text, values = []) => pool.query(text, values);
    const tag = process.env.SEED_TAG;
    const n = Date.now().toString(36).toUpperCase().slice(-6) + randomInt(1000, 9999);
    const zone = async (code) => (await q("select id from zones where code = $1", [code])).rows[0].id;
    const [north, south] = [await zone("e2e-nord"), await zone("e2e-sud")];
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tunis" }).format(new Date());
    const day = new Date(Date.parse(today + "T12:00:00Z") + 86400000).toISOString().slice(0, 10);
    const slot = (await q(
      "insert into slots (zone_id, starts_at, ends_at, capacity) values ($1, $2, $3, 100000) on conflict (zone_id, starts_at) do update set capacity = greatest(slots.capacity, 100000) returning id",
      [north, day + "T09:00:00+01:00", day + "T11:00:00+01:00"],
    )).rows[0].id;
    const table = (await q("insert into price_tables (name) values ($1) returning id", ["E2E ops " + n])).rows[0].id;
    const customer = (await q("insert into users (firebase_uid) values ($1) returning id", ["e2e-ops-" + n])).rows[0].id;
    const phone = () => "+2162" + String(randomInt(1e6, 1e7 - 1));
    const recipientPhone = phone(); // the support search finds the order by it (#186)
    // Every key a real booking stores (create-order.ts), so the contact reveal can answer.
    const snap = (name, phoneE164 = phone()) => JSON.stringify({ governorate: "Tunis", delegation: "La Marsa", area: "Lac 2", landmark: "Pres de la poste", street: null, lat: null, lng: null, recipientName: name, recipientPhoneE164: phoneE164 });
    const code = "DRP-E2E" + n; // unique per call, even across parallel projects
    const order = (await q(
      "insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes, slot_id, cod_millimes, payer) values ($1, $2, $3, $4, $5, $6, 'small', $7, 7500, $8, 40000, $9) returning id",
      [code, customer, north, south, snap("Sami Ben Ali"), snap("Amira Trabelsi", recipientPhone), table, slot, process.env.SEED_PAYER],
    )).rows[0].id;
    // The first timeline event, as a real booking writes it (#147).
    await q("insert into order_events (order_id, seq, from_status, to_status, actor_id, actor_role) values ($1, 1, null, 'booked', $2, 'customer')", [order, customer]);
    const courier = "Coursier " + tag + " " + n;
    await q("insert into couriers (name, phone_e164, zone_id) values ($1, $2, $3)", [courier, "+2169" + String(randomInt(1e6, 1e7 - 1)), north]);
    process.stdout.write(JSON.stringify({ code, courier, day, recipientPhone }));
    await pool.end();`;
  const out = apiServer(["tsx", "--input-type=module", "-e", script], { SEED_TAG: tag, SEED_PAYER: payer });
  return JSON.parse(out.slice(out.indexOf("{"))) as { code: string; courier: string; day: string; recipientPhone: string };
}

/**
 * Marks a seeded order (seedOpsOrder) delivered now by its courier, with the timeline event
 * a real delivery writes, and opens pilot cash recording (`pilot_cash`, and with `ledger` the
 * ledger and daily closes, `courier_cash`) for the whole run
 * (throwaway database). For the console's cash page (#449). The API reads settings
 * through a 60 s cache: wait for it after the first call.
 */
export function deliverForCash(code: string, courier: string, opts: { ledger?: boolean } = {}): void {
  const script = `
    import { pool } from "@workspace/db";
    const q = (text, values = []) => pool.query(text, values);
    const courierId = (await q("select id from couriers where name = $1", [process.env.COURIER])).rows[0].id;
    const order = (await q(
      "update orders set status = 'delivered', courier_id = $2, version = version + 1, updated_at = now() where public_code = $1 returning id",
      [process.env.CODE, courierId],
    )).rows[0].id;
    await q("insert into order_events (order_id, seq, from_status, to_status, actor_role) values ($1, 2, 'in_transit', 'delivered', 'ops')", [order]);
    await q("insert into runtime_config (key, value, updated_by) values ('pilot_cash', 'true', 'e2e') on conflict (key) do update set value = 'true'");
    // The ledger and the daily closes (#180, #451) for the rest of the run, when asked.
    if (process.env.LEDGER === "1")
      await q("insert into runtime_config (key, value, updated_by) values ('courier_cash', 'true', 'e2e') on conflict (key) do update set value = 'true'");
    await pool.end();`;
  apiServer(["tsx", "--input-type=module", "-e", script], { CODE: code, COURIER: courier, LEDGER: opts.ledger ? "1" : "0" });
}

/** Turns a boolean runtime setting on for the rest of the run (the API reads it within 60 s). */
export function enableSetting(key: "courier_applications"): void {
  const script = `
    import { pool } from "@workspace/db";
    await pool.query("insert into runtime_config (key, value, updated_by) values ($1, 'true', 'e2e') on conflict (key) do update set value = 'true'", [process.env.KEY]);
    await pool.end();`;
  apiServer(["tsx", "--input-type=module", "-e", script], { KEY: key });
}
