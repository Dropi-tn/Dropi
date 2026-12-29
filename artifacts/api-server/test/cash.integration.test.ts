import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Pilot cash on delivery (#169) on the real app and a migrated throwaway Postgres.
// Only Firebase token verification is faked. Never point at production. Orders are
// append-only history and stay; the zone is deactivated and the flag removed afterwards.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `ch${Date.now()}`;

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

const snapshot = JSON.stringify({ governorate: "Tunis", landmark: "L", recipientName: "R", recipientPhoneE164: "+21620000003" });
type Who = "ops" | "admin" | "support" | "sender1" | "sender2";

describe.skipIf(!hasDb)("pilot cash on delivery (#169)", () => {
  let dbModule: typeof import("@workspace/db");
  let flagsModule: typeof import("../src/lib/flags");
  let app: import("express").Express;
  const userId: Partial<Record<Who, string>> = {};
  const ids = { zone: "", table: "", courierA: "", courierB: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const as = (who: Who) => `Bearer tok-${run}-${who}`;
  const setCash = async (on: boolean) => {
    await q("delete from runtime_config where key = 'pilot_cash'");
    await q("insert into runtime_config (key, value) values ('pilot_cash', $1)", [JSON.stringify(on)]);
    flagsModule.flags.reset();
  };
  const order = async (opts: {
    sender: Who;
    courier: string;
    status?: string;
    price?: number;
    cod?: number;
    payer?: "sender" | "recipient";
  }) => {
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, status, customer_id, courier_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes, cod_millimes, payer)
       values ($1, $2, $3, $4, $5, $5, $6, $6, 'small', $7, $8, $9, $10) returning id`,
      [
        `${run.toUpperCase()}-${++n}`,
        opts.status ?? "delivered",
        userId[opts.sender],
        opts.courier,
        ids.zone,
        snapshot,
        ids.table,
        opts.price ?? 7000,
        opts.cod ?? 50_000,
        opts.payer ?? "sender",
      ],
    );
    return rows[0].id;
  };
  const collect = (id: string, body: object, who: Who = "ops") =>
    request(app).post(`/api/v1/ops/orders/${id}/cash-collection`).set("Authorization", as(who)).send(body);
  const remit = (id: string, reference: string, who: Who = "ops") =>
    request(app).post(`/api/v1/ops/orders/${id}/cash-remittance`).set("Authorization", as(who)).send({ reference });
  const tunisToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tunis" }).format(new Date());
  const report = (date = tunisToday(), who: Who = "ops") =>
    request(app).get(`/api/v1/ops/cash-report?date=${date}`).set("Authorization", as(who));

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    flagsModule = await import("../src/lib/flags");
    app = (await import("../src/app")).default;
    for (const who of ["ops", "admin", "support", "sender1", "sender2"] as const) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${who}`]);
      userId[who] = rows[0].id;
      if (["ops", "admin", "support"].includes(who))
        await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, who]);
    }
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run,
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
    const courier = async (name: string, i: number) =>
      (
        await q<{ id: string }>("insert into couriers (name, phone_e164) values ($1, $2) returning id", [
          `${run} ${name}`,
          `+2165${String(Date.now()).slice(-6)}${i}`,
        ])
      ).rows[0].id;
    ids.courierA = await courier("Amine", 1);
    ids.courierB = await courier("Bilel", 2);
    await setCash(true);
  });

  afterAll(async () => {
    await q("delete from runtime_config where key = 'pilot_cash'");
    flagsModule?.flags.reset();
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await dbModule?.pool.end();
  });

  it("records a collection, a corrected collection with a reason, then the remittance, each audited", async () => {
    const id = await order({ sender: "sender1", courier: ids.courierA, price: 7000, cod: 50_000 });
    const first = await collect(id, { amountMillimes: 49_000 });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      cashCollectedMillimes: 49_000,
      feeMillimes: 7000,
      dueToSenderMillimes: 42_000,
      remittedAt: null,
    });

    expect((await collect(id, { amountMillimes: 50_000 })).body).toMatchObject({ details: { invalid: ["reason"] } });
    const fixed = await collect(id, { amountMillimes: 50_000, reason: "courier_miscounted" }, "admin");
    expect(fixed.body).toMatchObject({ cashCollectedMillimes: 50_000, dueToSenderMillimes: 43_000 });
    expect(fixed.body.collectedAt).toBe(first.body.collectedAt); // the day of collection does not move

    const paid = await remit(id, "VIR-2026-12-11/001");
    expect(paid.body).toMatchObject({ remittanceRef: "VIR-2026-12-11/001" });
    // Once the sender is paid, nothing changes any more.
    expect((await collect(id, { amountMillimes: 1, reason: "late_fix" })).body).toMatchObject({
      code: "conflict",
      details: { reason: "already_remitted" },
    });
    expect((await remit(id, "VIR-again")).body).toMatchObject({ details: { reason: "already_remitted" } });

    const audit = await q<{ action: string; actor_role: string; summary: Record<string, unknown> }>(
      "select action, actor_role, summary from audit_events where entity_id = $1 order by occurred_at, id",
      [id],
    );
    expect(audit.rows).toEqual([
      { action: "order.cash_collected", actor_role: "ops", summary: { amountMillimes: 49_000, codMillimes: 50_000 } },
      {
        action: "order.cash_corrected",
        actor_role: "admin",
        summary: { amountMillimes: 50_000, codMillimes: 50_000, previousMillimes: 49_000, reason: "courier_miscounted" },
      },
      { action: "order.cash_remitted", actor_role: "ops", summary: { reference: "VIR-2026-12-11/001", dueMillimes: 43_000 } },
    ]);
  });

  it("refuses undelivered orders, remittance before collection, bad input and unknown orders", async () => {
    const pending = await order({ sender: "sender1", courier: ids.courierA, status: "in_transit" });
    expect((await collect(pending, { amountMillimes: 1000 })).body).toMatchObject({ details: { reason: "not_delivered" } });
    const delivered = await order({ sender: "sender1", courier: ids.courierA });
    expect((await remit(delivered, "VIR-1")).body).toMatchObject({ details: { reason: "not_collected" } });
    expect((await collect(delivered, { amountMillimes: -1 })).status).toBe(400);
    expect((await remit(delivered, "has space")).status).toBe(400);
    expect((await collect(randomUUID(), { amountMillimes: 1 })).status).toBe(404);
    expect((await collect("nope", { amountMillimes: 1 })).status).toBe(404);
    expect((await collect(delivered, { amountMillimes: 1 }, "support")).status).toBe(403);
  });

  it("reports the day per courier and per sender; totals equal the recorded collections", async () => {
    const before = (await report()).body;
    const plan = [
      { sender: "sender1" as const, courier: ids.courierA, price: 7000, collected: 30_000, remit: true },
      { sender: "sender1" as const, courier: ids.courierB, price: 8000, collected: 20_000, remit: false },
      { sender: "sender2" as const, courier: ids.courierB, price: 7000, collected: 5000, remit: false }, // sender owes 2 TND
    ];
    for (const p of plan) {
      const id = await order({ sender: p.sender, courier: p.courier, price: p.price });
      expect((await collect(id, { amountMillimes: p.collected })).status).toBe(200);
      if (p.remit) expect((await remit(id, `VIR-${run}`)).status).toBe(200);
    }
    const res = await report();
    expect(res.status).toBe(200);
    const sum = (k: string) => res.body.bySender.reduce((t: number, s: Record<string, number>) => t + s[k]!, 0);
    expect(res.body.totals.collectedMillimes).toBe(sum("collectedMillimes"));
    expect(res.body.totals.collectedMillimes).toBe(
      res.body.byCourier.reduce((t: number, c: { collectedMillimes: number }) => t + c.collectedMillimes, 0),
    );
    // What this test added shows up exactly.
    expect(res.body.totals.collectedMillimes - before.totals.collectedMillimes).toBe(55_000);
    expect(res.body.totals.feeMillimes - before.totals.feeMillimes).toBe(22_000);
    const s2 = res.body.bySender.find((s: { customerId: string }) => s.customerId === userId.sender2);
    expect(s2).toMatchObject({ orders: 1, collectedMillimes: 5000, feeMillimes: 7000, dueMillimes: -2000, remittedMillimes: 0 });
    const bilel = res.body.byCourier.find((c: { courierId: string }) => c.courierId === ids.courierB);
    expect(bilel).toMatchObject({ courierName: `${run} Bilel`, orders: 2, collectedMillimes: 25_000 });

    // Another day is empty; a malformed or impossible date is refused.
    expect((await report("2020-01-01")).body.totals).toEqual({
      orders: 0,
      collectedMillimes: 0,
      feeMillimes: 0,
      dueMillimes: 0,
      remittedMillimes: 0,
    });
    expect((await report("2026-02-30")).status).toBe(400);
    expect((await report("yesterday")).status).toBe(400);
  });

  it("lists the COD orders delivered on a Tunis day with their cash state, for the console (#449)", async () => {
    const delivered = async (at: Date, cod = 50_000) => {
      const id = await order({ sender: "sender2", courier: ids.courierB, cod });
      // A booking first (the first event has no previous status), then the delivery.
      await q(
        "insert into order_events (order_id, seq, from_status, to_status, actor_role, at) values ($1, 1, null, 'booked', 'customer', $2)",
        [id, new Date(at.getTime() - 3_600_000)],
      );
      await q(
        "insert into order_events (order_id, seq, from_status, to_status, actor_role, at) values ($1, 2, 'in_transit', 'delivered', 'ops', $2)",
        [id, at],
      );
      return id;
    };
    const day = "2026-03-10";
    const toRecord = await delivered(new Date("2026-03-10T08:00:00+01:00"));
    const recorded = await delivered(new Date("2026-03-10T23:30:00+01:00"));
    const nextDay = await delivered(new Date("2026-03-11T00:10:00+01:00")); // after midnight in Tunis
    const prepaid = await delivered(new Date("2026-03-10T09:00:00+01:00"), 0);
    expect((await collect(recorded, { amountMillimes: 50_000 })).status).toBe(200);

    const list = (date: string, who: Who = "ops") =>
      request(app).get(`/api/v1/ops/cash/orders?date=${date}`).set("Authorization", as(who));
    const res = await list(day);
    expect(res.status).toBe(200);
    const mine = res.body.items.filter((i: { courierId: string }) => i.courierId === ids.courierB);
    expect(mine.map((i: { order: { orderId: string } }) => i.order.orderId)).toEqual([toRecord, recorded]);
    expect(mine[0]).toMatchObject({ courierName: `${run} Bilel`, order: { codMillimes: 50_000, cashCollectedMillimes: null } });
    expect(mine[1].order).toMatchObject({ cashCollectedMillimes: 50_000, dueToSenderMillimes: 43_000 });
    expect(JSON.stringify(res.body)).not.toContain(nextDay);
    expect(JSON.stringify(res.body)).not.toContain(prepaid);

    expect((await list("2026-02-30")).status).toBe(400);
    expect((await list(day, "support")).status).toBe(403);
  });

  it("is off unless the pilot_cash setting is on (503), and caps cash on delivery at booking", async () => {
    await setCash(false);
    const id = await order({ sender: "sender1", courier: ids.courierA });
    expect((await collect(id, { amountMillimes: 1000 })).body).toMatchObject({ details: { reason: "cash_disabled" } });
    expect((await report()).status).toBe(503);
    expect((await request(app).get(`/api/v1/ops/cash/orders?date=${tunisToday()}`).set("Authorization", as("ops"))).status).toBe(
      503,
    );
    await setCash(true);
    expect((await request(app).get("/api/v1/config")).body).toMatchObject({ maxCodMillimes: 500_000 });
  });

  describe("who pays (ADR 0025, #464)", () => {
    const pickupFee = (id: string, who: Who = "ops") =>
      request(app).post(`/api/v1/ops/orders/${id}/pickup-fee`).set("Authorization", as(who)).send({});

    it("recipient pays: one amount at delivery (goods + fee), the fee is kept from it", async () => {
      const id = await order({ sender: "sender1", courier: ids.courierA, price: 7000, cod: 20_000, payer: "recipient" });
      const res = await collect(id, { amountMillimes: 27_000 });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        payer: "recipient",
        amountDueMillimes: 27_000,
        pickupFeeMillimes: 0,
        pickupFeeCollectedAt: null,
        dueToSenderMillimes: 20_000,
      });
      expect((await pickupFee(id)).body.details).toEqual({ reason: "recipient_pays" });
    });

    it("recipient pays with no goods value: the fee is still cash to collect at delivery", async () => {
      const id = await order({ sender: "sender1", courier: ids.courierA, price: 7000, cod: 0, payer: "recipient" });
      const res = await collect(id, { amountMillimes: 7000 });
      expect(res.body).toMatchObject({ amountDueMillimes: 7000, dueToSenderMillimes: 0 });
    });

    it("sender pays at pickup: recorded once, then the whole delivery cash is the sender's", async () => {
      const id = await order({ sender: "sender2", courier: ids.courierB, status: "picked_up", price: 8000, cod: 30_000 });
      const first = await pickupFee(id);
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ payer: "sender", pickupFeeMillimes: 8000, amountDueMillimes: 30_000 });
      expect(first.body.pickupFeeCollectedAt).toEqual(expect.any(String));
      const again = await pickupFee(id, "admin");
      expect(again.body.pickupFeeCollectedAt).toBe(first.body.pickupFeeCollectedAt);
      const audit = await q("select action, summary from audit_events where entity_id = $1 and action = 'order.fee_collected'", [
        id,
      ]);
      expect(audit.rows).toEqual([{ action: "order.fee_collected", summary: { amountMillimes: 8000 } }]);
      await q("update orders set status = 'delivered' where id = $1", [id]);
      const delivered = await collect(id, { amountMillimes: 30_000 });
      expect(delivered.body).toMatchObject({ dueToSenderMillimes: 30_000 });
    });

    it("sender pays but the fee was not collected at pickup: it is kept from the delivery cash, as before", async () => {
      const id = await order({ sender: "sender2", courier: ids.courierB, price: 7000, cod: 30_000 });
      expect((await collect(id, { amountMillimes: 30_000 })).body).toMatchObject({ dueToSenderMillimes: 23_000 });
      // Too late to record a pickup fee: it was taken from the delivery cash.
      expect((await pickupFee(id)).body.details).toEqual({ reason: "cash_already_recorded" });
    });

    it("an order booked before the payer choice keeps the old rule: no pickup fee, taken from the delivery cash", async () => {
      const id = await order({ sender: "sender2", courier: ids.courierB, status: "picked_up", price: 7000, cod: 30_000 });
      await q("update orders set legacy_fee_rule = true where id = $1", [id]);
      const refused = await pickupFee(id);
      expect(refused.status).toBe(409);
      expect(refused.body.details).toEqual({ reason: "fee_at_delivery" });
      await q("update orders set status = 'delivered' where id = $1", [id]);
      expect((await collect(id, { amountMillimes: 30_000 })).body).toMatchObject({
        payer: "sender",
        pickupFeeMillimes: 0,
        amountDueMillimes: 30_000,
        dueToSenderMillimes: 23_000,
      });
    });

    it("refuses a pickup fee before the parcel was handed over, and for staff without the cash roles", async () => {
      const id = await order({ sender: "sender1", courier: ids.courierA, status: "booked", cod: 0 });
      expect((await pickupFee(id)).body.details).toEqual({ reason: "not_picked_up" });
      // Assigned can still be cancelled or unassigned: no fee before pickup.
      const assigned = await order({ sender: "sender1", courier: ids.courierA, status: "assigned", cod: 0 });
      expect((await pickupFee(assigned)).body.details).toEqual({ reason: "not_picked_up" });
      expect((await pickupFee(id, "support")).status).toBe(403);
      expect((await pickupFee(randomUUID())).status).toBe(404);
    });

    it("counts a fee paid at pickup in the daily report, even with no delivery yet", async () => {
      const before = (await report()).body;
      const courierBefore = before.byCourier.find((c: { courierId: string }) => c.courierId === ids.courierB);
      const id = await order({ sender: "sender2", courier: ids.courierB, status: "picked_up", price: 6000, cod: 0 });
      expect((await pickupFee(id)).status).toBe(200);
      const after = (await report()).body;
      const courierAfter = after.byCourier.find((c: { courierId: string }) => c.courierId === ids.courierB);
      expect(courierAfter.collectedMillimes - (courierBefore?.collectedMillimes ?? 0)).toBe(6000);
      expect(after.totals.collectedMillimes - before.totals.collectedMillimes).toBe(6000);
      expect(after.totals.feeMillimes - before.totals.feeMillimes).toBe(6000);
      expect(after.totals.dueMillimes).toBe(before.totals.dueMillimes); // nothing owed to the sender
    });

    it("reverses a fee recorded by mistake, with a reason, audited; never once the sender is paid", async () => {
      const reverse = (id: string, body: object, who: Who = "ops") =>
        request(app).post(`/api/v1/ops/orders/${id}/pickup-fee/reversal`).set("Authorization", as(who)).send(body);
      const id = await order({ sender: "sender1", courier: ids.courierA, status: "delivered", price: 7000, cod: 30_000 });
      expect((await reverse(id, { reason: "recorded_by_mistake" })).body.details).toEqual({ reason: "no_pickup_fee" });
      await pickupFee(id);
      expect((await reverse(id, {})).status).toBe(400);
      const res = await reverse(id, { reason: "recorded_by_mistake" }, "admin");
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ pickupFeeCollectedAt: null });
      const audit = await q("select summary from audit_events where entity_id = $1 and action = 'order.fee_reversed'", [id]);
      expect(audit.rows).toEqual([{ summary: { amountMillimes: 7000, reason: "recorded_by_mistake" } }]);
      // Now the fee is taken from the delivery cash again.
      expect((await collect(id, { amountMillimes: 30_000 })).body).toMatchObject({ dueToSenderMillimes: 23_000 });
      // Once the sender was paid, the fee can't be reversed any more.
      const paid = await order({ sender: "sender1", courier: ids.courierA, status: "picked_up", price: 7000, cod: 30_000 });
      await pickupFee(paid);
      await q("update orders set status = 'delivered' where id = $1", [paid]);
      await collect(paid, { amountMillimes: 30_000 });
      await remit(paid, "VIR-REV-1");
      expect((await reverse(paid, { reason: "x" })).body.details).toEqual({ reason: "already_remitted" });
      expect((await reverse(id, { reason: "x" }, "support")).status).toBe(403);
    });
  });
});
