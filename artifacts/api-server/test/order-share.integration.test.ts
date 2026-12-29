import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// POST /api/v1/orders/{id}/share (ADR 0024) on the real app and a migrated throwaway
// Postgres (never production). Only Firebase token verification is faked.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `S${Date.now().toString(36).toUpperCase()}`;
const snapshot = {
  governorate: "Tunis",
  delegation: null,
  area: null,
  landmark: "Près du marché",
  street: null,
  lat: null,
  lng: null,
  recipientName: "Leila",
  recipientPhoneE164: "+21698765432",
};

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

describe.skipIf(!hasDb)("POST /api/v1/orders/{id}/share (ADR 0024)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: typeof import("../src/app").default;
  let tracking: typeof import("../src/lib/tracking");
  const ids = { alice: "", bob: "", zone: "", table: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const share = (who: "alice" | "bob", orderId: string) =>
    request(app).post(`/api/v1/orders/${orderId}/share`).set("Authorization", `Bearer tok-${run}-${who}`);
  const newOrder = async (status = "booked") => {
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes, status)
       values ($1, $2, $3, $3, $4, $4, 'small', $5, 7000, $6) returning id`,
      [`${run}-${++n}`, ids.alice, ids.zone, JSON.stringify(snapshot), ids.table, status],
    );
    await q("insert into order_events (order_id, seq, to_status, actor_role) values ($1, 1, 'booked', 'customer')", [rows[0].id]);
    return rows[0].id;
  };

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    tracking = await import("../src/lib/tracking");
    for (const who of ["alice", "bob"] as const) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${who}`]);
      ids[who] = rows[0].id;
      await q("insert into user_roles (user_id, role) values ($1, 'customer')", [rows[0].id]);
    }
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run.toLowerCase(),
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
  });

  afterAll(async () => {
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await dbModule?.pool.end();
  });

  it("gives the owner a working tracking token and a 6-digit code, stored only as hashes, uncached", async () => {
    const orderId = await newOrder();
    const res = await share("alice", orderId);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(Object.keys(res.body).sort()).toEqual(["deliveryCode", "trackingToken"]);
    expect(res.body.deliveryCode).toMatch(/^[0-9]{6}$/);

    // The token opens the tracking page; the code verifies against the stored hash.
    expect((await tracking.findTrackedOrder(res.body.trackingToken))?.id).toBe(orderId);
    const { rows } = await q<{ h: string }>("select delivery_code_hash as h from orders where id = $1", [orderId]);
    expect(rows[0].h).not.toContain(res.body.deliveryCode);
    expect(await tracking.verifyDeliveryCodeHash(res.body.deliveryCode, rows[0].h)).toBe(true);

    // Audited without the code or the token.
    const audit = await q<{ action: string; actor_id: string; summary: unknown }>(
      "select action, actor_id, summary from audit_events where entity_id = $1 and action = 'order.share'",
      [orderId],
    );
    expect(audit.rows).toEqual([{ action: "order.share", actor_id: ids.alice, summary: { status: "booked" } }]);
    expect(JSON.stringify(audit.rows)).not.toContain(res.body.deliveryCode);
  });

  it("a new share replaces the code; earlier links keep working", async () => {
    const orderId = await newOrder();
    const first = (await share("alice", orderId)).body;
    const second = (await share("alice", orderId)).body;
    const { rows } = await q<{ h: string }>("select delivery_code_hash as h from orders where id = $1", [orderId]);
    expect(await tracking.verifyDeliveryCodeHash(second.deliveryCode, rows[0].h)).toBe(true);
    if (first.deliveryCode !== second.deliveryCode) {
      expect(await tracking.verifyDeliveryCodeHash(first.deliveryCode, rows[0].h)).toBe(false);
    }
    expect((await tracking.findTrackedOrder(first.trackingToken))?.id).toBe(orderId);
  });

  it("is 404 for someone else's order or a malformed id", async () => {
    const orderId = await newOrder();
    expect((await share("bob", orderId)).status).toBe(404);
    expect((await share("alice", "not-a-uuid")).status).toBe(404);
  });

  it("refuses finished orders and a locked code (409)", async () => {
    const delivered = await newOrder("delivered");
    const res = await share("alice", delivered);
    expect(res.status).toBe(409);
    expect(res.body.details).toEqual({ reason: "not_shareable" });

    const locked = await newOrder();
    await q("update orders set delivery_code_locked_at = now() where id = $1", [locked]);
    const lockedRes = await share("alice", locked);
    expect(lockedRes.status).toBe(409);
    expect(lockedRes.body.details).toEqual({ reason: "delivery_code_locked" });
  });

  it("allows 5 shares per order per day, then 429 with Retry-After", async () => {
    const orderId = await newOrder();
    for (let i = 0; i < 5; i++) expect((await share("alice", orderId)).status).toBe(200);
    const res = await share("alice", orderId);
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("rate_limited");
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
  });
});
