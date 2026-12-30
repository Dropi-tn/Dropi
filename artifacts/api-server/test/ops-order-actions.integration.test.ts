import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Ops assign/reassign and status actions (#158) on the real app and a migrated
// throwaway Postgres. Only Firebase token verification is faked. Never point at
// production. Orders, events and audit rows are append-only and stay; the zone and
// couriers are deactivated afterwards.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `oa${Date.now()}`;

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

const snapshot = {
  governorate: "Ariana",
  delegation: null,
  area: null,
  landmark: "Pharmacie",
  street: null,
  lat: null,
  lng: null,
  recipientName: "Leila Ben Ali",
  recipientPhoneE164: "+21698765432",
};

type Who = "ops" | "admin" | "support" | "customer" | "courier";

describe.skipIf(!hasDb)("ops order actions (#158)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  const userId: Partial<Record<Who, string>> = {};
  const ids = { zone: "", table: "", c1: "", c2: "", idle: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const as = (who: Who | null, r: request.Test) => (who ? r.set("Authorization", `Bearer tok-${run}-${who}`) : r);
  const assign = (who: Who | null, orderId: string, body: object) =>
    as(who, request(app).post(`/api/v1/ops/orders/${orderId}/assignment`).send(body));
  const status = (who: Who | null, orderId: string, body: object) =>
    as(who, request(app).post(`/api/v1/ops/orders/${orderId}/status`).send(body));
  const courier = async (name: string, active = true) =>
    (
      await q<{ id: string }>("insert into couriers (name, phone_e164, zone_id, active) values ($1, $2, $3, $4) returning id", [
        `${run} ${name}`,
        `+2165${String(Date.now() + n++).slice(-7)}`,
        ids.zone,
        active,
      ])
    ).rows[0].id;
  const newOrder = async () => {
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes)
       values ($1, $2, $3, $3, $4, $4, 'small', $5, 7000) returning id`,
      [`${run}-${++n}`.toUpperCase(), userId.customer, ids.zone, JSON.stringify(snapshot), ids.table],
    );
    await q(
      "insert into order_events (order_id, seq, to_status, actor_id, actor_role) values ($1, 1, 'booked', $2, 'customer')",
      [rows[0].id, userId.customer],
    );
    return rows[0].id;
  };
  const audits = async (orderId: string) =>
    (
      await q<{ action: string; actor_role: string; summary: Record<string, unknown> }>(
        "select action, actor_role, summary from audit_events where entity_type = 'order' and entity_id = $1 order by occurred_at, id",
        [orderId],
      )
    ).rows;
  const timeline = async (orderId: string) =>
    (
      await q<{ to_status: string; actor_role: string; reason: string | null }>(
        "select to_status, actor_role, reason from order_events where order_id = $1 order by seq",
        [orderId],
      )
    ).rows;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    for (const role of ["ops", "admin", "support", "customer", "courier"] as const) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${role}`]);
      userId[role] = rows[0].id;
      if (role !== "customer") await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, role]);
    }
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run,
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
    ids.c1 = await courier("Amine");
    ids.c2 = await courier("Bilel");
    ids.idle = await courier("Chokri", false);
  });

  afterAll(async () => {
    if (ids.zone) {
      await q("update couriers set active = false where zone_id = $1", [ids.zone]);
      await q("update zones set active = false where id = $1", [ids.zone]);
    }
    await dbModule?.pool.end();
  });

  it("lists active couriers by name with their zone, without phones", async () => {
    const res = await as("ops", request(app).get("/api/v1/ops/couriers"));
    expect(res.status).toBe(200);
    const mine = res.body.items.filter((c: { name: string }) => c.name.startsWith(run));
    expect(mine).toEqual([
      { id: ids.c1, name: `${run} Amine`, zoneCode: run },
      { id: ids.c2, name: `${run} Bilel`, zoneCode: run },
    ]);
    expect(JSON.stringify(res.body)).not.toContain("+2165");
  });

  it("assigns, reassigns and records every step, audited", async () => {
    const orderId = await newOrder();
    const first = await assign("ops", orderId, { courierId: ids.c1, version: 0 });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ id: orderId, status: "assigned", version: 1, courierId: ids.c1 });
    expect(JSON.stringify(first.body)).not.toContain("Leila");

    const again = await assign("admin", orderId, { courierId: ids.c2, version: 1, reason: "courier_sick" });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ status: "assigned", version: 2, courierId: ids.c2 });
    // A reassignment keeps the status: no timeline row.
    expect((await timeline(orderId)).map((e) => e.to_status)).toEqual(["booked", "assigned"]);
    expect(await audits(orderId)).toEqual([
      {
        action: "order.status",
        actor_role: "ops",
        summary: { from: "booked", to: "assigned", reason: null, version: 1, courierId: ids.c1 },
      },
      {
        action: "order.reassign",
        actor_role: "admin",
        summary: { fromCourierId: ids.c1, toCourierId: ids.c2, reason: "courier_sick", version: 2 },
      },
    ]);
  });

  it("refuses an inactive or unknown courier, the same courier and a picked-up order (409)", async () => {
    const orderId = await newOrder();
    const reason = async (body: object) => {
      const res = await assign("ops", orderId, body);
      return `${res.status}:${res.body.details?.reason ?? ""}`;
    };
    expect(await reason({ courierId: ids.idle, version: 0 })).toBe("409:courier_unavailable");
    expect(await reason({ courierId: randomUUID(), version: 0 })).toBe("409:courier_unavailable");
    expect(await reason({ courierId: ids.c1, version: 0 })).toBe("200:");
    expect(await reason({ courierId: ids.c1, version: 1 })).toBe("409:already_assigned");
    expect(await reason({ courierId: ids.idle, version: 1 })).toBe("409:courier_unavailable");
    expect((await status("ops", orderId, { to: "picked_up", version: 1, reason: "courier_called" })).status).toBe(200);
    expect(await reason({ courierId: ids.c2, version: 2 })).toBe("409:transition_not_allowed");
    expect((await audits(orderId)).map((a) => a.action)).toEqual(["order.status", "order.status"]);
  });

  it("lets exactly one of two concurrent assignments win", async () => {
    const orderId = await newOrder();
    const results = await Promise.all([
      assign("ops", orderId, { courierId: ids.c1, version: 0 }),
      assign("admin", orderId, { courierId: ids.c2, version: 0 }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409)!;
    expect(["stale_version", "transition_not_allowed"]).toContain(loser.body.details.reason);
    expect(await audits(orderId)).toHaveLength(1);
    expect((await timeline(orderId)).map((e) => e.to_status)).toEqual(["booked", "assigned"]);
  });

  it("runs the pilot lifecycle on the courier's behalf, failed attempt and return included", async () => {
    const orderId = await newOrder();
    await assign("ops", orderId, { courierId: ids.c1, version: 0 });
    let version = 1;
    for (const [to, reason] of [
      ["picked_up", "courier_called"],
      ["in_transit", "courier_called"],
      ["failed_attempt", "recipient_absent"],
      ["in_transit", "retry"],
      ["failed_attempt", "recipient_absent"],
      ["returned", "returned_to_sender"],
    ] as const) {
      const res = await status("ops", orderId, { to, version, reason });
      expect(res.status, to).toBe(200);
      expect(res.body).toMatchObject({ status: to, version: version + 1 });
      version += 1;
    }
    const events = await timeline(orderId);
    expect(events.at(-1)).toEqual({ to_status: "returned", actor_role: "ops", reason: "returned_to_sender" });
    expect(events.slice(2).every((e) => e.actor_role === "ops" && e.reason)).toBe(true);
    // Every action audited: the assignment, the six status changes and the return fee (#468).
    expect(await audits(orderId)).toHaveLength(8);
    // Final: nothing moves any more.
    const final = await status("ops", orderId, { to: "in_transit", version, reason: "retry" });
    expect(final.body.details.reason).toBe("transition_not_allowed");
  });

  it("unassigns and cancels before pickup, and refuses a stale version", async () => {
    const orderId = await newOrder();
    await assign("ops", orderId, { courierId: ids.c1, version: 0 });
    const stale = await status("ops", orderId, { to: "booked", version: 0, reason: "courier_sick" });
    expect(stale.status).toBe(409);
    expect(stale.body.details).toMatchObject({ reason: "stale_version", version: 1 });
    const unassigned = await status("ops", orderId, { to: "booked", version: 1, reason: "courier_sick" });
    expect(unassigned.body).toMatchObject({ status: "booked", courierId: null, version: 2 });
    const cancelled = await status("admin", orderId, { to: "cancelled", version: 2, reason: "customer_called" });
    expect(cancelled.body).toMatchObject({ status: "cancelled", version: 3 });
  });

  it("refuses non-ops (403), anonymous (401), invalid bodies (400) and unknown orders (404)", async () => {
    const orderId = await newOrder();
    const body = { courierId: ids.c1, version: 0 };
    for (const who of ["customer", "courier", "support"] as const) {
      expect((await assign(who, orderId, body)).status).toBe(403);
      expect((await status(who, orderId, { to: "cancelled", version: 0, reason: "x" })).status).toBe(403);
      expect((await as(who, request(app).get("/api/v1/ops/couriers"))).status).toBe(403);
    }
    expect((await assign(null, orderId, body)).status).toBe(401);
    expect((await assign("ops", orderId, { version: 0 })).status).toBe(400);
    expect((await assign("ops", orderId, { courierId: ids.c1 })).status).toBe(400);
    expect((await status("ops", orderId, { to: "cancelled", version: 0 })).status).toBe(400); // reason required
    expect((await status("ops", orderId, { to: "assigned", version: 0, reason: "x" })).status).toBe(400); // use /assignment
    expect((await status("ops", orderId, { to: "cancelled", version: 0, reason: "Free text!" })).status).toBe(400);
    expect((await assign("ops", randomUUID(), body)).status).toBe(404);
    expect((await status("ops", "not-a-uuid", { to: "cancelled", version: 0, reason: "x" })).status).toBe(404);
    expect(await audits(orderId)).toEqual([]);
  });
});
