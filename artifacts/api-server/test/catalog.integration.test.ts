import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// GET /v1/zones and /v1/slots against a migrated throwaway Postgres (#139). Never production.
const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("public zones and slots (#139)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: typeof import("../src/app").default;
  let catalog: typeof import("../src/routes/v1/catalog");
  const run = `c${Date.now()}`;
  let zoneId: string;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    catalog = await import("../src/routes/v1/catalog");
    const q = dbModule.pool;
    zoneId = (
      await q.query<{ id: string }>(
        "insert into zones (code, name_fr, name_ar, name_en, sort_order, governorates) values ($1, 'Ariana', 'أريانة', 'Ariana', 2, '{Ariana}') returning id",
        [`${run}-ariana`],
      )
    ).rows[0].id;
    await q.query("insert into zones (code, name_fr, name_ar, name_en, sort_order) values ($1, 'Tunis', 'تونس', 'Tunis', 1)", [
      `${run}-tunis`,
    ]);
    await q.query("insert into zones (code, name_fr, name_ar, name_en, active) values ($1, 'Off', 'Off', 'Off', false)", [
      `${run}-off`,
    ]);
    // Tomorrow in Tunis: 09:00 and 10:00 local (= 08:00/09:00 UTC), and 00:30 the day after (outside).
    const day = catalog.addDays(catalog.tunisToday(), 1)!;
    const next = catalog.addDays(day, 1)!;
    const slot = (start: string, end: string, capacity: number, booked: number) =>
      q.query("insert into slots (zone_id, starts_at, ends_at, capacity, booked) values ($1, $2, $3, $4, $5)", [
        zoneId,
        start,
        end,
        capacity,
        booked,
      ]);
    await slot(`${day}T09:00:00+01:00`, `${day}T10:00:00+01:00`, 5, 2);
    await slot(`${day}T10:00:00+01:00`, `${day}T11:00:00+01:00`, 3, 3);
    await slot(`${day}T00:00:00+01:00`, `${day}T01:00:00+01:00`, 1, 0); // first minute of the local day
    await slot(`${next}T00:30:00+01:00`, `${next}T01:30:00+01:00`, 1, 0); // next local day
  });

  afterAll(async () => {
    await dbModule.pool.query("delete from slots where zone_id in (select id from zones where code like $1)", [`${run}-%`]);
    await dbModule.pool.query("delete from zones where code like $1", [`${run}-%`]);
    await dbModule.pool.end();
  });

  it("lists active zones in display order, with names in three languages and their governorates, cacheable", async () => {
    const res = await request(app).get("/api/v1/zones");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe(catalog.ZONES_CACHE);
    const mine = res.body.items.filter((z: { code: string }) => z.code.startsWith(run));
    expect(mine).toEqual([
      { code: `${run}-tunis`, name: { fr: "Tunis", ar: "تونس", en: "Tunis" }, governorates: [] }, // not listed yet (#490)
      { code: `${run}-ariana`, name: { fr: "Ariana", ar: "أريانة", en: "Ariana" }, governorates: ["Ariana"] },
    ]);
  });

  it("refuses a zone governorate that isn't one of the 24 exact names (#490)", async () => {
    await expect(
      dbModule.pool.query(
        "insert into zones (code, name_fr, name_ar, name_en, active, governorates) values ($1, 'B', 'ب', 'B', false, '{Beja}')",
        [`${run}-typo`],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await dbModule.pool.query(
      "insert into zones (code, name_fr, name_ar, name_en, active, governorates) values ($1, 'B', 'ب', 'B', false, '{Béja,Le Kef}')",
      [`${run}-ok`],
    );
  });

  it("lists a local day's slots with remaining capacity (full ones at 0), cacheable", async () => {
    const day = catalog.addDays(catalog.tunisToday(), 1);
    const res = await request(app).get(`/api/v1/slots?zone=${run}-ariana&date=${day}`);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe(catalog.SLOTS_CACHE);
    expect(res.body.items.map((s: { startsAt: string; remaining: number }) => [s.startsAt, s.remaining])).toEqual([
      [new Date(`${day}T00:00:00+01:00`).toISOString(), 1],
      [new Date(`${day}T09:00:00+01:00`).toISOString(), 3],
      [new Date(`${day}T10:00:00+01:00`).toISOString(), 0],
    ]);
    expect(res.body.items[0].id).toMatch(/^\d+$/);
  });

  it("unknown or inactive zone -> 404, not cached", async () => {
    const day = catalog.tunisToday();
    for (const code of ["nowhere", `${run}-off`]) {
      const res = await request(app).get(`/api/v1/slots?zone=${code}&date=${day}`);
      expect(res.status).toBe(404);
      expect(res.headers["cache-control"]).toBe("private, no-store");
    }
  });

  it("a zone without slots that day -> empty list", async () => {
    const res = await request(app).get(`/api/v1/slots?zone=${run}-tunis&date=${catalog.tunisToday()}`);
    expect(res.body).toEqual({ items: [] });
  });
});
