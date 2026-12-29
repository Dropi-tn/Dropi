import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Courier offboarding (#402) on the real app and a migrated throwaway Postgres. Only
// Firebase token verification is faked. Never point at production. Audit and order
// rows are append-only and stay; the zone and couriers are deactivated afterwards.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `off${Date.now()}`;

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    // "Bearer old-<uid>": signed in a minute ago; "Bearer new-<uid>": signed in later than any revocation.
    verifyIdToken: vi.fn(async (token: string) => {
      const [kind, ...rest] = token.split("-");
      if (kind !== "old" && kind !== "new") throw Object.assign(new Error("bad"), { code: "auth/argument-error" });
      const now = Math.floor(Date.now() / 1000);
      return { uid: rest.join("-"), auth_time: kind === "old" ? now - 60 : now + 5, firebase: { sign_in_provider: "phone" } };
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

describe.skipIf(!hasDb)("courier offboarding (#402)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  const ids = { zone: "", table: "", customer: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const user = async (name: string, roles: string[]) => {
    const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${name}`]);
    for (const role of roles) await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, role]);
    return rows[0].id;
  };
  const courier = async (name: string, userId: string | null) =>
    (
      await q<{ id: string }>("insert into couriers (name, phone_e164, zone_id, user_id) values ($1, $2, $3, $4) returning id", [
        `${run} ${name}`,
        `+2165${String(Date.now() + n++).slice(-7)}`,
        ids.zone,
        userId,
      ])
    ).rows[0].id;
  const orderFor = async (courierId: string, status: string) => {
    await q(
      `insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes, status, courier_id)
       values ($1, $2, $3, $3, $4, $4, 'small', $5, 7000, $6, $7)`,
      [`${run}-${++n}`.toUpperCase(), ids.customer, ids.zone, JSON.stringify(snapshot), ids.table, status, courierId],
    );
  };
  /** A booked order (with its first timeline row), or one already assigned to `courierId`. */
  const jobFor = async (courierId: string | null) => {
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes, status, courier_id)
       values ($1, $2, $3, $3, $4, $4, 'small', $5, 7000, $6, $7) returning id`,
      [
        `${run}-${++n}`.toUpperCase(),
        ids.customer,
        ids.zone,
        JSON.stringify(snapshot),
        ids.table,
        courierId ? "assigned" : "booked",
        courierId,
      ],
    );
    await q(
      "insert into order_events (order_id, seq, to_status, actor_id, actor_role) values ($1, 1, 'booked', $2, 'customer')",
      [rows[0].id, ids.customer],
    );
    return rows[0].id;
  };
  const assign = (orderId: string, courierId: string) =>
    request(app)
      .post(`/api/v1/ops/orders/${orderId}/assignment`)
      .set("Authorization", `Bearer old-${run}-ops`)
      .send({ courierId, version: 0 });
  const orderCourier = async (orderId: string) =>
    (await q<{ courier_id: string | null }>("select courier_id from orders where id = $1", [orderId])).rows[0].courier_id;
  const deactivate = (as: string, courierId: string, body: object = { reason: "left" }) =>
    request(app)
      .post(`/api/v1/ops/couriers/${courierId}/deactivation`)
      .set("Authorization", `Bearer old-${run}-${as}`)
      .send(body);
  const audits = async (entityType: string, entityId: string) =>
    (
      await q<{ action: string; actor_role: string; summary: Record<string, unknown> }>(
        "select action, actor_role, summary from audit_events where entity_type = $1 and entity_id = $2 order by occurred_at, id",
        [entityType, entityId],
      )
    ).rows;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    await user("ops", ["ops"]);
    await user("support", ["support"]);
    ids.customer = await user("customer", []);
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run,
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
  });

  afterAll(async () => {
    if (ids.zone) {
      await q("update couriers set active = false where zone_id = $1", [ids.zone]);
      await q("update zones set active = false where id = $1", [ids.zone]);
    }
    await dbModule?.pool.end();
  });

  it("takes the courier off duty, removes the role and refuses the courier's next request", async () => {
    const userId = await user("amine", ["courier"]);
    const courierId = await courier("Amine", userId);
    await orderFor(courierId, "in_transit");
    await orderFor(courierId, "delivered"); // not an open job

    const jobs = () => request(app).get("/api/v1/courier/jobs").set("Authorization", `Bearer old-${run}-amine`);
    expect((await jobs()).status).toBe(200);

    const res = await deactivate("ops", courierId, { reason: "suspected_fraud" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      courierId,
      active: false,
      alreadyInactive: false,
      roleRemoved: true,
      sessionsRevoked: true,
      openJobs: 1,
    });

    // The session the courier already had is revoked (401) …
    expect((await jobs()).status).toBe(401);
    // … and signing in again doesn't help: the role and the active profile are gone.
    const again = await request(app).get("/api/v1/courier/jobs").set("Authorization", `Bearer new-${run}-amine`);
    expect(again.status).toBe(403);

    const { rows } = await q<{ active: boolean }>("select active from couriers where id = $1", [courierId]);
    expect(rows[0].active).toBe(false);
    const listed = await request(app).get("/api/v1/ops/couriers").set("Authorization", `Bearer old-${run}-ops`);
    expect(listed.body.items.map((c: { id: string }) => c.id)).not.toContain(courierId);

    expect(await audits("courier", courierId)).toEqual([
      {
        action: "courier.deactivate",
        actor_role: "ops",
        summary: { reason: "suspected_fraud", openJobs: 1, roleRemoved: true, sessionsRevoked: true },
      },
    ]);
    expect((await audits("user", userId)).map((a) => [a.action, a.summary])).toEqual([
      ["role.remove", { role: "courier", shopId: null }],
      ["session.revoke", { reason: "role_removed" }],
    ]);
    expect(JSON.stringify(res.body)).not.toContain("+2165");
  });

  it("offboards once when two calls race (row lock)", async () => {
    const userId = await user("farah", ["courier"]);
    const courierId = await courier("Farah", userId);
    const results = await Promise.all([deactivate("ops", courierId), deactivate("ops", courierId)]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(results.map((r) => r.body.alreadyInactive).sort()).toEqual([false, true]);
    expect((await audits("courier", courierId)).map((a) => a.action)).toEqual(["courier.deactivate"]);
    expect((await audits("user", userId)).map((a) => a.action)).toEqual(["role.remove", "session.revoke"]);
  });

  // #498: the assignment reads the courier FOR SHARE, so it waits for an offboarding in
  // progress (FOR UPDATE) and then sees the courier inactive. Both assignment paths.
  for (const path of ["booked → assigned", "reassignment"] as const) {
    it(`waits for an offboarding in progress, then refuses the courier (${path})`, async () => {
      const courierId = await courier(`Ghada ${path}`, null);
      const orderId = await jobFor(path === "reassignment" ? await courier(`Other ${path}`, null) : null);
      const before = await orderCourier(orderId);
      // The offboarding transaction, held open after it took the lock and set the profile inactive.
      const offboarding = await dbModule.pool.connect();
      try {
        await offboarding.query("begin");
        await offboarding.query("select id from couriers where id = $1 for update", [courierId]);
        await offboarding.query("update couriers set active = false where id = $1", [courierId]);
        let settled = false;
        const assigned = assign(orderId, courierId).then((res) => {
          settled = true;
          return res;
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(settled).toBe(false); // waiting on the courier's row
        await offboarding.query("commit");
        const res = await assigned;
        expect(`${res.status}:${res.body.details?.reason}`).toBe("409:courier_unavailable");
      } finally {
        offboarding.release();
      }
      expect(await orderCourier(orderId)).toBe(before);
    });
  }

  it("never leaves an uncounted job when an assignment and an offboarding run at the same time", async () => {
    for (let i = 0; i < 6; i++) {
      const courierId = await courier(`Hedi ${i}`, null);
      const orderId = await jobFor(i % 2 ? await courier(`Other ${i}`, null) : null);
      const [assigned, offboarded] = await Promise.all([assign(orderId, courierId), deactivate("ops", courierId)]);
      expect(offboarded.status).toBe(200);
      if (assigned.status === 200) {
        // The assignment came first: the offboarding counts the job, for ops to reassign.
        expect(offboarded.body.openJobs).toBe(1);
        expect(await orderCourier(orderId)).toBe(courierId);
      } else {
        expect(`${assigned.status}:${assigned.body.details?.reason}`).toBe("409:courier_unavailable");
        expect(offboarded.body.openJobs).toBe(0);
        expect(await orderCourier(orderId)).not.toBe(courierId);
      }
    }
  });

  it("changes nothing when repeated", async () => {
    const userId = await user("bilel", ["courier"]);
    const courierId = await courier("Bilel", userId);
    expect((await deactivate("ops", courierId)).status).toBe(200);
    const second = await deactivate("ops", courierId);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ alreadyInactive: true, roleRemoved: false, sessionsRevoked: false, openJobs: 0 });
    expect((await audits("courier", courierId)).map((a) => a.action)).toEqual(["courier.deactivate"]);
  });

  it("still revokes the sessions when the account no longer holds the courier role", async () => {
    const userId = await user("chokri", []);
    const courierId = await courier("Chokri", userId);
    const res = await deactivate("ops", courierId, { reason: "other" });
    expect(res.body).toMatchObject({ roleRemoved: false, sessionsRevoked: true });
    expect((await audits("user", userId)).map((a) => [a.action, a.summary])).toEqual([["session.revoke", { reason: "manual" }]]);
  });

  it("offboards a profile with no linked account", async () => {
    const courierId = await courier("Dhia", null);
    const res = await deactivate("ops", courierId);
    expect(res.body).toMatchObject({ alreadyInactive: false, roleRemoved: false, sessionsRevoked: false });
  });

  it("refuses support, an unknown courier and a free-text reason", async () => {
    const courierId = await courier("Elyes", null);
    expect((await deactivate("support", courierId)).status).toBe(403);
    expect((await deactivate("ops", "00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await deactivate("ops", "not-a-uuid")).status).toBe(404);
    const bad = await deactivate("ops", courierId, { reason: "he stole 200 TND" });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("validation_failed");
    const { rows } = await q<{ active: boolean }>("select active from couriers where id = $1", [courierId]);
    expect(rows[0].active).toBe(true);
  });
});
