import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TERMS_VERSION } from "../src/lib/terms";

// POST /api/v1/orders (#147) on the real app and a migrated throwaway Postgres. Only
// Firebase token verification is faked. Orders and their events are append-only
// history, so this run's rows stay (unique names per run). Never production.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `or${Date.now()}`;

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

describe.skipIf(!hasDb)("POST /api/v1/orders (#147)", () => {
  let dbModule: typeof import("@workspace/db");
  let flagsModule: typeof import("../src/lib/flags");
  let app: import("express").Express;
  const users = ["alice", "bob"] as const;
  type Who = (typeof users)[number];
  const userId: Record<string, string> = {};
  const as = (who: Who) => `Bearer tok-${run}-${who}`;
  const zone = (s: string) => `${run}-${s}`;
  const zoneId: Record<string, string> = {};
  const slot: Record<string, string> = {};
  const address: Record<string, string> = {};
  let previouslyActive: string[] = [];
  let tableId: string;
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
  const newQuote = async (who: Who = "alice", body: Record<string, unknown> = {}) => {
    const res = await request(app)
      .post("/api/v1/quotes")
      .set("Authorization", as(who))
      .send({ pickupZoneCode: zone("a"), deliveryZoneCode: zone("b"), size: "small", weightBracket: "w2", ...body });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const book = (who: Who, body: Record<string, unknown>, key: string | null = randomUUID()) => {
    const req = request(app).post("/api/v1/orders").set("Authorization", as(who));
    return (key ? req.set("Idempotency-Key", key) : req).send(body);
  };
  const order = async (overrides: Record<string, unknown> = {}) => ({
    quoteId: await newQuote(),
    pickupAddressId: address.aliceA,
    deliveryAddressId: address.aliceB,
    slotId: slot.open,
    termsVersion: TERMS_VERSION,
    ...overrides,
  });
  const booked = async (id: string) =>
    (await q<{ booked: number }>("select booked from slots where id = $1", [id])).rows[0].booked;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    flagsModule = await import("../src/lib/flags");
    app = (await import("../src/app")).default;
    for (const who of users) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${who}`]);
      userId[who] = rows[0].id;
      await q("insert into user_roles (user_id, role) values ($1, 'customer')", [rows[0].id]);
    }
    for (const s of ["a", "b", "c"]) {
      const { rows } = await q<{ id: string }>(
        "insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id",
        [zone(s)],
      );
      zoneId[s] = rows[0].id;
    }
    previouslyActive = (
      await q<{ id: string }>("update price_tables set status = 'archived' where status = 'active' returning id")
    ).rows.map((r) => r.id);
    tableId = (await q<{ id: string }>("insert into price_tables (name, status) values ($1, 'active') returning id", [run]))
      .rows[0].id;
    for (const [from, to] of [
      ["a", "b"],
      ["a", "c"],
    ]) {
      await q(
        "insert into prices (price_table_id, from_zone_id, to_zone_id, size, amount_millimes) values ($1, $2, $3, 'small', 7000)",
        [tableId, zoneId[from], zoneId[to]],
      );
    }
    await q(
      "insert into prices (price_table_id, from_zone_id, to_zone_id, size, weight_bracket, amount_millimes) values ($1, $2, $3, 'small', 'w10', 10000)",
      [tableId, zoneId.a, zoneId.b],
    );
    const future = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    for (const [name, z, starts, capacity] of [
      ["open", "a", future(24), 50],
      ["one", "a", future(26), 1],
      ["otherZone", "b", future(24), 5],
    ] as const) {
      const { rows } = await q<{ id: string }>(
        "insert into slots (zone_id, starts_at, ends_at, capacity) values ($1, $2, $2::timestamptz + interval '1 hour', $3) returning id",
        [zoneId[z], starts, capacity],
      );
      slot[name] = String(rows[0].id);
    }
    const addr = async (who: Who, z: string, landmark = "Près du marché") =>
      (
        await q<{ id: string }>(
          `insert into addresses (user_id, governorate, landmark, recipient_name, recipient_phone_e164, zone_id)
           values ($1, 'Tunis', $2, 'Amira', '+21620123456', $3) returning id`,
          [userId[who], landmark, zoneId[z]],
        )
      ).rows[0].id;
    address.aliceA = await addr("alice", "a");
    address.aliceB = await addr("alice", "b", "En face de la mosquée");
    address.aliceC = await addr("alice", "c");
    address.bobB = await addr("bob", "b");
  });

  beforeEach(async () => {
    await setFlags(true, [zone("a"), zone("b"), zone("c")]);
    await q("delete from rate_limits where key like 'quotes-user:%'");
  });

  afterAll(async () => {
    if (!dbModule) return;
    await q("update price_tables set status = 'archived' where id = $1", [tableId]);
    if (previouslyActive.length) await q("update price_tables set status = 'active' where id = any($1)", [previouslyActive]);
    await q("delete from runtime_config where key in ('booking', 'pilot_cities')");
    // Orders stay (append-only history); their zones must not stay active for other tests.
    await q("update zones set active = false where code like $1", [`${run}-%`]);
    flagsModule.flags.reset();
    await dbModule.pool.end();
  });

  it("books: snapshot, price from the quote, slot claimed, first event and SMS queued", async () => {
    const before = await booked(slot.open);
    const res = await book("alice", { ...(await order()), codMillimes: 45000, priceMillimes: 1 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: "booked",
      version: 0,
      pickupZoneCode: zone("a"),
      deliveryZoneCode: zone("b"),
      size: "small",
      weightBracket: "w2",
      priceMillimes: 7000, // from the quote: the client's `priceMillimes` is not even accepted
      codMillimes: 45000,
      slot: { id: slot.open },
      delivery: { landmark: "En face de la mosquée", recipientPhoneE164: "+21620123456" },
    });
    expect(res.body.publicCode).toMatch(/^DRP-[2-9A-HJKMNP-Z]{6}$/);
    expect(await booked(slot.open)).toBe(before + 1);
    const events = await q("select seq, from_status, to_status, actor_role from order_events where order_id = $1", [res.body.id]);
    expect(events.rows).toEqual([{ seq: 1, from_status: null, to_status: "booked", actor_role: "customer" }]);
    const sms = await q("select kind, dedupe_key, payload from outbox where dedupe_key like $1 order by dedupe_key", [
      `order:${res.body.id}:%`,
    ]);
    expect(sms.rows).toEqual(
      (["customer", "recipient"] as const).map((audience) => ({
        kind: "sms",
        dedupe_key: `order:${res.body.id}:booked:${audience}`,
        payload: { orderId: res.body.id, event: "booked", audience },
      })),
    );

    // Editing the address later never changes the order.
    await q("update addresses set landmark = 'Ailleurs' where id = $1", [address.aliceB]);
    const stored = await q<{ dropoff: { landmark: string } }>("select dropoff from orders where id = $1", [res.body.id]);
    expect(stored.rows[0].dropoff.landmark).toBe("En face de la mosquée");
    await q("update addresses set landmark = 'En face de la mosquée' where id = $1", [address.aliceB]);
  });

  it("keeps the quote's weight bracket and price on the order (#466)", async () => {
    const res = await book("alice", await order({ quoteId: await newQuote("alice", { weightBracket: "w10" }) }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ size: "small", weightBracket: "w10", priceMillimes: 10000 });
    const { rows } = await q("select weight_bracket, price_millimes from orders where id = $1", [res.body.id]);
    expect(rows[0]).toEqual({ weight_bracket: "w10", price_millimes: 10000 });
    // A weight sent with the booking is ignored: it comes from the quote, like the price.
    const sent = await book("alice", { ...(await order()), weightBracket: "w20" });
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ weightBracket: "w2", priceMillimes: 7000 });
  });

  it("returns the same order for a retry with the same Idempotency-Key, and books a quote only once", async () => {
    const body = await order();
    const key = randomUUID();
    const first = await book("alice", body, key);
    const retry = await book("alice", body, key);
    expect(first.status).toBe(201);
    expect(retry.status).toBe(201);
    expect(retry.body.id).toBe(first.body.id);
    const again = await book("alice", body); // new key, same quote
    expect(again.status).toBe(409);
    expect(again.body.details).toEqual({ reason: "quote_used" });
  });

  it("caps cash on delivery at the max_cod_millimes setting (500 TND by default, #169)", async () => {
    const before = await booked(slot.open);
    const res = await book("alice", { ...(await order()), codMillimes: 500_001 });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ details: { reason: "cod_too_high", maxCodMillimes: 500_000 } });
    expect(await booked(slot.open)).toBe(before); // nothing claimed
    expect((await book("alice", { ...(await order()), codMillimes: 500_000 })).status).toBe(201);
  });

  describe("terms of service acceptance (#150)", () => {
    it("stores the accepted terms version on the order", async () => {
      const res = await book("alice", await order());
      expect(res.status).toBe(201);
      const { rows } = await q<{ terms_version: string }>("select terms_version from orders where id = $1", [res.body.id]);
      expect(rows[0].terms_version).toBe(TERMS_VERSION);
    });

    it("refuses a booking without an accepted terms version, claiming nothing", async () => {
      const before = await booked(slot.open);
      const { termsVersion: _, ...withoutTerms } = await order();
      const res = await book("alice", withoutTerms);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "validation_failed", details: { invalid: ["termsVersion"] } });
      expect(await booked(slot.open)).toBe(before);
    });

    it("refuses an outdated terms version with 409 terms_outdated and the current version", async () => {
      const before = await booked(slot.open);
      const res = await book("alice", await order({ termsVersion: "2020-01-01" }));
      expect(res.status).toBe(409);
      expect(res.body.details).toEqual({ reason: "terms_outdated", termsVersion: TERMS_VERSION });
      expect(await booked(slot.open)).toBe(before); // nothing claimed
    });

    it("tells clients the current version in GET /v1/config", async () => {
      expect((await request(app).get("/api/v1/config")).body).toMatchObject({ termsVersion: TERMS_VERSION });
    });
  });

  it("requires an Idempotency-Key", async () => {
    expect((await book("alice", await order(), null)).status).toBe(400);
  });

  it("refuses a full slot with 409 and never overbooks, even concurrently", async () => {
    const results = await Promise.all([
      book("alice", await order({ slotId: slot.one })),
      book("alice", await order({ slotId: slot.one })),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.details).toEqual({ reason: "slot_full" });
    expect(await booked(slot.one)).toBe(1);
  });

  it("answers 503 with a code while booking is off", async () => {
    const body = await order();
    await setFlags(false, [zone("a"), zone("b")]);
    const res = await book("alice", body);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: "unavailable", details: { reason: "booking_disabled" } });
  });

  it("checks ownership (404), zones (409 quote_mismatch, out_of_area) and the slot (400)", async () => {
    expect((await book("bob", await order())).status).toBe(404); // alice's quote
    expect((await book("alice", await order({ deliveryAddressId: address.bobB }))).status).toBe(404);
    const mismatch = await book("alice", await order({ deliveryAddressId: address.aliceC }));
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.details).toEqual({ reason: "quote_mismatch" });
    const body = await order();
    await setFlags(true, [zone("a")]);
    expect((await book("alice", body)).body).toMatchObject({ code: "out_of_area", details: { side: "delivery" } });
    await setFlags(true, [zone("a"), zone("b"), zone("c")]);
    const wrongSlot = await book("alice", await order({ slotId: slot.otherZone }));
    expect(wrongSlot.status).toBe(400);
    expect(wrongSlot.body.details).toEqual({ invalid: ["slotId"] });
    // Only generated slots can be booked (#469): an id no slot has is refused the same way.
    const notGenerated = await book("alice", await order({ slotId: "999999999" }));
    expect(notGenerated.status).toBe(400);
    expect(notGenerated.body.details).toEqual({ invalid: ["slotId"] });
  });

  it("refuses an expired quote", async () => {
    const body = await order();
    await q("update quotes set created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where id = $1", [
      body.quoteId,
    ]);
    const res = await book("alice", body);
    expect(res.status).toBe(409);
    expect(res.body.details).toEqual({ reason: "quote_expired" });
  });

  describe("GET /v1/orders, /orders/{id}, /orders/{id}/events (#148)", () => {
    const get = (who: Who, path: string) => request(app).get(`/api/v1${path}`).set("Authorization", as(who));

    it("lists only the caller's orders, newest first, with stable cursor pages", async () => {
      const mine: string[] = [];
      for (let i = 0; i < 5; i++) mine.unshift((await book("alice", await order())).body.id);
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const res = await get("alice", `/orders?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
        expect(res.status).toBe(200);
        expect(res.body.items.length).toBeLessThanOrEqual(2);
        seen.push(...res.body.items.map((o: { id: string }) => o.id));
        cursor = res.body.nextCursor;
      } while (cursor);
      expect(new Set(seen).size).toBe(seen.length); // no duplicates across pages
      expect(seen.slice(0, 5)).toEqual(mine); // newest first
      expect((await get("bob", "/orders")).body).toEqual({ items: [], nextCursor: null });
      expect((await get("alice", "/orders?cursor=garbage")).status).toBe(400);
    });

    it("returns one order and its timeline to the owner, 404 to anyone else (no IDOR)", async () => {
      const created = (await book("alice", await order())).body;
      const one = await get("alice", `/orders/${created.id}`);
      expect(one.status).toBe(200);
      expect(one.body).toEqual(created);

      const { applyTransition } = await import("../src/lib/orders/apply-transition");
      await applyTransition({
        orderId: created.id,
        expectedVersion: 0,
        to: "cancelled",
        reason: "customer_request",
        actor: { role: "customer", userId: userId.alice },
      });
      const events = await get("alice", `/orders/${created.id}/events`);
      expect(events.status).toBe(200);
      expect(
        events.body.items.map((e: { seq: number; toStatus: string; reason: string | null }) => [e.seq, e.toStatus, e.reason]),
      ).toEqual([
        [1, "booked", null],
        [2, "cancelled", "customer_request"],
      ]);
      expect(events.body.items[0]).not.toHaveProperty("actorId");
      expect((await get("alice", `/orders/${created.id}`)).body).toMatchObject({ status: "cancelled", version: 1 });

      for (const path of [`/orders/${created.id}`, `/orders/${created.id}/events`]) {
        const foreign = await get("bob", path);
        const missing = await get("bob", path.replace(created.id, randomUUID()));
        expect(foreign.status).toBe(404);
        expect({ code: foreign.body.code, error: foreign.body.error }).toEqual({
          code: missing.body.code,
          error: missing.body.error,
        });
      }
      expect((await get("alice", "/orders/not-a-uuid")).status).toBe(404);
    });

    it("lists only the active orders, or those after a failed attempt, across pages (#684)", async () => {
      const put = async (status: string) => {
        const { id } = (await book("alice", await order())).body as { id: string };
        await q("update orders set status = $2 where id = $1", [id, status]);
        return id;
      };
      // The oldest one is still moving; newer ones are finished.
      const moving = await put("in_transit");
      const missed = await put("failed_attempt");
      const finished = [await put("delivered"), await put("returned"), await put("cancelled")];
      const all = async (view: string) => {
        const items: { id: string; status: string }[] = [];
        let cursor: string | null = null;
        do {
          const page = await get("alice", `/orders?limit=1&view=${view}${cursor ? `&cursor=${cursor}` : ""}`);
          expect(page.status).toBe(200);
          items.push(...page.body.items);
          cursor = page.body.nextCursor;
        } while (cursor);
        expect(new Set(items.map((o) => o.id)).size).toBe(items.length); // no order twice
        return items;
      };
      const active = await all("active");
      expect(active.slice(0, 2).map((o) => o.id)).toEqual([missed, moving]); // newest first
      expect(active.filter((o) => ["delivered", "returned", "cancelled"].includes(o.status))).toEqual([]);
      const attention = await all("attention");
      expect(attention[0]!.id).toBe(missed);
      expect(new Set(attention.map((o) => o.status))).toEqual(new Set(["failed_attempt"]));
      const everything = (await get("alice", "/orders?limit=5")).body.items.map((o: { id: string }) => o.id);
      expect(everything).toEqual([...finished.reverse(), missed, moving]); // no view: as before
      const bobs = (await get("bob", "/orders?view=active")).body.items.map((o: { id: string }) => o.id);
      expect(bobs).not.toContain(moving);
      const unknown = await get("alice", "/orders?view=late");
      expect(unknown.status).toBe(400);
      expect(unknown.body.details).toEqual({ invalid: ["view"] });
    });

    it("sums the caller's own figures for the dashboard, delivered by the time of the event (#645)", async () => {
      const summary = async (who: Who) => {
        const res = await get(who, "/orders/summary");
        expect(res.status).toBe(200);
        return res.body as Record<string, number>;
      };
      const before = await summary("alice");
      const bobBefore = await summary("bob");
      // Earlier tests leave rows (append-only history): compare differences.
      const put = async (status: string, codMillimes: number, deliveredDaysAgo?: number) => {
        const { id } = (await book("alice", await order())).body;
        await q("update orders set status = $2, cod_millimes = $3 where id = $1", [id, status, codMillimes]);
        if (deliveredDaysAgo !== undefined)
          await q(
            `insert into order_events (order_id, seq, from_status, to_status, actor_role, at)
             values ($1, 2, 'in_transit', 'delivered', 'courier', now() - make_interval(days => $2))`,
            [id, deliveredDaysAgo],
          );
      };
      await put("booked", 10_000);
      await put("in_transit", 20_000);
      await put("failed_attempt", 5_000);
      await put("delivered", 40_000, 3);
      await put("delivered", 70_000, 45); // too old
      await put("cancelled", 90_000);
      const after = await summary("alice");
      expect({
        inProgress: after.inProgress - before.inProgress,
        needsAttention: after.needsAttention - before.needsAttention,
        deliveredLast30Days: after.deliveredLast30Days - before.deliveredLast30Days,
        codInProgressMillimes: after.codInProgressMillimes - before.codInProgressMillimes,
        codDeliveredLast30DaysMillimes: after.codDeliveredLast30DaysMillimes - before.codDeliveredLast30DaysMillimes,
      }).toEqual({
        inProgress: 2,
        needsAttention: 1,
        deliveredLast30Days: 1,
        codInProgressMillimes: 35_000,
        codDeliveredLast30DaysMillimes: 40_000,
      });
      expect(await summary("bob")).toEqual(bobBefore); // another user's orders never count
      expect((await request(app).get("/api/v1/orders/summary")).status).toBe(401);
      // More cash than int4 holds (about 2.1 billion millimes, 215 orders at the cap): a big shop must not get a 500.
      const { id } = (await book("alice", await order())).body;
      const copies = await q<{ id: string }>(
        `insert into orders select c.* from orders o, generate_series(1, 220) n,
           jsonb_populate_record(null::orders, to_jsonb(o) || jsonb_build_object(
             'id', gen_random_uuid(), 'quote_id', null, 'public_code', 'DRP-SUM' || lpad(n::text, 4, '0'),
             'cod_millimes', 10000000)) c
         where o.id = $1 returning id`,
        [id],
      );
      try {
        expect((await summary("alice")).codInProgressMillimes).toBeGreaterThanOrEqual(2_200_000_000);
      } finally {
        await q("delete from orders where id = any($1)", [copies.rows.map((r) => r.id)]);
      }
    });
  });

  describe("typed recipient (ADR 0025, #462)", () => {
    const dropoff = {
      governorate: "Ariana",
      delegation: " Raoued ",
      landmark: "Derrière la pharmacie",
      street: "",
      recipientName: " Sami Trabelsi ",
      recipientPhone: "98 765 432",
    };
    const addressCount = async (who: Who) =>
      (await q<{ n: number }>("select count(*)::int n from addresses where user_id = $1", [userId[who]])).rows[0].n;

    it("books with a typed recipient, copies it into the order and saves no address", async () => {
      const before = await addressCount("alice");
      const res = await book("alice", await order({ deliveryAddressId: undefined, dropoff }));
      expect(res.status).toBe(201);
      expect(res.body.deliveryZoneCode).toBe(zone("b"));
      const { rows } = await q<{ dropoff: Record<string, unknown> }>("select dropoff from orders where id = $1", [res.body.id]);
      expect(rows[0].dropoff).toEqual({
        governorate: "Ariana",
        delegation: "Raoued",
        area: null,
        landmark: "Derrière la pharmacie",
        street: null,
        lat: null,
        lng: null,
        recipientName: "Sami Trabelsi",
        recipientPhoneE164: "+21698765432",
      });
      expect(await addressCount("alice")).toBe(before);
    });

    it("needs exactly one of dropoff and deliveryAddressId, and a valid recipient", async () => {
      for (const body of [
        await order({ deliveryAddressId: undefined }),
        await order({ dropoff }),
        await order({ deliveryAddressId: undefined, dropoff: { ...dropoff, recipientPhone: "+33612345678" } }),
        await order({ deliveryAddressId: undefined, dropoff: { ...dropoff, landmark: "   " } }),
      ]) {
        const res = await book("alice", body);
        expect(res.status, JSON.stringify(res.body)).toBe(400);
        expect(res.body.code).toBe("validation_failed");
      }
    });

    it("refuses a recipient outside the governorates the quoted zone covers (#490)", async () => {
      try {
        await q("update zones set governorates = '{Tunis,Manouba}' where id = $1", [zoneId.b]);
        const outside = await book("alice", await order({ deliveryAddressId: undefined, dropoff }));
        expect(outside.status).toBe(400);
        expect(outside.body.details).toEqual({ invalid: ["dropoff.governorate"] });
        const inside = await book(
          "alice",
          await order({ deliveryAddressId: undefined, dropoff: { ...dropoff, governorate: "Manouba" } }),
        );
        expect(inside.status, JSON.stringify(inside.body)).toBe(201);
      } finally {
        await q("update zones set governorates = '{}' where id = $1", [zoneId.b]);
      }
    });

    it("uses the account holder's phone for a pickup address without a contact", async () => {
      await q("update users set phone_e164 = $2 where id = $1", [userId.alice, `+2162${String(Date.now()).slice(-7)}`]);
      const own = (
        await q<{ id: string }>(
          "insert into addresses (user_id, label, governorate, landmark, zone_id) values ($1, 'Maison', 'Tunis', 'Près du parc', $2) returning id",
          [userId.alice, zoneId.a],
        )
      ).rows[0].id;
      const res = await book("alice", await order({ pickupAddressId: own, deliveryAddressId: undefined, dropoff }));
      expect(res.status).toBe(201);
      const { rows } = await q<{ pickup: Record<string, unknown>; phone: string }>(
        "select o.pickup, u.phone_e164 phone from orders o join users u on u.id = o.customer_id where o.id = $1",
        [res.body.id],
      );
      // No name given yet: the label (#496 fallback).
      expect(rows[0].pickup).toMatchObject({ recipientName: "Maison", recipientPhoneE164: rows[0].phone });
      // With the account holder's name (#496), the courier gets it instead of the label.
      await q("update users set name = 'Amel Ben Salah' where id = $1", [userId.alice]);
      const named = await book("alice", await order({ pickupAddressId: own, deliveryAddressId: undefined, dropoff }));
      expect(named.status).toBe(201);
      const pickup = (await q<{ pickup: Record<string, unknown> }>("select pickup from orders where id = $1", [named.body.id]))
        .rows[0].pickup;
      expect(pickup).toMatchObject({ recipientName: "Amel Ben Salah", recipientPhoneE164: rows[0].phone });
      await q("update users set name = null where id = $1", [userId.alice]);
      // A contact-less address can't be the recipient (deprecated deliveryAddressId).
      const legacy = await book("alice", await order({ deliveryAddressId: own }));
      expect(legacy.status).toBe(400);
      expect(legacy.body.details.invalid).toEqual(["deliveryAddressId"]);
      await q("update users set phone_e164 = null where id = $1", [userId.alice]);
    });
  });

  it("stores who pays; the recipient's amount is one total (ADR 0025, #464)", async () => {
    const recipient = await book("alice", { ...(await order()), codMillimes: 20_000, payer: "recipient" });
    expect(recipient.status).toBe(201);
    expect(recipient.body).toMatchObject({ payer: "recipient", amountDueMillimes: 27_000, pickupFeeMillimes: 0 });
    const sender = await book("alice", await order());
    expect(sender.body).toMatchObject({ payer: "sender", amountDueMillimes: 0, pickupFeeMillimes: 7000 });
    expect((await book("alice", { ...(await order()), payer: "nobody" })).status).toBe(400);
    const { rows } = await q<{ payer: string }>("select payer from orders where id = $1", [recipient.body.id]);
    expect(rows[0].payer).toBe("recipient");
  });
});
