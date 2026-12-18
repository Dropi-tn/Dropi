import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// At most 3 delivery attempts, then a return fee (#468, decision #461), on the real
// lifecycle service, routes, ledger and a migrated throwaway Postgres. Only Firebase
// token verification is faked. Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `DA${Date.now().toString(36).toUpperCase()}`;
const snapshot = {
  governorate: "Tunis",
  delegation: null,
  area: null,
  landmark: "Près du marché",
  street: null,
  lat: null,
  lng: null,
  recipientName: "Leila Ben Ali",
  recipientPhoneE164: "+21620000001",
};

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    verifyIdToken: vi.fn(async (token: string) => {
      if (!token.startsWith("tok-")) throw Object.assign(new Error("bad"), { code: "auth/argument-error" });
      return { uid: token.slice(4), auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: "phone" } };
    }),
  };
});

describe.skipIf(!hasDb)("delivery attempts and return fee (#468)", () => {
  let dbModule: typeof import("@workspace/db");
  let flagsModule: typeof import("../src/lib/flags");
  let svc: typeof import("../src/lib/orders/apply-transition");
  let ledger: typeof import("../src/lib/ledger");
  let tracking: typeof import("../src/lib/tracking");
  let cash: typeof import("../src/lib/cash");
  let app: import("express").Express;
  const ids = { customer: "", ops: "", courierUser: "", courier: "", zone: "", table: "", shop: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const setConfig = async (values: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(values)) {
      await q("insert into runtime_config (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", [
        key,
        JSON.stringify(value),
      ]);
    }
    flagsModule.flags.reset();
  };

  /** An order on its way to the recipient, carried by our courier. */
  async function inTransit(
    priceMillimes: number,
    opts: { shop?: boolean; payer?: "sender" | "recipient"; codMillimes?: number } = {},
  ) {
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, customer_id, shop_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes, status, courier_id, payer, cod_millimes)
       values ($1, $2, $3, $4, $4, $5, $5, 'small', $6, $7, 'in_transit', $8, $9, $10) returning id`,
      [
        `${run}-${++n}`,
        ids.customer,
        opts.shop ? ids.shop : null,
        ids.zone,
        JSON.stringify(snapshot),
        ids.table,
        priceMillimes,
        ids.courier,
        opts.payer ?? "sender",
        opts.codMillimes ?? 0,
      ],
    );
    await q("insert into order_events (order_id, seq, to_status, actor_role) values ($1, 1, 'in_transit', 'courier')", [
      rows[0].id,
    ]);
    return { id: rows[0].id, version: 0 };
  }
  /** One status change by the courier (or ops), keeping the version up to date. */
  async function step(order: { id: string; version: number }, to: string, role: "courier" | "ops" = "courier") {
    const updated = await svc.applyTransition({
      orderId: order.id,
      expectedVersion: order.version,
      to: to as never,
      actor: { role, userId: role === "courier" ? ids.courierUser : ids.ops },
      ...(to === "failed_attempt" || to === "returned" ? { reason: "recipient_absent" } : {}),
    });
    order.version = updated.version;
    return updated;
  }
  const refusal = async (p: Promise<unknown>) => {
    try {
      await p;
      return null;
    } catch (err) {
      return { status: (err as { status?: number }).status, details: (err as { details?: unknown }).details };
    }
  };
  const journalOf = async (orderId: string) =>
    (
      await q<{ code: string; amount_millimes: string }>(
        `select a.code, e.amount_millimes from ledger_entries e
         join ledger_journals j on j.id = e.journal_id join ledger_accounts a on a.id = e.account_id
         where j.order_id = $1 and j.kind = 'return_fee' order by a.code`,
        [orderId],
      )
    ).rows.map((r) => ({ code: r.code, amount: Number(r.amount_millimes) }));
  /** Every journal of an order: kind, whether it was reversed, and the sum of its entries. */
  const journalsOf = async (orderId: string) =>
    (
      await q<{ kind: string; reversed: boolean; total: string }>(
        `select j.kind,
                exists (select 1 from ledger_journals r where r.reversal_of = j.id) as reversed,
                (select coalesce(sum(e.amount_millimes), 0) from ledger_entries e where e.journal_id = j.id) as total
         from ledger_journals j where j.order_id = $1 order by j.created_at, j.kind`,
        [orderId],
      )
    ).rows.map((r) => ({ kind: r.kind, reversed: r.reversed, total: Number(r.total) }));
  const courierCash = () => ledger.accountBalance(dbModule.db, `cash:courier:${ids.courier}`);
  /** Three failed attempts, then the return. */
  async function exhaustAndReturn(order: { id: string; version: number }) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      await step(order, "failed_attempt");
      if (attempt < 3) await step(order, "in_transit");
    }
    return step(order, "returned");
  }

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    flagsModule = await import("../src/lib/flags");
    svc = await import("../src/lib/orders/apply-transition");
    ledger = await import("../src/lib/ledger");
    tracking = await import("../src/lib/tracking");
    cash = await import("../src/lib/cash");
    app = (await import("../src/app")).default;
    const user = async (s: string, role?: string) => {
      const id = (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${s}`])).rows[0]
        .id;
      if (role) await q("insert into user_roles (user_id, role) values ($1, $2)", [id, role]);
      return id;
    };
    ids.customer = await user("customer", "customer");
    ids.ops = await user("ops", "ops");
    ids.courierUser = await user("courier", "courier");
    ids.courier = (
      await q<{ id: string }>("insert into couriers (name, phone_e164, user_id) values ('Sami Trabelsi', $1, $2) returning id", [
        `+2165${String(Date.now()).slice(-7)}`,
        ids.courierUser,
      ])
    ).rows[0].id;
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run.toLowerCase(),
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
    ids.shop = (await q<{ id: string }>("insert into shops (name) values ($1) returning id", [`${run} shop`])).rows[0].id;
  });

  beforeEach(async () => {
    await q("delete from runtime_config where key in ('courier_cash', 'return_fee_percent')");
    await setConfig({ courier_cash: true });
  });

  afterAll(async () => {
    if (!dbModule) return;
    await q("delete from runtime_config where key in ('courier_cash', 'return_fee_percent')");
    flagsModule.flags.reset();
    // Orders, events and journals are append-only history; the zone just stops being active.
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await dbModule.pool.end();
  });

  it("counts each failed attempt and refuses a 4th try: only `returned` is left", async () => {
    const order = await inTransit(7000);
    for (let attempt = 1; attempt <= 3; attempt++) {
      const failed = await step(order, "failed_attempt");
      expect(failed.deliveryAttempts).toBe(attempt);
      if (attempt < 3) await step(order, "in_transit");
    }
    expect(await refusal(step(order, "in_transit"))).toEqual({
      status: 409,
      details: { reason: "attempts_exhausted", deliveryAttempts: 3, maxDeliveryAttempts: 3 },
    });
    // Ops get the same answer through their route.
    const viaOps = await request(app)
      .post(`/api/v1/ops/orders/${order.id}/status`)
      .set("Authorization", `Bearer tok-${run}-ops`)
      .send({ to: "in_transit", version: order.version, reason: "courier_called" });
    expect(viaOps.status).toBe(409);
    expect(viaOps.body.details).toMatchObject({ reason: "attempts_exhausted", deliveryAttempts: 3 });
    const { rows } = await q("select status, delivery_attempts, return_fee_millimes from orders where id = $1", [order.id]);
    expect(rows[0]).toEqual({ status: "failed_attempt", delivery_attempts: 3, return_fee_millimes: null });

    const returned = await step(order, "returned");
    expect(returned).toMatchObject({ status: "returned", deliveryAttempts: 3, returnFeeMillimes: 3500 });
  });

  it("ops may return earlier with a reason, after any failed attempt; the fee is audited", async () => {
    const order = await inTransit(13_000);
    await step(order, "failed_attempt");
    const returned = await step(order, "returned", "ops");
    expect(returned).toMatchObject({ deliveryAttempts: 1, returnFeeMillimes: 6500 });
    const audit = await q(
      "select action, actor_role, summary from audit_events where entity_id = $1 and action = 'order.return_fee'",
      [order.id],
    );
    expect(audit.rows).toEqual([
      {
        action: "order.return_fee",
        actor_role: "ops",
        summary: { returnFeeMillimes: 6500, percent: 50, priceMillimes: 13_000, deliveryAttempts: 1, ledger: true },
      },
    ]);
  });

  it("rounds the fee up to the next 0.5 TND and follows the return_fee_percent setting", async () => {
    const feeFor = async (price: number) => {
      const order = await inTransit(price);
      await step(order, "failed_attempt");
      return (await step(order, "returned")).returnFeeMillimes;
    };
    expect(await feeFor(7000)).toBe(3500); // the examples of decision #461
    expect(await feeFor(13_000)).toBe(6500);
    expect(await feeFor(7500)).toBe(4000); // 3.75 TND -> 4 TND
    await setConfig({ return_fee_percent: 40 });
    expect(await feeFor(7000)).toBe(3000); // 2.8 TND -> 3 TND
    await setConfig({ return_fee_percent: 0 });
    expect(await feeFor(7000)).toBe(0);
  });

  it("posts a balanced journal: an individual pays the courier in cash, so the courier's close expects it", async () => {
    const before = await ledger.accountBalance(dbModule.db, `cash:courier:${ids.courier}`);
    const order = await inTransit(9000);
    await step(order, "failed_attempt");
    await step(order, "returned");
    const entries = await journalOf(order.id);
    expect(entries).toEqual([
      { code: `cash:courier:${ids.courier}`, amount: 4500 },
      { code: "revenue:return", amount: -4500 },
    ]);
    expect(entries.reduce((sum, e) => sum + e.amount, 0)).toBe(0);
    // The daily cash close expects the courier's cash account balance (#180).
    expect(await ledger.accountBalance(dbModule.db, `cash:courier:${ids.courier}`)).toBe(before + 4500);
  });

  it("a shop owes the fee on its statement; with cash off nothing is posted but the fee is still set", async () => {
    const shopOrder = await inTransit(8000, { shop: true });
    await step(shopOrder, "failed_attempt");
    await step(shopOrder, "returned");
    expect(await journalOf(shopOrder.id)).toEqual([
      { code: `payable:shop:${ids.shop}`, amount: 4000 },
      { code: "revenue:return", amount: -4000 },
    ]);

    await setConfig({ courier_cash: false });
    const order = await inTransit(7000);
    await step(order, "failed_attempt");
    expect((await step(order, "returned")).returnFeeMillimes).toBe(3500);
    expect(await journalOf(order.id)).toEqual([]);
    const audit = await q<{ summary: { ledger: boolean } }>(
      "select summary from audit_events where entity_id = $1 and action = 'order.return_fee'",
      [order.id],
    );
    expect(audit.rows[0].summary.ledger).toBe(false);
  });

  it("the sender's order and the tracking page show the attempt number", async () => {
    const order = await inTransit(7000);
    await step(order, "failed_attempt");
    const mine = await request(app).get(`/api/v1/orders/${order.id}`).set("Authorization", `Bearer tok-${run}-customer`);
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ deliveryAttempts: 1, maxDeliveryAttempts: 3, returnFeeMillimes: null });
    const token = await tracking.issueTrackingToken(dbModule.db, order.id);
    expect(await tracking.trackParcel(token)).toMatchObject({
      status: "failed_attempt",
      deliveryAttempts: 1,
      maxDeliveryAttempts: 3,
    });
    // An unknown order is still a 404, whatever its attempts.
    expect(
      (await request(app).get(`/api/v1/orders/${randomUUID()}`).set("Authorization", `Bearer tok-${run}-customer`)).status,
    ).toBe(404);
  });

  describe("who pays the delivery (#464): ledger entries balance for both payers", () => {
    it("payer = recipient, returned after 3 attempts: only the return fee is posted, the courier holds the fee only", async () => {
      const before = await courierCash();
      const order = await inTransit(9000, { payer: "recipient", codMillimes: 25_000 });
      const returned = await exhaustAndReturn(order);
      expect(returned).toMatchObject({ status: "returned", payer: "recipient", deliveryAttempts: 3, returnFeeMillimes: 4500 });
      // No delivery revenue and no goods value for a parcel that was never delivered.
      expect(await journalsOf(order.id)).toEqual([{ kind: "return_fee", reversed: false, total: 0 }]);
      expect(await journalOf(order.id)).toEqual([
        { code: `cash:courier:${ids.courier}`, amount: 4500 },
        { code: "revenue:return", amount: -4500 },
      ]);
      expect(await courierCash()).toBe(before + 4500);
    });

    it("payer = sender, fee paid at pickup, then returned: the fee stays (no refund) and the return fee comes on top", async () => {
      const before = await courierCash();
      const order = await inTransit(7000, { payer: "sender" });
      await cash.recordPickupFee(order.id, { userId: ids.courierUser, role: "courier" }, { courierId: ids.courier });
      order.version = (await q<{ version: number }>("select version from orders where id = $1", [order.id])).rows[0].version;
      const afterPickup = await journalsOf(order.id);
      expect(afterPickup).toEqual([{ kind: "fee_collected", reversed: false, total: 0 }]);

      await exhaustAndReturn(order);
      // The fee_collected journal is untouched (not reversed), return_fee is posted on top; both balance.
      expect(await journalsOf(order.id)).toEqual([
        { kind: "fee_collected", reversed: false, total: 0 },
        { kind: "return_fee", reversed: false, total: 0 },
      ]);
      // The same courier picked up and handed back: price + fee.
      expect(await courierCash()).toBe(before + 7000 + 3500);
    });
  });

  describe("the amount to collect at hand-back (#468 review)", () => {
    it("the courier's job and the console show it while in failed_attempt, for an individual sender only", async () => {
      const individual = await inTransit(7000);
      await step(individual, "failed_attempt");
      const shopOrder = await inTransit(7000, { shop: true });
      await step(shopOrder, "failed_attempt");
      const delivering = await inTransit(7000);

      const jobs = await request(app).get("/api/v1/courier/jobs").set("Authorization", `Bearer tok-${run}-courier`);
      expect(jobs.status).toBe(200);
      const job = (id: string) => jobs.body.items.find((j: { id: string }) => j.id === id);
      expect(job(individual.id)).toMatchObject({ deliveryAttempts: 1, collectAtReturnMillimes: 3500 });
      expect(job(shopOrder.id)).toMatchObject({ collectAtReturnMillimes: 0 }); // on the shop's statement
      expect(job(delivering.id)).toMatchObject({ collectAtReturnMillimes: 0 });

      const ops = await request(app)
        .get("/api/v1/ops/orders?status=failed_attempt&limit=100")
        .set("Authorization", `Bearer tok-${run}-ops`);
      expect(ops.status).toBe(200);
      expect(ops.body.items.find((o: { id: string }) => o.id === individual.id)).toMatchObject({ collectAtReturnMillimes: 3500 });

      // It follows the setting, and once returned it is the fee that was set.
      await setConfig({ return_fee_percent: 40 });
      const again = await request(app).get("/api/v1/courier/jobs").set("Authorization", `Bearer tok-${run}-courier`);
      expect(again.body.items.find((j: { id: string }) => j.id === individual.id)).toMatchObject({
        collectAtReturnMillimes: 3000,
      });
      expect((await step(individual, "returned")).returnFeeMillimes).toBe(3000);
    });
  });
});
