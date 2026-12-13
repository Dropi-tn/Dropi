import { readFileSync } from "node:fs";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Price by size, weight and route (#466) end to end, on the real app and a migrated
// throwaway Postgres: ops load the grid of `fixtures/default-price-grid.csv` (the
// proposed Grand Tunis default: small 7, medium 9, large 12 TND within a governorate,
// +1 TND to another one, +0 / +1 / +3 / +6 TND by weight), activate it, and every
// size × weight × route a customer quotes must cost exactly the CSV's amount. Only
// Firebase token verification is faked. Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `pg${Date.now()}`;

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    verifyIdToken: vi.fn(async (token: string) => {
      if (!token.startsWith("tok-")) throw Object.assign(new Error("bad"), { code: "auth/argument-error" });
      return { uid: token.slice(4), auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: "phone" } };
    }),
  };
});

type Row = { from: string; to: string; size: string; weightBracket: string; amountMillimes: number };

/** The fixture rows, with the zone names of the CSV turned into this run's zone codes. */
function fixture(zone: (name: string) => string): Row[] {
  const [header, ...lines] = readFileSync(new URL("./fixtures/default-price-grid.csv", import.meta.url), "utf8")
    .trim()
    .split("\n");
  expect(header).toBe("from,to,size,weight_bracket,amount_millimes");
  return lines.map((line) => {
    const [from, to, size, weightBracket, amount] = line.split(",");
    return { from: zone(from), to: zone(to), size, weightBracket, amountMillimes: Number(amount) };
  });
}

describe.skipIf(!hasDb)("price grid by size, weight and route (#466)", () => {
  let dbModule: typeof import("@workspace/db");
  let flagsModule: typeof import("../src/lib/flags");
  let app: import("express").Express;
  const as = (who: "ops" | "customer") => `Bearer tok-${run}-${who}`;
  const zone = (name: string) => `${run}-${name}`;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  let previouslyActive: string[] = [];
  let grid: Row[];

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    flagsModule = await import("../src/lib/flags");
    app = (await import("../src/app")).default;
    grid = fixture(zone);
    for (const role of ["ops", "customer"]) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${role}`]);
      await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, role]);
    }
    for (const name of ["tunis", "ariana"])
      await q("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z')", [zone(name)]);
    previouslyActive = (
      await q<{ id: string }>("update price_tables set status = 'archived' where status = 'active' returning id")
    ).rows.map((r) => r.id);
    await q("delete from runtime_config where key in ('booking', 'pilot_cities')");
    await q("insert into runtime_config (key, value) values ('booking', 'true'), ('pilot_cities', $1)", [
      JSON.stringify([zone("tunis"), zone("ariana")]),
    ]);
    flagsModule.flags.reset();
    await q("delete from rate_limits where key like 'quotes-user:%'");
  });

  afterAll(async () => {
    if (!dbModule) return;
    const mine = "(select id from users where firebase_uid like $1)";
    await q(`delete from quotes where user_id in ${mine}`, [`${run}-%`]);
    await q("delete from price_tables where name like $1", [`${run}%`]); // cascades to prices
    if (previouslyActive.length) await q("update price_tables set status = 'active' where id = any($1)", [previouslyActive]);
    await q("delete from zones where code like $1", [`${run}-%`]);
    await q(`delete from idempotency_keys where user_id in ${mine}`, [`${run}-%`]);
    await q(`delete from user_roles where user_id in ${mine}`, [`${run}-%`]);
    await q("delete from users where firebase_uid like $1", [`${run}-%`]);
    await q("delete from runtime_config where key in ('booking', 'pilot_cities')");
    flagsModule.flags.reset();
    await dbModule.pool.end();
  });

  it("the fixture is the full grid: 4 routes × 3 sizes × 4 weights", () => {
    expect(grid).toHaveLength(48);
    expect(new Set(grid.map((r) => `${r.from}|${r.to}|${r.size}|${r.weightBracket}`)).size).toBe(48);
  });

  it("ops load and activate the CSV grid, and every quote matches it", async () => {
    const draft = await request(app)
      .post("/api/v1/ops/price-tables")
      .set("Authorization", as("ops"))
      .send({ name: `${run} grid` });
    expect(draft.status).toBe(201);
    const id = draft.body.id as string;
    const put = await request(app)
      .put(`/api/v1/ops/price-tables/${id}/prices`)
      .set("Authorization", as("ops"))
      .send({ prices: grid });
    expect(put.status).toBe(200);
    // The editor reads back exactly what it sent.
    const key = (r: Row) => `${r.from}|${r.to}|${r.size}|${r.weightBracket}`;
    const byKey = (rows: Row[]) => [...rows].sort((a, b) => key(a).localeCompare(key(b)));
    expect(byKey(put.body.prices)).toEqual(byKey(grid));
    expect((await request(app).post(`/api/v1/ops/price-tables/${id}/activate`).set("Authorization", as("ops"))).status).toBe(200);

    for (const row of grid) {
      const res = await request(app)
        .post("/api/v1/quotes")
        .set("Authorization", as("customer"))
        .send({ pickupZoneCode: row.from, deliveryZoneCode: row.to, size: row.size, weightBracket: row.weightBracket });
      expect(res.status, key(row)).toBe(201);
      expect(res.body.totalMillimes, key(row)).toBe(row.amountMillimes);
      expect(res.body.lines).toEqual([{ kind: "delivery_fee", amountMillimes: row.amountMillimes }]);
    }
  });
});
