import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Cancel and reschedule before pickup (#153) on the real app and a migrated throwaway
// Postgres. Only Firebase token verification is faked. Never point at production.
// Slot capacity is checked after every change: `slots.booked` must always equal the
// number of live (not cancelled) orders in the slot. The zone is deactivated afterwards.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `oc${Date.now()}`;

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

type Who = "customer" | "other" | "ops";

describe.skipIf(!hasDb)("cancel and reschedule before pickup (#153)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  const userId: Partial<Record<Who, string>> = {};
  const ids = { zone: "", otherZone: "", table: "", courier: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const post = (who: Who | null, path: string, body: object) => {
    const r = request(app).post(`/api/v1${path}`).send(body);
    return who ? r.set("Authorization", `Bearer tok-${run}-${who}`) : r;
  };
  const cancel = (who: Who | null, orderId: string, body: object) => post(who, `/orders/${orderId}/cancel`, body);
  const reschedule = (who: Who | null, orderId: string, body: object) => post(who, `/orders/${orderId}/reschedule`, body);
  const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  /** A slot starting at `startsAt` (one per call: each gets its own minute). */
  const slot = async (startsAt: string, capacity = 5, zone = ids.zone) =>
    (
      await q<{ id: string }>(
        "insert into slots (zone_id, starts_at, ends_at, capacity) values ($1, $2::timestamptz + make_interval(secs => $3), $2::timestamptz + interval '2 hours', $4) returning id",
        [zone, startsAt, ++n, capacity],
      )
    ).rows[0].id;
  /** A booked order holding a place in `slotId`, as booking (#147) writes it. */
  const newOrder = async (slotId: string | null, status = "booked") => {
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, status, customer_id, courier_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, slot_id, size, price_table_id, price_millimes)
       values ($1, $2, $3, $4, $5, $5, $6, $6, $7, 'small', $8, 7000) returning id`,
      [
        `${run}-${++n}`.toUpperCase(),
        status,
        userId.customer,
        status === "booked" ? null : ids.courier,
        ids.zone,
        JSON.stringify(snapshot),
        slotId,
        ids.table,
      ],
    );
    await q(
      "insert into order_events (order_id, seq, to_status, actor_id, actor_role) values ($1, 1, 'booked', $2, 'customer')",
      [rows[0].id, userId.customer],
    );
    if (slotId) await q("update slots set booked = booked + 1 where id = $1", [slotId]);
    return rows[0].id;
  };
  const booked = async (slotId: string) =>
    Number((await q<{ booked: number }>("select booked from slots where id = $1", [slotId])).rows[0].booked);
  /** Live orders holding a place in the slot: must always equal `slots.booked`. */
  const holders = async (slotId: string) =>
    Number(
      (await q<{ c: string }>("select count(*) c from orders where slot_id = $1 and status <> 'cancelled'", [slotId])).rows[0].c,
    );

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    for (const who of ["customer", "other", "ops"] as const) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${who}`]);
      userId[who] = rows[0].id;
      if (who === "ops") await q("insert into user_roles (user_id, role) values ($1, 'ops')", [rows[0].id]);
    }
    for (const key of ["zone", "otherZone"] as const) {
      ids[key] = (
        await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
          `${run}-${key.toLowerCase()}`,
        ])
      ).rows[0].id;
    }
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
    ids.courier = (
      await q<{ id: string }>("insert into couriers (name, phone_e164) values ('C', $1) returning id", [
        `+2165${String(Date.now()).slice(-7)}`,
      ])
    ).rows[0].id;
  });

  afterAll(async () => {
    await q("update couriers set active = false where id = $1", [ids.courier]);
    for (const id of [ids.zone, ids.otherZone]) if (id) await q("update zones set active = false where id = $1", [id]);
    await dbModule?.pool.end();
  });

  it("cancels before the cutoff and gives the slot place back", async () => {
    const s = await slot(hoursFromNow(48));
    const orderId = await newOrder(s);
    expect(await booked(s)).toBe(1);
    const res = await cancel("customer", orderId, { version: 0 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: orderId, status: "cancelled", version: 1 });
    expect(await booked(s)).toBe(0);
    const events = await q<{ to_status: string; actor_role: string; reason: string }>(
      "select to_status, actor_role, reason from order_events where order_id = $1 order by seq",
      [orderId],
    );
    expect(events.rows.at(-1)).toEqual({ to_status: "cancelled", actor_role: "customer", reason: "customer_cancelled" });
    // Cancelling again: final status, nothing released twice.
    expect((await cancel("customer", orderId, { version: 1 })).body.details.reason).toBe("transition_not_allowed");
    expect(await booked(s)).toBe(0);
  });

  it("cancels an assigned order with its reason; an ops cancel releases the place too", async () => {
    const s = await slot(hoursFromNow(48));
    const assigned = await newOrder(s, "assigned");
    const res = await cancel("customer", assigned, { version: 0, reason: "changed_mind" });
    expect(res.body).toMatchObject({ status: "cancelled" });
    const byOps = await newOrder(s);
    expect(await booked(s)).toBe(1);
    const { applyTransition } = await import("../src/lib/orders/apply-transition");
    await applyTransition({
      orderId: byOps,
      expectedVersion: 0,
      to: "cancelled",
      reason: "customer_called",
      actor: { role: "ops", userId: userId.ops! },
    });
    expect(await booked(s)).toBe(0);
    expect(await holders(s)).toBe(0);
  });

  it("refuses after the cutoff (409 cutoff_passed), after pickup and for a stale version", async () => {
    const soon = await slot(hoursFromNow(1)); // inside the default 120-minute cutoff
    const late = await newOrder(soon);
    const res = await cancel("customer", late, { version: 0 });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "conflict", details: { reason: "cutoff_passed", cutoffMinutes: 120 } });
    expect((await reschedule("customer", late, { version: 0, slotId: await slot(hoursFromNow(72)) })).body.details.reason).toBe(
      "cutoff_passed",
    );
    expect(await booked(soon)).toBe(1);

    const later = await slot(hoursFromNow(48));
    const pickedUp = await newOrder(later, "picked_up");
    expect((await cancel("customer", pickedUp, { version: 0 })).body.details.reason).toBe("transition_not_allowed");
    const fresh = await newOrder(later);
    expect((await cancel("customer", fresh, { version: 3 })).body.details.reason).toBe("stale_version");
    expect(await booked(later)).toBe(await holders(later));
  });

  it("reschedules a booked order and moves the place atomically", async () => {
    const from = await slot(hoursFromNow(48));
    const to = await slot(hoursFromNow(72));
    const orderId = await newOrder(from);
    const res = await reschedule("customer", orderId, { version: 0, slotId: to });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "booked", version: 1, slot: { id: to } });
    expect([await booked(from), await booked(to)]).toEqual([0, 1]);
    // No status change, so no timeline row.
    const events = await q("select 1 from order_events where order_id = $1", [orderId]);
    expect(events.rowCount).toBe(1);
  });

  it("refuses full, foreign, past or same slots and assigned orders, without moving any place", async () => {
    const from = await slot(hoursFromNow(48));
    const full = await slot(hoursFromNow(72), 0);
    const foreign = await slot(hoursFromNow(72), 5, ids.otherZone);
    const past = await slot(new Date(Date.now() - 3_600_000).toISOString());
    const orderId = await newOrder(from);
    const reason = async (slotId: string) => {
      const res = await reschedule("customer", orderId, { version: 0, slotId });
      return `${res.status}:${res.body.details?.reason ?? res.body.details?.invalid?.join(",")}`;
    };
    expect(await reason(full)).toBe("409:slot_full");
    expect(await reason(foreign)).toBe("400:slotId");
    expect(await reason(past)).toBe("400:slotId");
    expect(await reason(from)).toBe("400:slotId");
    // Inside the cutoff (default 120 minutes): refused, or the order would be frozen at once.
    const tooSoon = await reschedule("customer", orderId, { version: 0, slotId: await slot(hoursFromNow(1)) });
    expect(tooSoon.status).toBe(400);
    expect(tooSoon.body.details).toMatchObject({ invalid: ["slotId"], reason: "slot_too_soon", cutoffMinutes: 120 });
    expect(await reason("999999999999")).toBe("400:slotId");
    expect([await booked(from), await booked(full), await booked(foreign)]).toEqual([1, 0, 0]);

    const assigned = await newOrder(from, "assigned");
    const res = await reschedule("customer", assigned, { version: 0, slotId: await slot(hoursFromNow(96)) });
    expect(res.body.details).toMatchObject({ reason: "not_reschedulable", status: "assigned" });
  });

  it("keeps capacity consistent under concurrent reschedules and cancels", async () => {
    const from = await slot(hoursFromNow(48));
    const last = await slot(hoursFromNow(72), 1); // one place left
    const a = await newOrder(from);
    const b = await newOrder(from);
    const raced = await Promise.all([
      reschedule("customer", a, { version: 0, slotId: last }),
      reschedule("customer", b, { version: 0, slotId: last }),
    ]);
    expect(raced.map((r) => r.status).sort()).toEqual([200, 409]);
    // The same order, cancelled and moved at once: exactly one wins.
    const c = await newOrder(from);
    const other = await slot(hoursFromNow(96));
    const both = await Promise.all([
      cancel("customer", c, { version: 0 }),
      reschedule("customer", c, { version: 0, slotId: other }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    for (const s of [from, last, other]) expect(await booked(s), s).toBe(await holders(s));
  });

  it("is private: another customer gets 404, anonymous 401, bad bodies 400", async () => {
    const orderId = await newOrder(await slot(hoursFromNow(48)));
    expect((await cancel("other", orderId, { version: 0 })).status).toBe(404);
    expect((await reschedule("other", orderId, { version: 0, slotId: "1" })).status).toBe(404);
    expect((await cancel(null, orderId, { version: 0 })).status).toBe(401);
    expect((await cancel("customer", orderId, {})).status).toBe(400);
    expect((await cancel("customer", orderId, { version: 0, reason: "Free text" })).status).toBe(400);
    expect((await reschedule("customer", orderId, { version: 0 })).status).toBe(400);
    expect((await reschedule("customer", orderId, { version: 0, slotId: "abc" })).status).toBe(400);
    expect((await cancel("customer", randomUUID(), { version: 0 })).status).toBe(404);
  });
});
