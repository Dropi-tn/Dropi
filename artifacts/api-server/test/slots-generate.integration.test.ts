import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { standardWindows } from "../src/lib/slots";
import { tunisToday } from "../src/lib/tunis-day";

// Standard pickup slots (#469, ADR 0025) on the real app and a migrated throwaway
// Postgres. Only Firebase token verification is faked. Never production.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `sl${Date.now()}`;

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    verifyIdToken: vi.fn(async (token: string) => {
      if (!token.startsWith("tok-")) throw Object.assign(new Error("bad"), { code: "auth/argument-error" });
      return { uid: token.slice(4), auth_time: Math.floor(Date.now() / 1000) };
    }),
  };
});

const defaults = {
  pilot_cities: ["x"],
  pickup_windows: [
    { start: "09:00", end: "12:00" },
    { start: "12:00", end: "15:00" },
    { start: "15:00", end: "18:00" },
  ],
  pickup_days: [1, 2, 3, 4, 5, 6],
  pickup_slot_capacity: 20,
};

describe("standard windows (pure)", () => {
  it("lists Monday to Saturday windows in Tunis time, future ones only", () => {
    // Saturday 2026-12-12 at 13:00 in Tunis (12:00 UTC): only the 15:00 window is left today.
    const now = new Date("2026-12-12T12:00:00Z");
    expect(tunisToday(now)).toBe("2026-12-12");
    const w = standardWindows(defaults, 3, now);
    // Saturday (1 left), Sunday (closed), Monday (3).
    expect(w.map((x) => x.startsAt.toISOString())).toEqual([
      "2026-12-12T14:00:00.000Z",
      "2026-12-14T08:00:00.000Z",
      "2026-12-14T11:00:00.000Z",
      "2026-12-14T14:00:00.000Z",
    ]);
    expect(w[0]!.endsAt.toISOString()).toBe("2026-12-12T17:00:00.000Z");
  });

  it("uses the Tunis calendar day near midnight", () => {
    // 23:30 UTC on Sunday is 00:30 on Monday in Tunis: Monday's three windows are all ahead.
    const w = standardWindows(defaults, 1, new Date("2026-12-13T23:30:00Z"));
    expect(w).toHaveLength(3);
    expect(w[0]!.startsAt.toISOString()).toBe("2026-12-14T08:00:00.000Z");
  });
});

describe.skipIf(!hasDb)("/api/v1/ops/slots (#469)", () => {
  let dbModule: typeof import("@workspace/db");
  let flagsModule: typeof import("../src/lib/flags");
  let app: import("express").Express;
  const zone = (s: string) => `${run}-${s}`;
  const as = (who: string) => `Bearer tok-${run}-${who}`;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const count = async (z: string) =>
    (await q<{ n: number }>("select count(*)::int n from slots s join zones z on z.id = s.zone_id where z.code = $1", [zone(z)]))
      .rows[0].n;
  const generate = (days: unknown, who = "ops") =>
    request(app)
      .post("/api/v1/ops/slots/generate")
      .set("Authorization", as(who))
      .set("Idempotency-Key", randomUUID())
      .send(days === undefined ? {} : { days });

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    flagsModule = await import("../src/lib/flags");
    app = (await import("../src/app")).default;
    for (const role of ["ops", "admin", "customer"]) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${role}`]);
      await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, role]);
    }
    for (const s of ["a", "b", "closed"]) {
      await q("insert into zones (code, name_fr, name_ar, name_en, active) values ($1, 'Z', 'م', 'Z', $2)", [
        zone(s),
        s !== "closed",
      ]);
    }
  });

  beforeEach(async () => {
    await q("delete from runtime_config where key in ('pilot_cities', 'pickup_days', 'pickup_windows', 'pickup_slot_capacity')");
    // Every day, so the number of slots doesn't depend on today's weekday.
    await q("insert into runtime_config (key, value) values ('pilot_cities', $1), ('pickup_days', $2)", [
      JSON.stringify([zone("a"), zone("b"), zone("closed")]),
      JSON.stringify([1, 2, 3, 4, 5, 6, 7]),
    ]);
    flagsModule.flags.reset();
  });

  afterAll(async () => {
    if (!dbModule) return;
    await q("delete from runtime_config where key in ('pilot_cities', 'pickup_days', 'pickup_windows', 'pickup_slot_capacity')");
    flagsModule.flags.reset();
    await q("delete from slots where zone_id in (select id from zones where code like $1)", [`${run}-%`]);
    await q("delete from zones where code like $1", [`${run}-%`]);
    await dbModule.pool.end();
  });

  it("creates the standard slots of every open pilot zone once; a repeat creates nothing", async () => {
    const first = await generate(3);
    expect(first.status).toBe(200);
    expect(first.body.zones).toBe(2); // the inactive zone gets none
    const perZone = await count("a");
    expect(perZone).toBeGreaterThanOrEqual(6); // 3 days × 3 windows, minus today's past ones
    expect(perZone).toBeLessThanOrEqual(9);
    expect(first.body.created).toBe(perZone * 2);
    expect(await count("closed")).toBe(0);
    const { rows } = await q<{ capacity: number; booked: number; mins: number }>(
      "select capacity, booked, extract(epoch from ends_at - starts_at)::int / 60 mins from slots s join zones z on z.id = s.zone_id where z.code = $1",
      [zone("a")],
    );
    expect(rows.every((r) => r.capacity === 20 && r.booked === 0 && r.mins === 180)).toBe(true);

    const again = await generate(3);
    expect(again.body.created).toBe(0);
    expect(await count("a")).toBe(perZone);
    const audit = await q("select summary from audit_events where action = 'slots.generate' order by id desc limit 1");
    expect(audit.rows[0].summary).toEqual({ days: 3, zones: 2, created: 0, closed: 0, removed: 0, adjusted: 0 });
    expect(again.body).toMatchObject({ closed: 0, removed: 0, adjusted: 0 });
  });

  it("follows the configured windows and capacity", async () => {
    await q("insert into runtime_config (key, value) values ('pickup_windows', $1), ('pickup_slot_capacity', '5')", [
      JSON.stringify([{ start: "20:00", end: "21:00" }]),
    ]);
    flagsModule.flags.reset();
    await generate(2);
    const { rows } = await q<{ capacity: number }>(
      "select capacity from slots s join zones z on z.id = s.zone_id where z.code = $1 and extract(hour from starts_at at time zone 'Africa/Tunis') = 20",
      [zone("b")],
    );
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows.every((r) => r.capacity === 5)).toBe(true);
  });

  it("lists a day's slots, closes one (a cancellation doesn't reopen it), reopens it, changes capacity", async () => {
    await generate(3);
    const { rows } = await q<{ id: string; slot_day: string }>(
      "select s.id::text id, to_char(s.starts_at at time zone 'Africa/Tunis', 'YYYY-MM-DD') as slot_day from slots s join zones z on z.id = s.zone_id where z.code = $1 and s.capacity > s.booked and s.closed_at is null order by s.starts_at limit 1",
      [zone("a")],
    );
    const { id, slot_day: day } = rows[0]!;
    const list = await request(app)
      .get(`/api/v1/ops/slots?date=${day}&zone=${zone("a")}`)
      .set("Authorization", as("ops"));
    expect(list.status).toBe(200);
    expect(list.body.items[0]).toMatchObject({
      id,
      zoneCode: zone("a"),
      capacity: 20,
      booked: 0,
      closed: false,
      closedAt: null,
      full: false,
    });

    const patch = (body: Record<string, unknown>, who = "ops") =>
      request(app).patch(`/api/v1/ops/slots/${id}`).set("Authorization", as(who)).send(body);
    const remaining = async () =>
      (await request(app).get(`/api/v1/slots?zone=${zone("a")}&date=${day}`)).body.items.find((i: { id: string }) => i.id === id)
        ?.remaining;
    await q("update slots set booked = 2 where id = $1", [id]);
    const closed = await patch({ closed: true });
    expect(closed.body).toMatchObject({ capacity: 20, booked: 2, closed: true, closedAt: expect.any(String), full: false });
    expect(await remaining()).toBe(0);
    // A cancellation frees a place (booked - 1): the closed slot stays closed.
    await q("update slots set booked = booked - 1 where id = $1", [id]);
    expect(await remaining()).toBe(0);
    const below = await patch({ capacity: 0 }, "admin");
    expect(below.status).toBe(409);
    expect(below.body.details).toMatchObject({ reason: "capacity_below_booked", booked: 1 });
    const reopened = await patch({ closed: false, capacity: 30 });
    expect(reopened.body).toMatchObject({ capacity: 30, booked: 1, closed: false, closedAt: null });
    expect(await remaining()).toBe(29);
    const audit = await q("select summary from audit_events where action = 'slot.update' and entity_id = $1 order by id", [id]);
    expect(audit.rows.map((r) => r.summary)).toEqual([
      { capacityBefore: 20, capacityAfter: 20, booked: 2, closedBefore: false, closedAfter: true },
      { capacityBefore: 20, capacityAfter: 30, booked: 1, closedBefore: true, closedAfter: false },
    ]);
    // Nothing to change: refused, nothing audited.
    expect((await patch({})).status).toBe(400);
    expect(
      (await request(app).patch("/api/v1/ops/slots/999999999999").set("Authorization", as("ops")).send({ capacity: 1 })).status,
    ).toBe(404);
  });

  it("refuses an empty or out-of-range request, and non-ops users", async () => {
    expect((await generate(undefined)).status).toBe(400);
    expect((await generate(15)).status).toBe(400);
    expect((await generate(3, "customer")).status).toBe(403);
    expect((await request(app).get("/api/v1/ops/slots?date=nope").set("Authorization", as("ops"))).status).toBe(400);
    // A day that doesn't exist is refused, not rolled over to 3 March.
    const bad = await request(app).get("/api/v1/ops/slots?date=2026-02-31").set("Authorization", as("ops"));
    expect(bad.status).toBe(400);
    expect(bad.body.details).toEqual({ invalid: ["date"] });
  });

  it("after the windows change, regenerating closes the old slots, moves unbooked ends, keeps bookings", async () => {
    await q("delete from slots where zone_id in (select id from zones where code = any($1))", [[zone("a"), zone("b")]]);
    await generate(3); // defaults: 09–12, 12–15, 15–18, in zones a and b
    const tunisHour = "extract(hour from s.starts_at at time zone 'Africa/Tunis')::int";
    const slotsOf = () =>
      q<{ id: string; hour: number; end_hour: number; capacity: number; booked: number; closed: boolean }>(
        `select s.id::text id, ${tunisHour} as hour, extract(hour from s.ends_at at time zone 'Africa/Tunis')::int as end_hour, s.capacity, s.booked,
                (s.closed_at is not null) as closed
         from slots s join zones z on z.id = s.zone_id where z.code = $1 and s.starts_at > now() order by s.starts_at`,
        [zone("a")],
      );
    const before = (await slotsOf()).rows;
    const nine = before.filter((s) => s.hour === 9);
    const noon = before.filter((s) => s.hour === 12);
    expect(nine.length).toBeGreaterThanOrEqual(2);
    expect(noon.length).toBeGreaterThanOrEqual(2);
    await q("update slots set booked = 3 where id = $1", [nine[0].id]); // one 09:00 slot has bookings
    await q("update slots set booked = 1 where id = $1", [noon[0].id]); // and one 12:00 slot
    const day = (
      await q<{ d: string }>("select to_char(starts_at at time zone 'Africa/Tunis', 'YYYY-MM-DD') d from slots where id = $1", [
        nine[1].id,
      ])
    ).rows[0].d;

    // Ops move 09–12 to 08–11 and shorten 12–15 to 12–14.
    await q("insert into runtime_config (key, value) values ('pickup_windows', $1)", [
      JSON.stringify([
        { start: "08:00", end: "11:00" },
        { start: "12:00", end: "14:00" },
        { start: "15:00", end: "18:00" },
      ]),
    ]);
    flagsModule.flags.reset();
    const res = await generate(3);
    expect(res.status).toBe(200);
    const after = new Map((await slotsOf()).rows.map((s) => [s.id, s]));
    // Old 09:00 slots: unused ones are removed; the booked one is closed and keeps its 3 places.
    for (const s of nine.slice(1)) expect(after.has(s.id)).toBe(false);
    expect(after.get(nine[0].id)).toMatchObject({ capacity: 20, booked: 3, closed: true });
    // Unbooked 12:00 slots now end at 14:00; the booked one keeps 15:00 and is closed.
    for (const s of noon.slice(1)) expect(after.get(s.id)).toMatchObject({ end_hour: 14, capacity: 20, closed: false });
    expect(after.get(noon[0].id)).toMatchObject({ end_hour: 15, booked: 1, closed: true });
    // Zone a as above; zone b (nothing booked): every 09:00 removed, every 12:00 adjusted.
    expect(res.body).toMatchObject({
      closed: 2,
      removed: nine.length - 1 + nine.length,
      adjusted: noon.length - 1 + noon.length,
    });
    // A cancellation in the closed 09:00 slot doesn't make it bookable again (review #479).
    await q("update slots set booked = booked - 1 where id = $1", [nine[0].id]);
    const nineDay = (
      await q<{ d: string }>("select to_char(starts_at at time zone 'Africa/Tunis', 'YYYY-MM-DD') d from slots where id = $1", [
        nine[0].id,
      ])
    ).rows[0].d;
    const sameDay = await request(app).get(`/api/v1/slots?zone=${zone("a")}&date=${nineDay}`);
    expect(sameDay.body.items.find((i: { id: string }) => i.id === nine[0].id)).toMatchObject({ remaining: 0 });
    expect(res.body.created).toBeGreaterThan(0); // the 08:00 slots
    expect([...after.values()].filter((s) => s.hour === 8).length).toBeGreaterThanOrEqual(2);
    // Senders are no longer offered the removed 09:00 slot.
    const offered = await request(app).get(`/api/v1/slots?zone=${zone("a")}&date=${day}`);
    expect(offered.status).toBe(200);
    expect(offered.body.items.map((i: { id: string }) => i.id)).not.toContain(nine[1].id);

    // Going back to the old windows brings fresh, bookable 09:00 slots back.
    await q("delete from runtime_config where key = 'pickup_windows'");
    flagsModule.flags.reset();
    const back = await generate(3);
    expect(back.body.created).toBeGreaterThanOrEqual(nine.length - 1);
    const reopened = (await slotsOf()).rows.filter((s) => s.hour === 9 && s.id !== nine[0].id);
    expect(reopened.length).toBe(nine.length - 1);
    expect(reopened.every((s) => s.capacity === 20)).toBe(true);
    await q("insert into runtime_config (key, value) values ('pickup_windows', $1)", [
      JSON.stringify([
        { start: "08:00", end: "11:00" },
        { start: "12:00", end: "14:00" },
        { start: "15:00", end: "18:00" },
      ]),
    ]);
    flagsModule.flags.reset();
    await generate(3);

    // Safe to repeat.
    expect((await generate(3)).body).toMatchObject({ created: 0, closed: 0, removed: 0, adjusted: 0 });
  });
});
