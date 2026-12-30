import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Support tools (#185) on the real app and a migrated throwaway Postgres. Only
// Firebase token verification is faked. Never point at production. The test's
// orders live in their own zone; orders, notes and audit rows stay, the zone is
// deactivated. The timing test seeds 50 000 orders (acceptance criterion of #185).
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `sp${Date.now()}`;
const SEED = 50_000;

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

// Random, not from the clock: `run` holds the timestamp, so clock digits in the
// phones could also appear in the zone code and break the masking checks.
const unique = Math.floor(Math.random() * 10_000_000);
const phones = {
  customer: `+2162${String(unique).padStart(7, "0")}`,
  sender: `+2163${String(unique).padStart(7, "0")}`,
  recipient: `+2164${String(unique).padStart(7, "0")}`,
};
const snapshot = (name: string, phone: string) => ({
  governorate: "Ariana",
  delegation: null,
  area: null,
  landmark: "Pharmacie",
  street: "Rue 7",
  lat: null,
  lng: null,
  recipientName: name,
  recipientPhoneE164: phone,
});

type Who = "support" | "admin" | "ops" | "customer";

describe.skipIf(!hasDb)("support tools (#185)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  const userId: Partial<Record<Who, string>> = {};
  const ids = { zone: "", table: "", a: "", b: "", other: "", codeA: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const as = (who: Who, r: request.Test) => r.set("Authorization", `Bearer tok-${run}-${who}`);
  const search = (who: Who, body: Record<string, string>) =>
    as(who, request(app).post("/api/v1/support/orders/search").send(body));
  const ids_ = (body: { items: { id: string }[] }) => body.items.map((i) => i.id);
  const order = async (customer: string, pickup: object, dropoff: object, status = "booked") => {
    const code = `SP-${(Date.now() + n++).toString(36).toUpperCase()}`;
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, status, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes)
       values ($1, $2, $3, $4, $4, $5, $6, 'small', $7, 7000) returning id`,
      [code, status, customer, ids.zone, JSON.stringify(pickup), JSON.stringify(dropoff), ids.table],
    );
    await q("insert into order_events (order_id, seq, to_status, actor_role) values ($1, 1, 'booked', 'customer')", [rows[0].id]);
    return { id: rows[0].id, code };
  };

  beforeAll(async () => {
    // #628: this hook sometimes passes vitest's 10 s on CI. Log where the time goes (imports vs
    // database setup) so CI runs name the slow part before anything is changed.
    const started = performance.now();
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    const imported = performance.now();
    await q("select 1");
    const connected = performance.now();
    for (const who of ["support", "admin", "ops", "customer"] as const) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid, phone_e164) values ($1, $2) returning id", [
        `${run}-${who}`,
        who === "customer" ? phones.customer : null,
      ]);
      userId[who] = rows[0].id;
      if (who !== "customer") await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, who]);
    }
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run,
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
    const a = await order(userId.customer!, snapshot("Sami Sender", phones.sender), snapshot("Leila Ben Ali", phones.recipient));
    ids.a = a.id;
    ids.codeA = a.code;
    ids.b = (
      await order(userId.customer!, snapshot("Sami Sender", "+21620999999"), snapshot("Other", "+21621999999"), "in_transit")
    ).id;
    ids.other = (
      await order(userId.admin!, snapshot("Nobody", "+21622999999"), snapshot("Someone", phones.recipient), "cancelled")
    ).id;
    const ms = (from: number, to: number) => Math.round(to - from);
    console.info(
      `[#628] support beforeAll: imports ${ms(started, imported)} ms, first query ${ms(imported, connected)} ms, inserts ${ms(connected, performance.now())} ms`,
    );
  });

  afterAll(async () => {
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await dbModule?.pool.end();
  });

  it("finds orders by the customer's, the sender's or the recipient's phone, in any usual form, masked", async () => {
    const byCustomer = await search("support", { phone: phones.customer });
    expect(byCustomer.status).toBe(200);
    expect(new Set(ids_(byCustomer.body))).toEqual(new Set([ids.a, ids.b]));
    expect(ids_((await search("support", { phone: phones.sender })).body)).toEqual([ids.a]);
    // The recipient's number matches both orders sent to it, newest first.
    expect(ids_((await search("admin", { phone: phones.recipient })).body)).toEqual([ids.other, ids.a]);
    const local = phones.sender.slice(4).replace(/(\d{2})(\d{3})(\d{3})/, "$1 $2 $3");
    expect(ids_((await search("support", { phone: local })).body)).toEqual([ids.a]);
    const text = JSON.stringify(byCustomer.body);
    for (const secret of ["Leila", "Sami", phones.recipient.slice(4), "Rue 7", "Pharmacie"]) expect(text).not.toContain(secret);
    expect(byCustomer.body.items.find((o: { id: string }) => o.id === ids.a).delivery.recipientName).toBe("L. B. A.");
  });

  it("finds an order by its code, in any case; refuses both or neither", async () => {
    const byCode = await search("support", { code: ids.codeA.toLowerCase() });
    expect(byCode.status, JSON.stringify(byCode.body)).toBe(200);
    expect(ids_(byCode.body)).toEqual([ids.a]);
    expect((await search("support", { code: "DRP-NOPE99" })).body.items).toEqual([]);
    expect((await search("support", {})).status).toBe(400);
    expect((await search("support", { code: ids.codeA, phone: phones.sender })).status).toBe(400);
    expect((await search("support", { phone: "12" })).status).toBe(400);
  });

  it("shows the timeline, and keeps internal notes append-only with the author's role", async () => {
    const events = await as("support", request(app).get(`/api/v1/support/orders/${ids.a}/events`));
    expect(events.body.items).toEqual([expect.objectContaining({ seq: 1, toStatus: "booked", actorRole: "customer" })]);
    const note = await as(
      "support",
      request(app).post(`/api/v1/support/orders/${ids.a}/notes`).send({ body: "  Called, will retry tomorrow  " }),
    );
    expect(note.status).toBe(201);
    expect(note.body).toMatchObject({ body: "Called, will retry tomorrow", authorRole: "support" });
    await as("admin", request(app).post(`/api/v1/support/orders/${ids.a}/notes`).send({ body: "Refund agreed" }));
    const notes = await as("support", request(app).get(`/api/v1/support/orders/${ids.a}/notes`));
    expect(notes.body.items.map((x: { body: string; authorRole: string }) => [x.body, x.authorRole])).toEqual([
      ["Called, will retry tomorrow", "support"],
      ["Refund agreed", "admin"],
    ]);
    expect(JSON.stringify(notes.body)).not.toContain(userId.support!);
    for (const body of ["", "   ", "x".repeat(1001)]) {
      expect((await as("support", request(app).post(`/api/v1/support/orders/${ids.a}/notes`).send({ body }))).status).toBe(400);
    }
    expect((await as("support", request(app).get(`/api/v1/support/orders/${randomUUID()}/notes`))).status).toBe(404);
  });

  it("re-queues the current status SMS with a fresh key, audited, at most 3 per hour per order", async () => {
    const resend = (body: object, orderId = ids.b) =>
      as("support", request(app).post(`/api/v1/support/orders/${orderId}/sms-resend`).send(body));
    const res = await resend({ audience: "recipient" });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ event: "in_transit", audience: "recipient" });
    const rows = await q<{ dedupe_key: string; payload: unknown }>(
      "select dedupe_key, payload from outbox where kind = 'sms' and dedupe_key like $1",
      [`order:${ids.b}:in_transit:recipient:resend:%`],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].payload).toEqual({ orderId: ids.b, event: "in_transit", audience: "recipient" });
    const audit = await q<{ actor_role: string; summary: unknown }>(
      "select actor_role, summary from audit_events where action = 'order.sms_resend' and entity_id = $1",
      [ids.b],
    );
    expect(audit.rows).toEqual([{ actor_role: "support", summary: { event: "in_transit", audience: "recipient" } }]);
    // In transit, only the recipient gets a message (the delivery code).
    expect((await resend({ audience: "customer" })).body.details.reason).toBe("no_sms_for_status");
    expect((await resend({ audience: "recipient" })).status).toBe(202); // 3rd try this hour on this order
    expect((await resend({ audience: "recipient" })).status).toBe(429);
    expect((await resend({ audience: "customer" }, ids.a)).body).toEqual({ event: "booked", audience: "customer" });
    expect((await resend({ audience: "recipient" }, ids.other)).body.details.reason).toBe("no_sms_for_status");
    expect((await resend({ audience: "everyone" }, ids.a)).status).toBe(400);
  });

  it("audits every search without the number, and limits searches per staff member", async () => {
    const before = await q<{ c: string }>(
      "select count(*) c from audit_events where action = 'support.order_search' and actor_id = $1",
      [userId.admin],
    );
    await search("admin", { phone: phones.sender });
    await search("admin", { code: ids.codeA });
    const rows = await q<{ actor_role: string; summary: Record<string, unknown> }>(
      "select actor_role, summary from audit_events where action = 'support.order_search' and actor_id = $1 order by occurred_at, id",
      [userId.admin],
    );
    expect(rows.rows.slice(Number(before.rows[0].c))).toEqual([
      { actor_role: "admin", summary: { by: "phone", results: 1 } },
      { actor_role: "admin", summary: { by: "code", results: 1 } },
    ]);
    const text = JSON.stringify(rows.rows);
    expect(text).not.toContain(phones.sender.slice(4));
    expect(text).not.toContain(ids.codeA);
    // 60 per hour per staff member: every audited search so far counted; the rest pass, then 429.
    const left = 60 - (Number(before.rows[0].c) + 2);
    const statuses: number[] = [];
    for (let i = 0; i <= left; i++) statuses.push((await search("admin", { code: "DRP-NOPE99" })).status);
    expect(statuses.slice(0, left).every((s) => s === 200)).toBe(true);
    expect(statuses[left]).toBe(429);
  });

  it("replays a resend retried with the same Idempotency-Key instead of queueing a second SMS", async () => {
    const key = randomUUID();
    const resend = () =>
      as(
        "admin",
        request(app)
          .post(`/api/v1/support/orders/${ids.a}/sms-resend`)
          .set("Idempotency-Key", key)
          .send({ audience: "recipient" }),
      );
    const first = await resend();
    const again = await resend();
    expect([first.status, again.status]).toEqual([202, 202]);
    expect(again.body).toEqual(first.body);
    const rows = await q("select 1 from outbox where kind = 'sms' and dedupe_key like $1", [
      `order:${ids.a}:booked:recipient:resend:%`,
    ]);
    expect(rows.rowCount).toBe(1);
    // A bad body is refused before the limits, so it never uses up the quota.
    expect(
      (await as("admin", request(app).post(`/api/v1/support/orders/${ids.a}/sms-resend`).send({ audience: "x" }))).status,
    ).toBe(400);
  });

  it("is for support and admin only", async () => {
    for (const who of ["ops", "customer"] as const) {
      expect((await search(who, { code: ids.codeA })).status).toBe(403);
      expect((await as(who, request(app).get(`/api/v1/support/orders/${ids.a}/notes`))).status).toBe(403);
    }
  });

  it(`answers a phone search within 300 ms on ${SEED} orders`, { timeout: 120_000 }, async () => {
    // Seeded in SQL: random Tunisian numbers for senders and recipients, under the test's
    // customer (seed users would make the clean-up slow: deleting a user checks orders).
    const suffix = (Date.now() % 100000).toString(36).toUpperCase();
    await q(
      `insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes)
       select 'SPS-' || upper(to_hex(g)) || $5, $1, $2, $2,
              jsonb_build_object('governorate', 'Tunis', 'landmark', 'L', 'recipientName', 'S', 'recipientPhoneE164', '+2165' || lpad((g::bigint * 7919 % 10000000)::text, 7, '0')),
              jsonb_build_object('governorate', 'Tunis', 'landmark', 'L', 'recipientName', 'R', 'recipientPhoneE164', '+2169' || lpad((g::bigint * 104729 % 10000000)::text, 7, '0')),
              'small', $3, 7000
       from generate_series(1, $4::int) g`,
      [userId.customer, ids.zone, ids.table, SEED, suffix],
    );
    await q("analyze orders");
    const target = (
      await q<{ phone: string }>(
        "select dropoff ->> 'recipientPhoneE164' phone from orders where public_code like 'SPS-%' limit 1",
      )
    ).rows[0].phone;
    await search("support", { phone: target }); // warm-up (connection, plan cache)
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const started = performance.now();
      const res = await search("support", { phone: target });
      times.push(performance.now() - started);
      expect(res.body.items.length).toBeGreaterThan(0);
    }
    // Leave the shared test database as it was: the seed orders have no events or notes.
    await q("delete from orders where public_code like $1", [`SPS-%${suffix}`]);
    times.sort((x, y) => x - y);
    expect(times[2], `median of ${times.map((t) => t.toFixed(0)).join(", ")} ms`).toBeLessThan(300);
  });
});
