import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Anomaly report (#108) on the real app and a migrated throwaway Postgres: seeded
// fraud cases must be listed, honest controls must not. Only Firebase token
// verification is faked. Never point at production. Events are dated March 2019,
// a period no other test writes in; orders stay (history), the zone is deactivated.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `an${Date.now()}`;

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

type Who = "ops" | "admin" | "sender";
type Item = {
  type: string;
  courierId: string | null;
  orderId: string | null;
  count: number | null;
  amountMillimes: number | null;
};

describe.skipIf(!hasDb)("anomaly report (#108)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  const userId: Partial<Record<Who, string>> = {};
  const ids = { zone: "", table: "", cheat: "", honest: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const as = (who: Who) => `Bearer tok-${run}-${who}`;
  const report = (from: string, to: string, who: Who = "ops") =>
    request(app).get("/api/v1/ops/anomalies").query({ from, to }).set("Authorization", as(who));

  /** An order of `courier` whose history goes booked → … → each status in `path`, the last steps at `at`. */
  const order = async (opts: {
    courier: string;
    path: string[];
    at: string;
    cod?: number;
    collected?: { millimes: number; at: string };
    payer?: "sender" | "recipient";
    feeAt?: string;
  }) => {
    const status = opts.path.at(-1) ?? "booked";
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, status, customer_id, courier_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes, cod_millimes, cash_collected_millimes, cash_collected_at, cash_collected_by, payer, fee_collected_at)
       values ($1, $2, $3, $4, $5, $5, $6, $6, 'small', $7, 7000, $8, $9, $10, $11, $12, $13) returning id`,
      [
        `${run.toUpperCase()}-${++n}`,
        status,
        userId.sender,
        opts.courier,
        ids.zone,
        JSON.stringify({ governorate: "Tunis", landmark: "L", recipientName: "R", recipientPhoneE164: "+21620000003" }),
        ids.table,
        opts.cod ?? 0,
        opts.collected?.millimes ?? null,
        opts.collected?.at ?? null,
        opts.collected ? userId.ops : null,
        opts.payer ?? "sender",
        opts.feeAt ?? null,
      ],
    );
    const id = rows[0].id;
    const steps = ["booked", ...opts.path];
    for (let i = 0; i < steps.length; i++) {
      await q(
        "insert into order_events (order_id, seq, from_status, to_status, actor_role, at) values ($1, $2, $3, $4, $5, $6)",
        [
          id,
          i + 1,
          i === 0 ? null : steps[i - 1],
          steps[i],
          i === 0 ? "customer" : "courier",
          i === 0 ? "2019-03-01T08:00:00Z" : opts.at,
        ],
      );
    }
    return id;
  };
  const courier = async (name: string, i: number) =>
    (
      await q<{ id: string }>("insert into couriers (name, phone_e164) values ($1, $2) returning id", [
        `${run} ${name}`,
        `+2165${String(Date.now()).slice(-6)}${i}`,
      ])
    ).rows[0].id;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    for (const who of ["ops", "admin", "sender"] as const) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${who}`]);
      userId[who] = rows[0].id;
      if (who !== "sender") await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, who]);
    }
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run,
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
    ids.cheat = await courier("Cheat", 1);
    ids.honest = await courier("Honest", 2);
  });

  afterAll(async () => {
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await dbModule?.pool.end();
  });

  it("lists the seeded fraud cases and nothing for honest work", async () => {
    const day = "2019-03-05T10:00:00Z";
    const toDeliver = ["assigned", "picked_up", "in_transit"];
    // Courier "Cheat": 3 failed attempts against 1 delivery (75 %), one order failed twice.
    const twice = await order({
      courier: ids.cheat,
      path: [...toDeliver, "failed_attempt", "in_transit", "failed_attempt"],
      at: day,
    });
    await order({ courier: ids.cheat, path: [...toDeliver, "failed_attempt"], at: day });
    // Delivered with 50 DT to collect, 45 recorded: a shortfall of 5 DT.
    const short = await order({
      courier: ids.cheat,
      path: [...toDeliver, "delivered"],
      at: day,
      cod: 50_000,
      collected: { millimes: 45_000, at: day },
    });
    // Delivered with 30 DT to collect, nothing recorded since.
    const missing = await order({
      courier: ids.cheat,
      path: [...toDeliver, "delivered"],
      at: "2019-03-06T10:00:00Z",
      cod: 30_000,
    });

    // Courier "Honest": 10 deliveries (cash recorded in full) and 3 failed attempts on different orders (23 %).
    for (let i = 0; i < 10; i++) {
      await order({
        courier: ids.honest,
        path: [...toDeliver, "delivered"],
        at: day,
        cod: 20_000,
        collected: { millimes: 20_000, at: day },
      });
    }
    for (let i = 0; i < 3; i++) await order({ courier: ids.honest, path: [...toDeliver, "failed_attempt"], at: day });
    // No goods value: the sender paid the fee at pickup (ADR 0025).
    await order({ courier: ids.honest, path: [...toDeliver, "delivered"], at: day, feeAt: day });

    const res = await report("2019-03-01", "2019-03-10");
    expect(res.status).toBe(200);
    expect(res.body.thresholds).toEqual({
      orderFailedAttempts: 2,
      courierFailedAttempts: 3,
      courierFailurePercent: 30,
      uncollectedAfterHours: 24,
    });
    const ours = (res.body.items as Item[]).filter((i) => i.courierId === ids.cheat || i.courierId === ids.honest);
    expect(
      ours.map(({ type, courierId, orderId, count, amountMillimes }) => ({ type, courierId, orderId, count, amountMillimes })),
    ).toEqual([
      { type: "cash_shortfall", courierId: ids.cheat, orderId: short, count: null, amountMillimes: 5_000 },
      { type: "cash_not_collected", courierId: ids.cheat, orderId: missing, count: null, amountMillimes: 30_000 },
      { type: "courier_failure_rate", courierId: ids.cheat, orderId: null, count: 3, amountMillimes: null },
      { type: "repeated_failed_attempts", courierId: ids.cheat, orderId: twice, count: 2, amountMillimes: null },
    ]);
  });

  it("compares with the one amount due and flags an unpaid pickup fee (ADR 0025, #464)", async () => {
    const day = "2019-04-05T10:00:00Z";
    const path = ["assigned", "picked_up", "in_transit", "delivered"];
    const c = await courier("Payer", 3);
    // Recipient pays: goods 20 + fee 7 = 27 due, 20 recorded: 7 missing.
    const short = await order({
      courier: c,
      path,
      at: day,
      cod: 20_000,
      payer: "recipient",
      collected: { millimes: 20_000, at: day },
    });
    // Recipient pays, no goods: 7 due at delivery, nothing recorded a day later.
    const unpaid = await order({ courier: c, path, at: day, payer: "recipient" });
    // Sender pays, no goods, no fee recorded at pickup: nobody paid the 7.
    const noFee = await order({ courier: c, path, at: day });
    // Sender pays, goods 50 > fee 7, returned with no fee recorded: no delivery cash can pay it.
    const returned = await order({
      courier: c,
      path: ["assigned", "picked_up", "in_transit", "failed_attempt", "returned"],
      at: day,
      cod: 50_000,
    });
    // Sender pays, goods 50 > fee 7, delivered: the fee is taken from the delivery cash, nothing to flag.
    await order({ courier: c, path, at: day, cod: 50_000, collected: { millimes: 50_000, at: day } });
    // Sender pays at pickup, recorded: nothing to flag.
    await order({ courier: c, path, at: day, feeAt: day });
    // Booked before the payer choice (#465): the old rule, no pickup fee expected, nothing to flag.
    const legacy = await order({ courier: c, path, at: day });
    await q("update orders set legacy_fee_rule = true where id = $1", [legacy]);
    const res = await report("2019-04-01", "2019-04-10");
    const ours = (res.body.items as Item[]).filter((i) => i.courierId === c);
    expect(ours.map(({ type, orderId, amountMillimes }) => ({ type, orderId, amountMillimes }))).toEqual(
      expect.arrayContaining([
        { type: "cash_shortfall", orderId: short, amountMillimes: 7000 },
        { type: "cash_not_collected", orderId: unpaid, amountMillimes: 7000 },
        { type: "cash_not_collected", orderId: noFee, amountMillimes: 7000 },
        { type: "cash_not_collected", orderId: returned, amountMillimes: 7000 },
      ]),
    );
    expect(ours).toHaveLength(4);
  });

  it("counts Tunis days, not UTC days", async () => {
    const edge = await courier("Edge", 3);
    // 23:30 on Mar 20 in Tunis is 22:30 UTC; 00:30 on Mar 21 in Tunis is still Mar 20 in UTC.
    const inside = await order({
      courier: edge,
      path: ["assigned", "picked_up", "in_transit", "delivered"],
      at: "2019-03-20T22:30:00Z",
      cod: 10_000,
      collected: { millimes: 9_000, at: "2019-03-20T22:30:00Z" },
    });
    const outside = await order({
      courier: edge,
      path: ["assigned", "picked_up", "in_transit", "delivered"],
      at: "2019-03-20T23:30:00Z",
      cod: 10_000,
      collected: { millimes: 9_000, at: "2019-03-20T23:30:00Z" },
    });
    const of = async (from: string, to: string) =>
      ((await report(from, to)).body.items as Item[])
        .filter((i) => i.courierId === edge && i.type === "cash_shortfall")
        .map((i) => i.orderId);
    expect(await of("2019-03-20", "2019-03-20")).toEqual([inside]);
    expect(await of("2019-03-21", "2019-03-21")).toEqual([outside]);
  });

  it("is for ops and admin only, and checks the period", async () => {
    expect((await report("2019-03-01", "2019-03-02", "admin")).status).toBe(200);
    expect((await report("2019-03-01", "2019-03-02", "sender")).status).toBe(403);
    for (const [from, to] of [
      ["2019-03-05", "2019-03-04"],
      ["2019-03-01", "2019-04-02"],
      ["2019-02-30", "2019-03-01"],
      ["yesterday", "2019-03-01"],
    ]) {
      const res = await report(from, to);
      expect(res.status, `${from}..${to}`).toBe(400);
    }
  });
});
