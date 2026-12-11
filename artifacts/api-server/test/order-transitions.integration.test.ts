import { afterAll, beforeAll, describe, expect, it } from "vitest";

// applyTransition (#143) on a migrated throwaway Postgres (never production):
// optimistic locking, history, outbox and audit in one transaction, and who may act.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `T${Date.now().toString(36).toUpperCase()}`;
const snapshot = { governorate: "Tunis", landmark: "Près de la poste", recipientName: "R", recipientPhoneE164: "+21620000000" };

describe.skipIf(!hasDb)("order transitions (#143)", () => {
  let dbModule: typeof import("@workspace/db");
  let svc: typeof import("../src/lib/orders/apply-transition");
  const ids = { customer: "", other: "", ops: "", courierUser: "", courier: "", otherCourier: "", idle: "", zone: "", table: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const user = async (suffix: string) =>
    (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${suffix}`])).rows[0].id;
  const courier = async (suffix: string, userId: string | null, active = true) =>
    (
      await q<{ id: string }>("insert into couriers (name, phone_e164, user_id, active) values ('C', $1, $2, $3) returning id", [
        `+2162${String(Date.now() + n++).slice(-7)}`,
        userId,
        active,
      ])
    ).rows[0].id;

  /** A booked order with its first event, as booking (#147) will write it. */
  const newOrder = async () => {
    const code = `${run}-${++n}`;
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes)
       values ($1, $2, $3, $3, $4, $4, 'small', $5, 7000) returning id`,
      [code, ids.customer, ids.zone, JSON.stringify(snapshot), ids.table],
    );
    await q(
      "insert into order_events (order_id, seq, to_status, actor_id, actor_role) values ($1, 1, 'booked', $2, 'customer')",
      [rows[0].id, ids.customer],
    );
    return rows[0].id;
  };
  const events = async (orderId: string) =>
    (
      await q<{ seq: number; to_status: string }>("select seq, to_status from order_events where order_id = $1 order by seq", [
        orderId,
      ])
    ).rows;
  const reasonOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (err) {
      const e = err as { status?: number; details?: { reason?: string } };
      return `${e.status}:${e.details?.reason ?? ""}`;
    }
    return "ok";
  };
  const ops = () => ({ role: "ops" as const, userId: ids.ops });
  const assign = (orderId: string, version = 0, courierId = ids.courier) =>
    svc.applyTransition({ orderId, expectedVersion: version, to: "assigned", courierId, actor: ops() });

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    svc = await import("../src/lib/orders/apply-transition");
    ids.customer = await user("customer");
    ids.other = await user("other");
    ids.ops = await user("ops");
    ids.courierUser = await user("courier");
    ids.courier = await courier("c", ids.courierUser);
    ids.otherCourier = await courier("c2", await user("courier2"));
    ids.idle = await courier("idle", null, false);
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run.toLowerCase(),
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
  });

  afterAll(async () => {
    // Orders and their history stay (append-only), but this run's zone must not show
    // up as an active zone for the tests that share the database (e.g. the e2e grid).
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await dbModule?.pool.end();
  });

  it("assigns: status, courier, version, history and an audit event in one go", async () => {
    const orderId = await newOrder();
    const order = await assign(orderId);
    expect(order).toMatchObject({ status: "assigned", courierId: ids.courier, version: 1 });
    expect(await events(orderId)).toEqual([
      { seq: 1, to_status: "booked" },
      { seq: 2, to_status: "assigned" },
    ]);
    const audit = await q("select actor_role, summary from audit_events where entity_type = 'order' and entity_id = $1", [
      orderId,
    ]);
    expect(audit.rows).toEqual([
      { actor_role: "ops", summary: { from: "booked", to: "assigned", reason: null, version: 1, courierId: ids.courier } },
    ]);
  });

  it("lets exactly one of two concurrent changes win; the other is a 409 and writes nothing", async () => {
    const orderId = await newOrder();
    const results = await Promise.all([
      reasonOf(assign(orderId, 0, ids.courier)),
      reasonOf(
        svc.applyTransition({ orderId, expectedVersion: 0, to: "cancelled", actor: { role: "customer", userId: ids.customer } }),
      ),
    ]);
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(results.filter((r) => r === "409:stale_version" || r === "409:transition_not_allowed")).toHaveLength(1);
    expect(await events(orderId)).toHaveLength(2);
  });

  it("refuses a stale version, an illegal move and an inactive courier with 409, writing nothing", async () => {
    const orderId = await newOrder();
    await assign(orderId);
    expect(await reasonOf(assign(orderId, 0))).toBe("409:transition_not_allowed"); // already assigned
    expect(await reasonOf(svc.applyTransition({ orderId, expectedVersion: 0, to: "picked_up", actor: ops() }))).toBe(
      "409:stale_version",
    );
    expect(await reasonOf(svc.applyTransition({ orderId, expectedVersion: 1, to: "delivered", actor: ops() }))).toBe(
      "409:transition_not_allowed",
    );
    expect(await reasonOf(assign(await newOrder(), 0, ids.idle))).toBe("409:courier_unavailable");
    expect(await events(orderId)).toHaveLength(2);
  });

  it("enqueues the caller's messages only when the change commits", async () => {
    const orderId = await newOrder();
    const message = (key: string) => ({ kind: "sms" as const, dedupeKey: key, payload: { orderId } });
    await reasonOf(
      svc.applyTransition({ orderId, expectedVersion: 5, to: "cancelled", actor: ops(), outbox: [message(`${run}:lost`)] }),
    );
    await svc.applyTransition({
      orderId,
      expectedVersion: 0,
      to: "cancelled",
      reason: "customer_request",
      actor: ops(),
      outbox: [message(`${run}:${orderId}:cancelled`)],
    });
    const { rows } = await q<{ dedupe_key: string }>("select dedupe_key from outbox where dedupe_key like $1", [`${run}%`]);
    expect(rows.map((r) => r.dedupe_key)).toEqual([`${run}:${orderId}:cancelled`]);
  });

  it("lets only the owner cancel and only the assigned courier move it (others get 404)", async () => {
    const orderId = await newOrder();
    const cancel = (userId: string, version: number) =>
      svc.applyTransition({ orderId, expectedVersion: version, to: "cancelled", actor: { role: "customer", userId } });
    expect(await reasonOf(cancel(ids.other, 0))).toBe("404:");

    await assign(orderId);
    const pickUp = (userId: string) =>
      svc.applyTransition({ orderId, expectedVersion: 1, to: "picked_up", actor: { role: "courier", userId } });
    expect(await reasonOf(pickUp(ids.customer))).toBe("404:");
    const done = await pickUp(ids.courierUser);
    expect(done.status).toBe("picked_up");
    expect(await reasonOf(cancel(ids.customer, 2))).toBe("409:transition_not_allowed"); // too late to cancel
    // Couriers act for themselves: no audit event; ops did one (the assignment).
    const audit = await q("select count(*)::int as n from audit_events where entity_type = 'order' and entity_id = $1", [
      orderId,
    ]);
    expect(audit.rows[0].n).toBe(1);
  });

  it("unassigns back to booked and frees the courier", async () => {
    const orderId = await newOrder();
    await assign(orderId);
    const order = await svc.applyTransition({ orderId, expectedVersion: 1, to: "booked", actor: ops() });
    expect(order).toMatchObject({ status: "booked", courierId: null, version: 2 });
    expect((await events(orderId)).map((e) => e.to_status)).toEqual(["booked", "assigned", "booked"]);
  });
});
