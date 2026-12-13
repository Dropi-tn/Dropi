import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// POST /api/v1/quotes (#146) on the real app and a migrated throwaway Postgres. Only
// Firebase token verification is faked; users, zones, prices, slots, addresses and
// runtime flags are real rows. Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `qt${Date.now()}`;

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

describe.skipIf(!hasDb)("POST /api/v1/quotes (#146)", () => {
  let dbModule: typeof import("@workspace/db");
  let flagsModule: typeof import("../src/lib/flags");
  let quotes: typeof import("../src/lib/quotes");
  let app: import("express").Express;
  const users = ["alice", "bob"] as const;
  const userId: Record<string, string> = {};
  const as = (who: (typeof users)[number]) => `Bearer tok-${run}-${who}`;
  const zone = (s: string) => `${run}-${s}`;
  const zoneId: Record<string, string> = {};
  let previouslyActive: string[] = [];
  let tableId: string;
  const slot: Record<string, string> = {};
  const address: Record<string, string> = {};
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const setFlags = async (booking: boolean, pilot: string[]) => {
    await q("delete from runtime_config where key in ('booking', 'pilot_cities')");
    await q("insert into runtime_config (key, value) values ('booking', $1), ('pilot_cities', $2)", [
      JSON.stringify(booking),
      JSON.stringify(pilot),
    ]);
    flagsModule.flags.reset();
  };
  const quote = (who: (typeof users)[number], body: Record<string, unknown>) =>
    // A weight bracket unless the test sets one (or `undefined`, which JSON drops).
    request(app)
      .post("/api/v1/quotes")
      .set("Authorization", as(who))
      .send({ weightBracket: "w2", ...body });
  const zones = { pickupZoneCode: zone("a"), deliveryZoneCode: zone("b"), size: "small" };

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    flagsModule = await import("../src/lib/flags");
    quotes = await import("../src/lib/quotes");
    app = (await import("../src/app")).default;
    for (const who of users) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${who}`]);
      userId[who] = rows[0].id;
      await q("insert into user_roles (user_id, role) values ($1, 'customer')", [rows[0].id]);
    }
    for (const [s, active] of [
      ["a", true],
      ["b", true],
      ["c", true],
      ["off", false],
    ] as const) {
      const { rows } = await q<{ id: string }>(
        "insert into zones (code, name_fr, name_ar, name_en, active) values ($1, 'Z', 'م', 'Z', $2) returning id",
        [zone(s), active],
      );
      zoneId[s] = rows[0].id;
    }
    // Our own active price table; any other active one is archived for the run and restored after.
    previouslyActive = (
      await q<{ id: string }>("update price_tables set status = 'archived' where status = 'active' returning id")
    ).rows.map((r) => r.id);
    tableId = (await q<{ id: string }>("insert into price_tables (name, status) values ($1, 'active') returning id", [run]))
      .rows[0].id;
    // a->b and b->a priced; a->c (c not in the pilot) and b->b not priced.
    for (const [from, to, size, amount] of [
      ["a", "b", "small", 7000],
      ["a", "b", "large", 12500],
      ["b", "a", "small", 7500],
      ["a", "c", "small", 9000],
    ] as const) {
      await q(
        "insert into prices (price_table_id, from_zone_id, to_zone_id, size, amount_millimes) values ($1, $2, $3, $4, $5)",
        [tableId, zoneId[from], zoneId[to], size, amount],
      );
    }
    // #466: a->b small also has heavier brackets (w10 is left unpriced on purpose).
    for (const [weight, amount] of [
      ["w5", 8000],
      ["w20", 13_000],
    ] as const) {
      await q(
        "insert into prices (price_table_id, from_zone_id, to_zone_id, size, weight_bracket, amount_millimes) values ($1, $2, $3, 'small', $4, $5)",
        [tableId, zoneId.a, zoneId.b, weight, amount],
      );
    }
    const future = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    for (const [name, z, starts, capacity, booked] of [
      ["open", "a", future(24), 5, 0],
      ["full", "a", future(25), 2, 2],
      ["past", "a", future(-2), 5, 0],
      ["otherZone", "b", future(24), 5, 0],
    ] as const) {
      const { rows } = await q<{ id: string }>(
        "insert into slots (zone_id, starts_at, ends_at, capacity, booked) values ($1, $2, $2::timestamptz + interval '1 hour', $3, $4) returning id",
        [zoneId[z], starts, capacity, booked],
      );
      slot[name] = String(rows[0].id);
    }
    const addr = async (who: string, z: string | null) =>
      (
        await q<{ id: string }>(
          `insert into addresses (user_id, governorate, landmark, recipient_name, recipient_phone_e164, zone_id)
           values ($1, 'Tunis', 'Près du marché', 'Amira', '+21620123456', $2) returning id`,
          [userId[who], z && zoneId[z]],
        )
      ).rows[0].id;
    address.aliceA = await addr("alice", "a");
    address.aliceB = await addr("alice", "b");
    address.aliceNoZone = await addr("alice", null);
    address.aliceDeleted = await addr("alice", "a");
    await q("update addresses set deleted_at = now() where id = $1", [address.aliceDeleted]);
    address.bobA = await addr("bob", "a");
  });

  beforeEach(async () => {
    await setFlags(true, [zone("a"), zone("b"), zone("off")]);
    await q("delete from rate_limits where key like 'quotes-user:%'");
  });

  afterAll(async () => {
    if (!dbModule) return;
    const mine = "(select id from users where firebase_uid like $1)";
    await q(`delete from quotes where user_id in ${mine}`, [`${run}-%`]);
    await q(`delete from addresses where user_id in ${mine}`, [`${run}-%`]);
    await q(`delete from user_roles where user_id in ${mine}`, [`${run}-%`]);
    await q("delete from users where firebase_uid like $1", [`${run}-%`]);
    await q("delete from slots where zone_id in (select id from zones where code like $1)", [`${run}-%`]);
    await q("delete from prices where price_table_id = $1", [tableId]);
    await q("delete from price_tables where id = $1", [tableId]);
    if (previouslyActive.length) await q("update price_tables set status = 'active' where id = any($1)", [previouslyActive]);
    await q("delete from zones where code like $1", [`${run}-%`]);
    await q("delete from runtime_config where key in ('booking', 'pilot_cities')");
    flagsModule.flags.reset();
    await dbModule.pool.end();
  });

  it("prices a zone-to-zone delivery from the active table and stores the quote with an expiry", async () => {
    const before = Date.now();
    const res = await quote("alice", { ...zones, size: "large" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      pickupZoneCode: zone("a"),
      deliveryZoneCode: zone("b"),
      pickupAddressId: null,
      deliveryAddressId: null,
      size: "large",
      weightBracket: "w2",
      slotId: null,
      lines: [{ kind: "delivery_fee", amountMillimes: 12500 }],
      totalMillimes: 12500,
    });
    const ttl = Date.parse(res.body.expiresAt) - Date.parse(res.body.createdAt);
    expect(ttl).toBe(quotes.QUOTE_TTL_MS);
    expect(Date.parse(res.body.createdAt)).toBeGreaterThanOrEqual(before - 1000);
    const { rows } = await q("select user_id, price_table_id, total_millimes from quotes where id = $1", [res.body.id]);
    expect(rows[0]).toEqual({ user_id: userId.alice, price_table_id: tableId, total_millimes: 12500 });
  });

  it("prices by size × weight × route and stores the bracket (#466)", async () => {
    for (const [weightBracket, total] of [
      ["w2", 7000],
      ["w5", 8000],
      ["w20", 13_000],
    ] as const) {
      const res = await quote("alice", { ...zones, weightBracket });
      expect(res.status, weightBracket).toBe(201);
      expect(res.body).toMatchObject({ size: "small", weightBracket, totalMillimes: total });
      const { rows } = await q("select weight_bracket, total_millimes from quotes where id = $1", [res.body.id]);
      expect(rows[0]).toEqual({ weight_bracket: weightBracket, total_millimes: total });
    }
    // A bracket the table does not price: the route is not served for that weight.
    const unpriced = await quote("alice", { ...zones, weightBracket: "w10" });
    expect(unpriced.status).toBe(400);
    expect(unpriced.body).toMatchObject({ code: "out_of_area", details: { side: "route" } });
  });

  it("reads a missing weight bracket as w2, for clients built before brackets (#466, ADR 0025)", async () => {
    const res = await quote("alice", { ...zones, weightBracket: undefined });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ size: "small", weightBracket: "w2" });
  });

  it("refuses an unknown weight bracket, or over 20 kg (#466)", async () => {
    for (const weightBracket of ["w30", "", "W2", 5, null]) {
      const res = await quote("alice", { ...zones, weightBracket });
      expect(res.status, String(weightBracket)).toBe(400);
      expect(res.body).toMatchObject({ code: "validation_failed", details: { invalid: ["weightBracket"] } });
    }
  });

  it("ignores any price sent by the client", async () => {
    const res = await quote("alice", { ...zones, totalMillimes: 1, lines: [] });
    expect(res.status).toBe(201);
    expect(res.body.totalMillimes).toBe(7000);
  });

  it("uses the zones of the caller's own addresses", async () => {
    const res = await quote("alice", { pickupAddressId: address.aliceB, deliveryAddressId: address.aliceA, size: "small" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      pickupZoneCode: zone("b"),
      deliveryZoneCode: zone("a"),
      pickupAddressId: address.aliceB,
      deliveryAddressId: address.aliceA,
      totalMillimes: 7500,
    });
  });

  it("answers 404 for another user's, a deleted or an unknown address", async () => {
    for (const id of [address.bobA, address.aliceDeleted, "00000000-0000-4000-8000-000000000000"]) {
      const res = await quote("alice", { pickupAddressId: id, deliveryZoneCode: zone("b"), size: "small" });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("not_found");
    }
  });

  it("answers out_of_area for an unserved zone, an address without a zone or a route without a price", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ ...zones, deliveryZoneCode: zone("c") }, "delivery"], // active, priced, not in pilot_cities
      [{ ...zones, pickupZoneCode: zone("off") }, "pickup"], // in pilot_cities but inactive
      [{ ...zones, pickupZoneCode: `${run}-nowhere` }, "pickup"],
      [{ pickupAddressId: address.aliceNoZone, deliveryZoneCode: zone("b"), size: "small" }, "pickup"],
      [{ ...zones, deliveryZoneCode: zone("a") }, "route"], // a->a has no price
      [{ ...zones, size: "medium" }, "route"],
    ];
    for (const [body, side] of cases) {
      const res = await quote("alice", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body).toMatchObject({ code: "out_of_area", details: { side } });
    }
  });

  it("requires exactly one of address or zone code per side", async () => {
    const both = await quote("alice", { ...zones, pickupAddressId: address.aliceA });
    expect(both.status).toBe(400);
    expect(both.body).toMatchObject({ code: "validation_failed", details: { invalid: ["pickupAddressId"] } });
    const none = await quote("alice", { pickupZoneCode: zone("a"), size: "small" });
    expect(none.body.details.invalid).toEqual(["deliveryAddressId"]);
    const badSize = await quote("alice", { ...zones, size: "huge" });
    expect(badSize.body.details.invalid).toEqual(["size"]);
  });

  it("checks the slot: pickup zone, in the future, not full", async () => {
    const ok = await quote("alice", { ...zones, slotId: slot.open });
    expect(ok.status).toBe(201);
    expect(ok.body.slotId).toBe(slot.open);
    for (const id of [slot.past, slot.otherZone, "999999999999", "1234567890123456"]) {
      const res = await quote("alice", { ...zones, slotId: id });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "validation_failed", details: { invalid: ["slotId"] } });
    }
    const full = await quote("alice", { ...zones, slotId: slot.full });
    expect(full.status).toBe(409);
    expect(full.body).toMatchObject({ code: "conflict", details: { reason: "slot_full" } });
  });

  it("is closed while the booking flag is off", async () => {
    await setFlags(false, [zone("a"), zone("b")]);
    const res = await quote("alice", zones);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: "forbidden", details: { reason: "booking_disabled" } });
  });

  it("answers out_of_area for every zone when no pilot city is open", async () => {
    await setFlags(true, []);
    const res = await quote("alice", zones);
    expect(res.body).toMatchObject({ code: "out_of_area", details: { side: "pickup" } });
  });

  it("answers 503 unavailable without an active price table", async () => {
    await q("update price_tables set status = 'archived' where id = $1", [tableId]);
    try {
      const res = await quote("alice", zones);
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("unavailable");
    } finally {
      await q("update price_tables set status = 'active' where id = $1", [tableId]);
    }
  });

  it("requires sign-in", async () => {
    const res = await request(app).post("/api/v1/quotes").send(zones);
    expect(res.status).toBe(401);
  });

  it("limits quotes per user", async () => {
    let last = await quote("bob", zones);
    for (let i = 0; i < 60 && last.status !== 429; i++) last = await quote("bob", zones);
    expect(last.status).toBe(429);
    expect(last.body.code).toBe("rate_limited");
  });

  describe("getValidQuote (for booking, #147)", () => {
    it("returns the user's quote until it expires, then rejects it", async () => {
      const created = await quote("alice", zones);
      const id = created.body.id as string;
      const createdAt = new Date(created.body.createdAt);
      expect((await quotes.getValidQuote(userId.alice, id, createdAt))?.totalMillimes).toBe(7000);
      expect(await quotes.getValidQuote(userId.bob, id, createdAt)).toBeNull();
      const expiry = new Date(createdAt.getTime() + quotes.QUOTE_TTL_MS);
      await expect(quotes.getValidQuote(userId.alice, id, expiry)).rejects.toMatchObject({
        status: 409,
        code: "conflict",
        details: { reason: "quote_expired" },
      });
    });
  });
});
