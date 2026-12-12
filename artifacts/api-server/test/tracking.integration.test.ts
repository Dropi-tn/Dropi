import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Recipient tracking and delivery codes (#103) on the real app and a migrated
// throwaway Postgres (never production). Orders are append-only history, so the
// rows stay; the zone is deactivated afterwards.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `K${Date.now().toString(36).toUpperCase()}`;
const snapshot = {
  governorate: "Sfax",
  delegation: null,
  area: null,
  landmark: "Près du stade",
  street: "Rue secrète 12",
  lat: null,
  lng: null,
  recipientName: "Leila Recipient",
  recipientPhoneE164: "+21698765432",
};

describe.skipIf(!hasDb)("tracking and delivery codes (#103)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: typeof import("../src/app").default;
  let tracking: typeof import("../src/lib/tracking");
  const ids = { customer: "", zone: "", table: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  // Lookups are rate-limited per IP (30 per 10 minutes) and CI runs the suite twice
  // against one database: each run uses its own client address.
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const lookup = () => request(app).post("/api/v1/tracking").set("X-Forwarded-For", ip);
  const track = (token: unknown) => lookup().send({ token });

  const newOrder = async () => {
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes)
       values ($1, $2, $3, $3, $4, $4, 'small', $5, 7000) returning id`,
      [`${run}-${++n}`, ids.customer, ids.zone, JSON.stringify(snapshot), ids.table],
    );
    await q("insert into order_events (order_id, seq, to_status, actor_role) values ($1, 1, 'booked', 'customer')", [rows[0].id]);
    return rows[0].id;
  };

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    tracking = await import("../src/lib/tracking");
    ids.customer = (
      await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-c`])
    ).rows[0].id;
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

  it("shows the agreed minimum for a valid token, and nothing personal", async () => {
    const orderId = await newOrder();
    const token = await tracking.issueTrackingToken(dbModule.db, orderId);
    const stored = await q<{ token_hash: string }>("select token_hash from tracking_tokens where order_id = $1", [orderId]);
    expect(stored.rows.map((r) => r.token_hash)).toEqual([tracking.hashTrackingToken(token)]);

    const res = await track(token);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      publicCode: `${run}-1`,
      status: "booked",
      pickupZoneCode: run.toLowerCase(),
      deliveryZoneCode: run.toLowerCase(),
      slot: null,
      timeline: [{ status: "booked" }],
      courierFirstName: null,
      recipientInitials: "L. R.",
    });
    const text = JSON.stringify(res.body);
    for (const secret of ["Leila", "Recipient", "98765432", "Rue secrète", "stade", "Sfax", orderId, ids.customer]) {
      expect(text).not.toContain(secret);
    }
  });

  it("shows the courier's first name only while they carry the parcel (#161)", async () => {
    const orderId = await newOrder();
    const token = await tracking.issueTrackingToken(dbModule.db, orderId);
    const ops = (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-ops`])).rows[0].id;
    const courierId = (
      await q<{ id: string }>("insert into couriers (name, phone_e164) values ('Amine Ben Salah', $1) returning id", [
        `+2165${String(Date.now()).slice(-7)}`,
      ])
    ).rows[0].id;
    const { applyTransition } = await import("../src/lib/orders/apply-transition");
    const step = (to: "assigned" | "picked_up" | "in_transit" | "delivered", version: number) =>
      applyTransition({ orderId, expectedVersion: version, to, courierId, actor: { role: "ops", userId: ops } });
    await step("assigned", 0);
    const assigned = await track(token);
    expect(assigned.body).toMatchObject({ status: "assigned", courierFirstName: "Amine" });
    expect(JSON.stringify(assigned.body)).not.toMatch(/Ben Salah|\+2165/);
    await step("picked_up", 1);
    await step("in_transit", 2);
    expect((await track(token)).body.courierFirstName).toBe("Amine");
    await step("delivered", 3);
    expect((await track(token)).body).toMatchObject({ status: "delivered", courierFirstName: null });
    await q("update couriers set active = false where id = $1", [courierId]);
  });

  it("answers 304 without a body while the ETag still matches (#161)", async () => {
    const orderId = await newOrder();
    const token = await tracking.issueTrackingToken(dbModule.db, orderId);
    const first = await track(token);
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^W\/"[A-Za-z0-9_-]{27}"$/);
    expect((await track(token)).headers.etag).toBe(etag); // stable while nothing changes
    const same = await lookup().set("If-None-Match", etag).send({ token });
    expect(same.status).toBe(304);
    expect(same.text ?? "").toBe("");
    const { applyTransition } = await import("../src/lib/orders/apply-transition");
    await applyTransition({ orderId, expectedVersion: 0, to: "cancelled", actor: { role: "customer", userId: ids.customer } });
    const changed = await lookup().set("If-None-Match", etag).send({ token });
    expect(changed.status).toBe(200);
    expect(changed.body.status).toBe("cancelled");
    expect(changed.headers.etag).not.toBe(etag);
    // A list, a bare (strong) form of the weak tag, and * all match (RFC 9110 weak comparison).
    const current = changed.headers.etag as string;
    for (const header of [`W/"other", ${current}`, current.replace(/^W\//, ""), "*"]) {
      const res = await lookup().set("If-None-Match", header).send({ token });
      expect(res.status, header).toBe(304);
    }
    // Another parcel never matches this ETag.
    const other = await tracking.issueTrackingToken(dbModule.db, await newOrder());
    expect((await lookup().set("If-None-Match", etag).send({ token: other })).status).toBe(200);
  });

  it("answers 404 alike for unknown, malformed and expired tokens; 400 without one", async () => {
    const orderId = await newOrder();
    const token = await tracking.issueTrackingToken(dbModule.db, orderId);
    const unknown = await track(tracking.newTrackingToken());
    const malformed = await track("x");
    expect([unknown.status, malformed.status]).toEqual([404, 404]);
    const shape = (b: { code?: string; error?: string }) => ({ code: b.code, error: b.error });
    expect(shape(malformed.body)).toEqual(shape(unknown.body));
    expect((await track(undefined)).status).toBe(400);

    // The final status starts the clock; once past it, the link stops working.
    const { applyTransition } = await import("../src/lib/orders/apply-transition");
    await applyTransition({ orderId, expectedVersion: 0, to: "cancelled", actor: { role: "customer", userId: ids.customer } });
    const row = await q<{ expires_at: Date }>("select expires_at from tracking_tokens where order_id = $1", [orderId]);
    const days = (row.rows[0].expires_at.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(tracking.TRACKING_TTL_DAYS - 0.01);
    expect(days).toBeLessThan(tracking.TRACKING_TTL_DAYS + 0.01);
    expect((await track(token)).body).toMatchObject({
      status: "cancelled",
      timeline: [{ status: "booked" }, { status: "cancelled" }],
    });
    await q("update tracking_tokens set expires_at = now() - interval '1 second' where order_id = $1", [orderId]);
    expect((await track(token)).status).toBe(404);
  });

  it("locks the delivery code after 5 wrong tries: the 6th answers 429, audited", async () => {
    const orderId = await newOrder();
    const code = await tracking.issueDeliveryCode(dbModule.db, orderId);
    const stored = await q<{ delivery_code_hash: string }>("select delivery_code_hash from orders where id = $1", [orderId]);
    expect(stored.rows[0].delivery_code_hash).not.toContain(code);

    const courier = { userId: null, role: "courier" };
    const wrong = code === "000000" ? "000001" : "000000";
    // A right code resets the counter.
    expect(await tracking.checkDeliveryCode(orderId, wrong, courier)).toEqual({ ok: false, attemptsLeft: 4 });
    expect(await tracking.checkDeliveryCode(orderId, code, courier)).toEqual({ ok: true });
    const left = [];
    for (let i = 0; i < 5; i++) left.push(await tracking.checkDeliveryCode(orderId, i === 2 ? "not-digits" : wrong, courier));
    expect(left.map((r) => (r.ok ? "ok" : r.attemptsLeft))).toEqual([4, 3, 2, 1, 0]);

    // Locked: even the right code is refused until ops issues a new one.
    await expect(tracking.checkDeliveryCode(orderId, code, courier)).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
      details: { reason: "delivery_code_locked" },
    });
    const audit = await q(
      "select actor_role, summary from audit_events where entity_id = $1 and action = 'order.delivery_code_locked'",
      [orderId],
    );
    expect(audit.rows).toEqual([{ actor_role: "courier", summary: { attempts: 5 } }]);

    const fresh = await tracking.issueDeliveryCode(dbModule.db, orderId);
    expect(await tracking.checkDeliveryCode(orderId, fresh, courier)).toEqual({ ok: true });
  });

  it("refuses codes for orders without one, or that do not exist (404)", async () => {
    const orderId = await newOrder();
    await expect(tracking.checkDeliveryCode(orderId, "123456", { userId: null, role: "courier" })).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      tracking.checkDeliveryCode(crypto.randomUUID(), "123456", { userId: null, role: "courier" }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
