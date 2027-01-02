import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POLL_OVERLAP_MS } from "../src/lib/orders/ops-list";

// Ops orders list (#156) on the real app and a migrated throwaway Postgres. Only
// Firebase token verification is faked. Never point at production. The test's
// orders get their own zones and an `updated_at` far in the future, so other
// suites' rows never mix in; orders are append-only and stay, zones are deactivated.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `oo${Date.now()}`;

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    // "Bearer tok-<firebase uid>"
    verifyIdToken: vi.fn(async (token: string) => {
      if (!token.startsWith("tok-")) throw Object.assign(new Error("bad"), { code: "auth/argument-error" });
      return { uid: token.slice(4), auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: "phone" } };
    }),
  };
});

const snapshot = (name: string, phone: string) => ({
  governorate: "Ariana",
  delegation: "Ariana Ville",
  area: "Ennasr 2",
  landmark: "En face de la pharmacie",
  street: "Rue 12",
  lat: 36.86,
  lng: 10.19,
  recipientName: name,
  recipientPhoneE164: phone,
});

type Who = "ops" | "admin" | "support" | "customer" | "courier";

describe.skipIf(!hasDb)("ops orders list (#156)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  const userId: Partial<Record<Who, string>> = {};
  const zone = { a: `${run}-a`, b: `${run}-b` };
  const zoneId: Record<string, string> = {};
  const order: Record<"o1" | "o2" | "o3", string> = { o1: "", o2: "", o3: "" };
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const list = (who: Who | null, query: Record<string, string | number> = {}) => {
    const r = request(app).get("/api/v1/ops/orders").query(query);
    return who ? r.set("Authorization", `Bearer tok-${run}-${who}`) : r;
  };
  const ids = (body: { items: { id: string }[] }) => body.items.map((i) => i.id);

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    for (const role of ["ops", "admin", "support", "customer", "courier"] as const) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${role}`]);
      userId[role] = rows[0].id;
      if (role !== "customer") await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, role]);
    }
    for (const code of [zone.a, zone.b]) {
      zoneId[code] = (
        await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
          code,
        ])
      ).rows[0].id;
    }
    const table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
    const slot = async (zoneCode: string, startsAt: string) =>
      (
        await q<{ id: string }>(
          "insert into slots (zone_id, starts_at, ends_at, capacity) values ($1, $2, $2::timestamptz + interval '2 hours', 5) returning id",
          [zoneId[zoneCode], startsAt],
        )
      ).rows[0].id;
    // 08:00 on 20 December in Tunis; 00:30 on 21 December in Tunis (still the 20th in UTC).
    const morning = await slot(zone.a, "2026-12-20T07:00:00Z");
    const pastMidnight = await slot(zone.b, "2026-12-20T23:30:00Z");
    const make = async (
      n: number,
      from: string,
      to: string,
      status: string,
      slotId: string | null,
      recipient: [string, string],
    ) =>
      (
        await q<{ id: string }>(
          `insert into orders (public_code, status, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, slot_id, size, price_table_id, price_millimes, updated_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, 'small', $9, 7000, $10) returning id`,
          [
            `OO-${Date.now().toString(36).toUpperCase()}${n}`,
            status,
            userId.customer,
            zoneId[from],
            zoneId[to],
            JSON.stringify(snapshot("Sami Sender", "+21620111222")),
            JSON.stringify(snapshot(...recipient)),
            slotId,
            table,
            `2090-01-01T00:00:0${n}Z`,
          ],
        )
      ).rows[0].id;
    order.o1 = await make(1, zone.a, zone.a, "booked", morning, ["Leila Ben Ali", "+21698765432"]);
    order.o2 = await make(2, zone.a, zone.b, "assigned", null, ["Karim Trabelsi", "+21655443321"]);
    order.o3 = await make(3, zone.b, zone.b, "delivered", pastMidnight, ["Nour Hadj", "+33612345678"]);
  });

  afterAll(async () => {
    for (const id of Object.values(zoneId)) await q("update zones set active = false where id = $1", [id]);
    await dbModule?.pool.end();
  });

  it("lists orders most recently changed first, with masked contacts only", async () => {
    const res = await list("ops", { zone: zone.a });
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(ids(res.body)).toEqual([order.o2, order.o1]); // o2 is in zone A by its pickup
    const o1 = res.body.items[1];
    expect(o1).toMatchObject({
      status: "booked",
      courierId: null,
      pickupZoneCode: zone.a,
      deliveryZoneCode: zone.a,
      size: "small",
      priceMillimes: 7000,
      slot: { startsAt: "2026-12-20T07:00:00.000Z" },
      updatedAt: "2090-01-01T00:00:01.000Z",
    });
    expect(o1.delivery).toEqual({
      governorate: "Ariana",
      delegation: "Ariana Ville",
      area: "Ennasr 2",
      recipientName: "L. B. A.",
      recipientPhone: "+216 •• ••• 432",
    });
    const text = JSON.stringify(res.body);
    for (const secret of ["Leila", "98765432", "20111222", "Rue 12", "pharmacie", "36.86"]) expect(text).not.toContain(secret);
    expect((await list("admin", { zone: zone.b })).body.items.map((i: { status: string }) => i.status)).toEqual([
      "delivered",
      "assigned",
    ]);
  });

  it("filters by status, zone, Tunis slot day and updatedSince, combined with AND", async () => {
    expect(ids((await list("ops", { zone: zone.b, status: "delivered" })).body)).toEqual([order.o3]);
    expect(ids((await list("ops", { zone: zone.b, status: "booked" })).body)).toEqual([]);
    expect(ids((await list("ops", { zone: zone.a, date: "2026-12-20" })).body)).toEqual([order.o1]);
    // 23:30 UTC on the 20th is 00:30 on the 21st in Tunis.
    expect(ids((await list("ops", { zone: zone.b, date: "2026-12-20" })).body)).toEqual([]);
    expect(ids((await list("ops", { zone: zone.b, date: "2026-12-21" })).body)).toEqual([order.o3]);
    expect(ids((await list("ops", { zone: zone.a, updatedSince: "2090-01-01T00:00:02Z" })).body)).toEqual([order.o2]);
    expect(ids((await list("ops", { zone: zone.a, updatedSince: "2090-01-01T01:00:00+01:00" })).body)).toEqual([
      order.o2,
      order.o1,
    ]);
  });

  it("finds one order by its code, in any letter case, contacts still masked (#636)", async () => {
    const { rows } = await q<{ public_code: string }>("select public_code from orders where id = $1", [order.o3]);
    const code = rows[0].public_code;
    for (const typed of [code, code.toLowerCase()]) {
      const res = await list("ops", { code: typed });
      expect(res.status).toBe(200);
      expect(ids(res.body)).toEqual([order.o3]);
      expect(JSON.stringify(res.body)).not.toContain("Nour");
    }
    expect(ids((await list("ops", { code, status: "booked" })).body)).toEqual([]); // AND, like the others
    expect(ids((await list("ops", { code: "DRP-NOSUCH" })).body)).toEqual([]);
    expect((await list("ops", { code: "a%' or 1=1" })).status).toBe(400);
    expect((await list("support", { code })).status).toBe(403);
  });

  it("shows who pays and the one amount due at delivery, and filters by payer (ADR 0025, #465)", async () => {
    await q("update orders set payer = 'recipient', cod_millimes = 85000 where id = $1", [order.o2]);
    const all = await list("ops", { zone: zone.a });
    expect(all.body.items.map((o: { payer: string; amountDueMillimes: number }) => [o.payer, o.amountDueMillimes])).toEqual([
      ["recipient", 92_000], // goods 85 + delivery 7, one total
      ["sender", 0],
    ]);
    expect(ids((await list("ops", { zone: zone.a, payer: "recipient" })).body)).toEqual([order.o2]);
    expect(ids((await list("ops", { zone: zone.a, payer: "sender" })).body)).toEqual([order.o1]);
    expect(ids((await list("ops", { zone: zone.a, payer: "recipient", status: "booked" })).body)).toEqual([]);
  });

  it("pages with a cursor and returns asOf with the polling overlap", async () => {
    const before = Date.now();
    const first = await list("ops", { zone: zone.a, limit: 1 });
    expect(ids(first.body)).toEqual([order.o2]);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const asOf = Date.parse(first.body.asOf);
    expect(asOf).toBeGreaterThanOrEqual(before - POLL_OVERLAP_MS - 1000);
    expect(asOf).toBeLessThanOrEqual(Date.now() - POLL_OVERLAP_MS);
    const second = await list("ops", { zone: zone.a, limit: 1, cursor: first.body.nextCursor });
    expect(ids(second.body)).toEqual([order.o1]);
    expect(second.body.nextCursor).toBeNull();
  });

  it("pages through orders changed within the same millisecond without skipping or repeating", async () => {
    // Two orders 1 µs apart: a millisecond cursor would lose one of them.
    await q("update orders set updated_at = '2090-01-01T00:00:05.000001Z' where id = $1", [order.o1]);
    await q("update orders set updated_at = '2090-01-01T00:00:05.000002Z' where id = $1", [order.o2]);
    const first = await list("ops", { zone: zone.a, limit: 1 });
    const second = await list("ops", { zone: zone.a, limit: 1, cursor: first.body.nextCursor });
    expect([...ids(first.body), ...ids(second.body)]).toEqual([order.o2, order.o1]);
    expect(second.body.nextCursor).toBeNull();
    // Back to the values the other tests expect.
    await q("update orders set updated_at = '2090-01-01T00:00:01Z' where id = $1", [order.o1]);
    await q("update orders set updated_at = '2090-01-01T00:00:02Z' where id = $1", [order.o2]);
  });

  it("refuses non-ops (403), anonymous (401) and invalid filters (400)", async () => {
    for (const who of ["customer", "courier", "support"] as const) expect((await list(who)).status).toBe(403);
    expect((await list(null)).status).toBe(401);
    for (const [query, path] of [
      [{ status: "lost" }, "status"],
      [{ date: "2026-02-30" }, "date"],
      [{ date: "20-12-2026" }, "date"],
      [{ updatedSince: "yesterday" }, "updatedSince"],
      [{ zone: "a b" }, "zone"],
      [{ payer: "shop" }, "payer"],
      [{ limit: 0 }, "limit"],
      [{ cursor: "nope" }, "cursor"],
    ] as const) {
      const res = await list("ops", query);
      expect(res.status, JSON.stringify(query)).toBe(400);
      expect(res.body).toMatchObject({ code: "validation_failed", details: { invalid: [path] } });
    }
  });
});
