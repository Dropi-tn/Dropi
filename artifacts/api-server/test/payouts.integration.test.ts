import { randomUUID } from "node:crypto";
import fc from "fast-check";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Shop statements and payouts (#192) on the real app and a migrated throwaway
// Postgres, as the app role. Only Firebase token verification is faked. Never point
// at production. Ledger rows are permanent: every shop here is new, so its account
// starts empty; dates are in 2041, a year no other test posts on.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `po${Date.now()}`;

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
const day = (i: number) => new Date(Date.UTC(2041, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!hasDb)("shop statements and payouts (#192)", () => {
  let dbModule: typeof import("@workspace/db");
  let ledger: typeof import("../src/lib/ledger");
  let payouts: typeof import("../src/lib/payouts");
  let flagsModule: typeof import("../src/lib/flags");
  let app: import("express").Express;
  const userId: Partial<Record<Who, string>> = {};
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const as = (who: Who) => `Bearer tok-${run}-${who}`;
  const newShop = async () =>
    (await q<{ id: string }>("insert into shops (name) values ($1) returning id", [`${run} shop`])).rows[0].id;
  const setPayouts = async (on: boolean) => {
    await q("delete from runtime_config where key = 'shop_payouts'");
    await q("insert into runtime_config (key, value) values ('shop_payouts', $1)", [JSON.stringify(on)]);
    flagsModule.flags.reset();
  };
  /** Cash collected for the shop (net of the fee), as #180 will post it: credit the shop, debit the courier's cash. */
  const collect = (shopId: string, millimes: number, businessDate: string) =>
    dbModule.db.transaction((tx) =>
      ledger.postJournal(tx, {
        idemKey: `${run}:${randomUUID()}`,
        businessDate,
        kind: "cod_collected",
        entries: [
          { account: payouts.shopPayableAccount(shopId), kind: "liability", amountMillimes: -millimes },
          { account: `cash:courier:${run}`, kind: "asset", amountMillimes: millimes },
        ],
      }),
    );
  const payOut = (shopId: string, millimes: number, businessDate: string) =>
    dbModule.db.transaction((tx) =>
      ledger.postJournal(tx, {
        idemKey: `${run}:${randomUUID()}`,
        businessDate,
        kind: "shop_payout",
        entries: [
          { account: payouts.shopPayableAccount(shopId), kind: "liability", amountMillimes: millimes },
          { account: payouts.DROPI_CASH_ACCOUNT, kind: "asset", amountMillimes: -millimes },
        ],
      }),
    );
  const statement = (shopId: string, from: string, to: string, who: Who = "ops") =>
    request(app).get("/api/v1/ops/shop-statement").query({ shopId, from, to }).set("Authorization", as(who));
  const payout = (shopId: string, body: object, key: string = randomUUID(), who: Who = "ops") =>
    request(app).post(`/api/v1/ops/shops/${shopId}/payouts`).set("Authorization", as(who)).set("Idempotency-Key", key).send(body);

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    ledger = await import("../src/lib/ledger");
    payouts = await import("../src/lib/payouts");
    flagsModule = await import("../src/lib/flags");
    app = (await import("../src/app")).default;
    for (const who of ["ops", "admin", "sender"] as const) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${who}`]);
      userId[who] = rows[0].id;
      if (who !== "sender") await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, who]);
    }
  });

  afterAll(async () => {
    await q("delete from runtime_config where key = 'shop_payouts'");
    flagsModule?.flags.reset();
    await dbModule?.pool.end();
  });

  it("lists every shop with what is owed now, to ops and admin only (#605)", async () => {
    const owedShop = await newShop();
    const quietShop = await newShop();
    await collect(owedShop, 10_000, day(40));
    await payOut(owedShop, 3_000, day(41));
    await q("update shops set active = false where id = $1", [quietShop]);
    for (const who of ["ops", "admin"] as const) {
      const res = await request(app).get("/api/v1/ops/shops").set("Authorization", as(who));
      expect(res.status).toBe(200);
      const mine = (res.body as { items: { id: string }[] }).items.filter((s) => s.id === owedShop || s.id === quietShop);
      expect(mine).toEqual(
        expect.arrayContaining([
          { id: owedShop, name: `${run} shop`, active: true, owedMillimes: 7_000 },
          { id: quietShop, name: `${run} shop`, active: false, owedMillimes: 0 },
        ]),
      );
      // The same amount the payout check uses.
      expect(await payouts.owedToShop(dbModule.db, owedShop)).toBe(7_000);
    }
    // By name in the database's collation (not JavaScript's), then id.
    const ids = (await request(app).get("/api/v1/ops/shops").set("Authorization", as("ops"))).body.items.map(
      (s: { id: string }) => s.id,
    );
    expect(ids).toEqual((await q<{ id: string }>("select id from shops order by name, id")).rows.map((r) => r.id));
    expect((await request(app).get("/api/v1/ops/shops").set("Authorization", as("sender"))).status).toBe(403);
    expect((await request(app).get("/api/v1/ops/shops")).status).toBe(401);
  });

  it("statement totals equal the ledger sums (property)", async () => {
    const journal = fc.record({
      day: fc.integer({ min: 0, max: 30 }),
      millimes: fc.integer({ min: 1, max: 500_000 }),
      payout: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(journal, { maxLength: 12 }),
        fc.integer({ min: 0, max: 30 }),
        fc.integer({ min: 0, max: 30 }),
        async (journals, a, b) => {
          const shopId = await newShop();
          for (const j of journals) await (j.payout ? payOut : collect)(shopId, j.millimes, day(j.day));
          const [from, to] = [day(Math.min(a, b)), day(Math.max(a, b))];
          const s = await payouts.shopStatement(shopId, from, to);
          const owed = (keep: (d: number) => boolean) =>
            journals.filter((j) => keep(j.day)).reduce((sum, j) => sum + (j.payout ? -j.millimes : j.millimes), 0);
          const inPeriod = journals.filter((j) => j.day >= Math.min(a, b) && j.day <= Math.max(a, b));
          expect(s.openingMillimes).toBe(owed((d) => d < Math.min(a, b)));
          expect(s.closingMillimes).toBe(owed((d) => d <= Math.max(a, b)));
          expect(s.lines).toHaveLength(inPeriod.length);
          expect(s.creditedMillimes).toBe(inPeriod.filter((j) => !j.payout).reduce((sum, j) => sum + j.millimes, 0));
          expect(s.paidMillimes).toBe(inPeriod.filter((j) => j.payout).reduce((sum, j) => sum + j.millimes, 0));
          // And the ledger itself agrees (balance of the account, debits positive).
          expect(0 - (await ledger.accountBalance(dbModule.db, payouts.shopPayableAccount(shopId), to))).toBe(s.closingMillimes);
          expect(s.lines.map((l) => l.businessDate)).toEqual([...s.lines.map((l) => l.businessDate)].sort());
        },
      ),
      { numRuns: 25 },
    );
  });

  it("serves the statement and its CSV to ops and admin only", async () => {
    const shopId = await newShop();
    await collect(shopId, 85_500, day(40));
    await payOut(shopId, 50_000, day(41));
    const res = await statement(shopId, day(40), day(41));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      openingMillimes: 0,
      creditedMillimes: 85_500,
      paidMillimes: 50_000,
      closingMillimes: 35_500,
    });
    expect(res.body).toMatchObject({ from: day(40), to: day(41) });
    expect(res.body.lines.map((l: { businessDate: string }) => l.businessDate)).toEqual([day(40), day(41)]);
    expect(res.body.lines.map((l: { kind: string; amountMillimes: number }) => [l.kind, l.amountMillimes])).toEqual([
      ["cod_collected", 85_500],
      ["shop_payout", -50_000],
    ]);
    expect((await statement(shopId, day(40), day(41), "admin")).status).toBe(200);
    expect((await statement(shopId, day(40), day(41), "sender")).status).toBe(403);

    const csv = await request(app)
      .get("/api/v1/ops/shop-statement/export")
      .query({ shopId, from: day(40), to: day(41) })
      .set("Authorization", as("ops"));
    expect(csv.status).toBe(200);
    expect(csv.headers["content-type"]).toMatch(/^text\/csv/);
    expect(csv.text.trim().split("\r\n")).toEqual([
      "business_date,kind,order_code,amount_tnd,owed_tnd",
      `${day(40)},opening_balance,,,0.000`,
      `${day(40)},cod_collected,,85.500,85.500`,
      `${day(41)},shop_payout,,-50.000,35.500`,
      `${day(41)},closing_balance,,,35.500`,
    ]);
  });

  it("refuses bad periods and unknown shops", async () => {
    const shopId = await newShop();
    expect((await statement(shopId, day(5), day(4))).status).toBe(400);
    expect((await statement(shopId, "2041-01-01", "2042-06-01")).status).toBe(400); // more than 366 days
    expect((await statement(shopId, "2041-02-30", "2041-03-01")).status).toBe(400);
    expect((await statement("not-a-uuid", day(1), day(2))).status).toBe(400);
    expect((await statement(randomUUID(), day(1), day(2))).status).toBe(404);
  });

  it("records a payout: off by default, never above what is owed, idempotent, audited", async () => {
    const shopId = await newShop();
    const today = ledger.tunisBusinessDate();
    await collect(shopId, 100_000, today);

    await setPayouts(false);
    const off = await payout(shopId, { amountMillimes: 10_000, reference: "VIR-1" });
    expect(off.status).toBe(503);
    expect(off.body.details).toEqual({ reason: "payouts_disabled" });

    await setPayouts(true);
    const tooMuch = await payout(shopId, { amountMillimes: 100_001, reference: "VIR-1" });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.details).toEqual({ reason: "amount_above_balance", owedMillimes: 100_000 });

    const key = randomUUID();
    const first = await payout(shopId, { amountMillimes: 60_000, reference: "VIR-2041/001" }, key);
    expect(first.status).toBe(201);
    expect(first.body).toEqual({
      journalId: expect.any(String),
      shopId,
      amountMillimes: 60_000,
      businessDate: today,
      owedAfterMillimes: 40_000,
    });
    const again = await payout(shopId, { amountMillimes: 60_000, reference: "VIR-2041/001" }, key);
    expect(again.status).toBe(201);
    expect(again.body.journalId).toBe(first.body.journalId); // a retry never pays twice
    expect(await payouts.owedToShop(dbModule.db, shopId)).toBe(40_000);

    const { rows } = await q<{ actor_id: string; summary: Record<string, unknown> }>(
      "select actor_id, summary from audit_events where action = 'shop.payout_recorded' and entity_id = $1",
      [shopId],
    );
    expect(rows).toEqual([
      expect.objectContaining({
        actor_id: userId.ops,
        summary: expect.objectContaining({ amountMillimes: 60_000, reference: "VIR-2041/001", journalId: first.body.journalId }),
      }),
    ]);

    expect((await payout(shopId, { amountMillimes: 0, reference: "X" })).status).toBe(400);
    expect((await payout(shopId, { amountMillimes: 1000, reference: "Mr Ben Ali" })).status).toBe(400); // no free text
    expect((await payout(randomUUID(), { amountMillimes: 1000, reference: "X" })).status).toBe(404);
    expect((await payout(shopId, { amountMillimes: 1000, reference: "X" }, randomUUID(), "sender")).status).toBe(403);
  });

  it("never lets two concurrent payouts overdraw", async () => {
    const shopId = await newShop();
    await collect(shopId, 50_000, ledger.tunisBusinessDate());
    await setPayouts(true);
    const results = await Promise.all([1, 2, 3].map(() => payout(shopId, { amountMillimes: 30_000, reference: "VIR-C" })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await payouts.owedToShop(dbModule.db, shopId)).toBe(20_000);
  });
});
