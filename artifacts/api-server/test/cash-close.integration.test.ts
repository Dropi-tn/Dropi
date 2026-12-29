import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Cash in the ledger and daily closes (#180, E2) on the real app and a migrated throwaway
// Postgres. Only Firebase token verification is faked. Never point at production. Ledger
// rows are append-only, so every run uses its own couriers, senders and orders.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `cc${Date.now()}`;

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
type Who = "courier" | "rival" | "ops" | "ops2" | "sender" | "shopOwner";

describe.skipIf(!hasDb)("cash in the ledger and daily closes (#180)", () => {
  let dbModule: typeof import("@workspace/db");
  let flagsModule: typeof import("../src/lib/flags");
  let ledger: typeof import("../src/lib/ledger");
  let closes: typeof import("../src/lib/cash/closes");
  let app: import("express").Express;
  const userId: Partial<Record<Who, string>> = {};
  const ids = { zone: "", table: "", courier: "", rival: "", shop: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const as = (who: Who) => `Bearer tok-${run}-${who}`;
  const setFlag = async (key: string, on: boolean) => {
    await q("delete from runtime_config where key = $1", [key]);
    await q("insert into runtime_config (key, value) values ($1, $2)", [key, JSON.stringify(on)]);
    flagsModule.flags.reset();
  };
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tunis" }).format(new Date());
  const order = async (opts: { courier: string; status?: string; cod?: number; shop?: boolean }) => {
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, status, customer_id, shop_id, courier_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes, cod_millimes)
       values ($1, $2, $3, $4, $5, $6, $6, $7, $7, 'small', $8, 7000, $9) returning id`,
      [
        `${run.toUpperCase()}-${++n}`,
        opts.status ?? "delivered",
        opts.shop ? userId.shopOwner : userId.sender,
        opts.shop ? ids.shop : null,
        opts.courier,
        ids.zone,
        snapshot,
        ids.table,
        opts.cod ?? 50_000,
      ],
    );
    return rows[0].id;
  };
  const courierCollect = (id: string, amountMillimes: number, who: Who = "courier", key = randomUUID()) =>
    request(app)
      .post(`/api/v1/courier/jobs/${id}/cash-collection`)
      .set("Authorization", as(who))
      .set("Idempotency-Key", key)
      .send({ amountMillimes });
  const opsCollect = (id: string, body: object) =>
    request(app).post(`/api/v1/ops/orders/${id}/cash-collection`).set("Authorization", as("ops")).send(body);
  const courierDeclare = (countedMillimes: number, who: Who = "courier") =>
    request(app)
      .post("/api/v1/courier/cash/close")
      .set("Authorization", as(who))
      .set("Idempotency-Key", randomUUID())
      .send({ countedMillimes });
  const opsClose = (step: "declaration" | "confirmation", courier: string, countedMillimes: number, who: Who, date = today()) =>
    request(app)
      .post(`/api/v1/ops/cash/closes/${courier}/${date}/${step}`)
      .set("Authorization", as(who))
      .send({ countedMillimes });
  const balance = (code: string) => ledger.accountBalance(dbModule.db, code);
  const journals = async (orderId: string) =>
    (
      await q<{ kind: string; reversal_of: string | null }>(
        "select kind, reversal_of from ledger_journals where order_id = $1 order by id",
        [orderId],
      )
    ).rows;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    flagsModule = await import("../src/lib/flags");
    ledger = await import("../src/lib/ledger");
    closes = await import("../src/lib/cash/closes");
    app = (await import("../src/app")).default;
    const roles: Record<Who, string | null> = {
      courier: "courier",
      rival: "courier",
      ops: "ops",
      ops2: "admin",
      sender: null,
      shopOwner: null,
    };
    for (const who of Object.keys(roles) as Who[]) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${who}`]);
      userId[who] = rows[0].id;
      if (roles[who]) await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, roles[who]]);
    }
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run,
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
    ids.shop = (await q<{ id: string }>("insert into shops (name) values ($1) returning id", [`${run} shop`])).rows[0].id;
    let i = 0;
    for (const who of ["courier", "rival"] as const) {
      ids[who] = (
        await q<{ id: string }>("insert into couriers (name, phone_e164, user_id) values ($1, $2, $3) returning id", [
          `${run} ${who}`,
          `+2165${String(Date.now()).slice(-6)}${++i}`,
          userId[who],
        ])
      ).rows[0].id;
    }
    await setFlag("pilot_cash", true);
    await setFlag("courier_cash", true);
  });

  afterAll(async () => {
    await q("delete from runtime_config where key in ('pilot_cash', 'courier_cash')");
    flagsModule?.flags.reset();
    if (ids.zone) {
      await q("update zones set active = false where id = $1", [ids.zone]);
      await q("update couriers set active = false where id = any($1)", [[ids.courier, ids.rival]]);
    }
    await dbModule?.pool.end();
  });

  it("is closed (503) while the courier_cash setting is off", async () => {
    await setFlag("courier_cash", false);
    try {
      const id = await order({ courier: ids.courier });
      expect((await courierCollect(id, 50_000)).status).toBe(503);
      expect((await courierDeclare(0)).body.details).toEqual({ reason: "cash_disabled" });
      expect((await request(app).get(`/api/v1/ops/cash/closes?date=${today()}`).set("Authorization", as("ops"))).status).toBe(
        503,
      );
      // The pilot path still works and posts nothing to the ledger.
      expect((await opsCollect(id, { amountMillimes: 50_000 })).status).toBe(200);
      expect(await journals(id)).toEqual([]);
    } finally {
      await setFlag("courier_cash", true);
    }
  });

  it("lets the courier record their own collection once, posting a balanced journal", async () => {
    const id = await order({ courier: ids.courier });
    const before = await balance(`payable:sender:${userId.sender}`);
    const first = await courierCollect(id, 50_000);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ cashCollectedMillimes: 50_000, feeMillimes: 7000, dueToSenderMillimes: 43_000 });
    expect(await journals(id)).toEqual([{ kind: "cod_collected", reversal_of: null }]);
    expect((await balance(`payable:sender:${userId.sender}`)) - before).toBe(-43_000);

    // The same amount again (a new request, e.g. after a lost answer) changes nothing.
    expect((await courierCollect(id, 50_000)).status).toBe(200);
    expect(await journals(id)).toHaveLength(1);
    // Another amount is for ops to correct.
    const other = await courierCollect(id, 40_000);
    expect(other.status).toBe(409);
    expect(other.body.details).toEqual({ reason: "already_recorded" });

    const [audit] = (
      await q<{ actor_role: string }>(
        "select actor_role from audit_events where entity_id = $1 and action = 'order.cash_collected'",
        [id],
      )
    ).rows;
    expect(audit.actor_role).toBe("courier");
  });

  it("refuses another courier's order (404), an undelivered order and an order without cash", async () => {
    const id = await order({ courier: ids.courier });
    expect((await courierCollect(id, 50_000, "rival")).status).toBe(404);
    const enRoute = await order({ courier: ids.courier, status: "in_transit" });
    expect((await courierCollect(enRoute, 50_000)).body.details).toEqual({ reason: "not_delivered" });
    const prepaid = await order({ courier: ids.courier, cod: 0 });
    expect((await courierCollect(prepaid, 0)).body.details).toEqual({ reason: "no_cod" });
  });

  it("credits a shop order to the shop's payable account, read by payouts (#192)", async () => {
    const id = await order({ courier: ids.rival, shop: true });
    expect((await courierCollect(id, 30_000, "rival")).status).toBe(200);
    expect(await balance(`payable:shop:${ids.shop}`)).toBe(-23_000);
  });

  it("posts the per-order payment to the sender, so a shop's payouts never count it again", async () => {
    const id = await order({ courier: ids.courier, shop: true });
    const owed = await balance(`payable:shop:${ids.shop}`);
    expect((await courierCollect(id, 20_000)).status).toBe(200);
    expect((await balance(`payable:shop:${ids.shop}`)) - owed).toBe(-13_000);
    const paid = await request(app)
      .post(`/api/v1/ops/orders/${id}/cash-remittance`)
      .set("Authorization", as("ops"))
      .send({ reference: `TR-${run}` });
    expect(paid.status).toBe(200);
    expect(await balance(`payable:shop:${ids.shop}`)).toBe(owed);
    expect((await journals(id)).map((j) => j.kind)).toEqual(["cod_collected", "cod_remitted"]);
  });

  it("turns an ops correction into a reversal plus a new journal, never an edit", async () => {
    const id = await order({ courier: ids.courier });
    const holding = await balance(`cash:courier:${ids.courier}`);
    expect((await courierCollect(id, 50_000)).status).toBe(200);
    const fixed = await opsCollect(id, { amountMillimes: 45_000, reason: "courier_miscounted" });
    expect(fixed.status).toBe(200);
    const rows = await journals(id);
    expect(rows.map((r) => r.kind)).toEqual(["cod_collected", "reversal", "cod_collected"]);
    expect(rows[1].reversal_of).not.toBeNull();
    expect((await balance(`cash:courier:${ids.courier}`)) - holding).toBe(45_000);
  });

  it("closes a courier's day with two people; repeating the reconciliation gives the same result", async () => {
    const holding = await balance(`cash:courier:${ids.courier}`);
    expect(holding).toBeGreaterThan(0);

    const declared = await courierDeclare(holding);
    expect(declared.status).toBe(200);
    expect(declared.body).toMatchObject({ declaredMillimes: holding, declaredByRole: "courier", confirmed: false });

    const listed = await request(app).get(`/api/v1/ops/cash/closes?date=${today()}`).set("Authorization", as("ops"));
    expect(listed.status).toBe(200);
    const mine = listed.body.items.find((d: { courierId: string }) => d.courierId === ids.courier);
    expect(mine).toMatchObject({ holdingMillimes: holding, close: { confirmed: false } });

    const differ = await opsClose("confirmation", ids.courier, holding - 1000, "ops");
    expect(differ.body.details).toEqual({ reason: "counts_differ" });

    const confirmed = await opsClose("confirmation", ids.courier, holding, "ops");
    expect(confirmed.status).toBe(200);
    expect(confirmed.body).toMatchObject({ confirmed: true, expectedMillimes: holding, discrepancyMillimes: 0 });
    expect(await balance(`cash:courier:${ids.courier}`)).toBe(0);

    // Twice: same close, same single handover journal, same balances.
    const again = await opsClose("confirmation", ids.courier, holding, "ops2");
    expect(again.status).toBe(200);
    expect(again.body).toEqual(confirmed.body);
    const handovers = await q("select 1 from ledger_journals where idem_key = $1", [`cash_handover:${ids.courier}:${today()}`]);
    expect(handovers.rowCount).toBe(1);
    expect(await balance(`cash:courier:${ids.courier}`)).toBe(0);

    // Final: another amount is refused, and the database refuses an edit or a delete.
    expect((await courierDeclare(holding + 1)).body.details).toEqual({ reason: "already_confirmed" });
    await expect(
      q("update courier_cash_closes set declared_millimes = 1 where courier_id = $1 and business_date = $2", [
        ids.courier,
        today(),
      ]),
    ).rejects.toThrow(/final/);
    await expect(
      q("delete from courier_cash_closes where courier_id = $1 and business_date = $2", [ids.courier, today()]),
    ).rejects.toThrow(/final/);
  });

  it("needs a second person when ops declare on the courier's behalf, and alerts on a discrepancy", async () => {
    const holding = await balance(`cash:courier:${ids.rival}`);
    expect(holding).toBe(30_000);
    expect((await opsClose("confirmation", ids.rival, 25_000, "ops")).body.details).toEqual({ reason: "not_declared" });

    expect((await opsClose("declaration", ids.rival, 25_000, "ops")).status).toBe(200);
    const self = await opsClose("confirmation", ids.rival, 25_000, "ops");
    expect(self.body.details).toEqual({ reason: "same_person" });

    // The evening check sees the rival still holding cash without a confirmed close.
    const report = await closes.eveningCloseCheck();
    expect(report.unclosed).toContain(ids.rival);

    const short = await opsClose("confirmation", ids.rival, 25_000, "ops2");
    expect(short.status).toBe(200);
    expect(short.body).toMatchObject({ declaredByRole: "staff", expectedMillimes: 30_000, discrepancyMillimes: 5000 });
    // The shortfall stays on the courier's account until it is settled.
    expect(await balance(`cash:courier:${ids.rival}`)).toBe(5000);
    const audit = await q("select 1 from audit_events where entity_id = $1 and action = 'cash.close_discrepancy'", [ids.rival]);
    expect(audit.rowCount).toBe(1);
    const after = await closes.eveningCloseCheck();
    expect(after.discrepancies).toContain(ids.rival);
  });

  it("validates the day and the courier", async () => {
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect((await opsClose("declaration", ids.courier, 0, "ops", tomorrow)).status).toBe(400);
    expect((await opsClose("declaration", ids.courier, 0, "ops", "2026-02-30")).status).toBe(400);
    expect((await opsClose("declaration", "not-a-uuid", 0, "ops")).status).toBe(404);
    expect((await opsClose("declaration", randomUUID(), 0, "ops")).status).toBe(404);
    expect((await opsClose("declaration", ids.courier, -1, "ops")).status).toBe(400);
    expect((await opsClose("declaration", ids.courier, 0, "courier")).status).toBe(403);
  });

  it("posts the fee paid at pickup, then a delivery collection with no fee kept (ADR 0025, #464)", async () => {
    const id = await order({ courier: ids.rival, status: "picked_up", cod: 30_000 });
    const holder = `cash:courier:${ids.rival}`;
    const [cashBefore, owedBefore, revenueBefore] = await Promise.all([
      balance(holder),
      balance(`payable:sender:${userId.sender}`),
      balance("revenue:delivery"),
    ]);
    const fee = await request(app).post(`/api/v1/ops/orders/${id}/pickup-fee`).set("Authorization", as("ops")).send({});
    expect(fee.status).toBe(200);
    expect(await journals(id)).toEqual([{ kind: "fee_collected", reversal_of: null }]);
    expect((await balance(holder)) - cashBefore).toBe(7000);
    expect((await balance("revenue:delivery")) - revenueBefore).toBe(-7000);

    await q("update orders set status = 'delivered' where id = $1", [id]);
    const cash = await opsCollect(id, { amountMillimes: 30_000 });
    expect(cash.body).toMatchObject({ dueToSenderMillimes: 30_000 });
    expect((await journals(id)).map((j) => j.kind)).toEqual(["fee_collected", "cod_collected"]);
    // The whole delivery cash is owed to the sender; the fee was earned once, at pickup.
    expect((await balance(`payable:sender:${userId.sender}`)) - owedBefore).toBe(-30_000);
    expect((await balance("revenue:delivery")) - revenueBefore).toBe(-7000);
    expect((await balance(holder)) - cashBefore).toBe(37_000);
  });

  it("reverses the pickup-fee journal on a correction, and re-posts the delivery cash (#464)", async () => {
    const id = await order({ courier: ids.rival, status: "picked_up", cod: 30_000 });
    const holder = `cash:courier:${ids.rival}`;
    const ops = (path: string, body: object = {}) =>
      request(app).post(`/api/v1/ops/orders/${id}/${path}`).set("Authorization", as("ops")).send(body);
    await ops("pickup-fee");
    await q("update orders set status = 'delivered' where id = $1", [id]);
    await opsCollect(id, { amountMillimes: 30_000 });
    const [cashBefore, revenueBefore] = await Promise.all([balance(holder), balance("revenue:delivery")]);
    const res = await ops("pickup-fee/reversal", { reason: "recorded_by_mistake" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ dueToSenderMillimes: 23_000 });
    // fee_collected reversed; cod_collected reversed and re-posted keeping the fee from the cash.
    expect((await journals(id)).map((j) => j.kind)).toEqual([
      "fee_collected",
      "cod_collected",
      "reversal",
      "reversal",
      "cod_collected",
    ]);
    expect((await balance(holder)) - cashBefore).toBe(-7000); // the 7 TND were never at pickup
    expect((await balance("revenue:delivery")) - revenueBefore).toBe(0); // earned once, now from the delivery cash
  });
});
