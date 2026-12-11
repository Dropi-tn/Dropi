import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// SMS worker (#164) on a migrated throwaway Postgres with a fake provider. Never
// point at production. Each test scopes the worker to its own orders (dedupe prefix).
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `sm${Date.now()}`;
const on = { sms: true, sms_daily_cap: 100_000 };
const linkBase = "https://dropi-tn.web.app";

describe.skipIf(!hasDb)("SMS worker (#164)", () => {
  let dbModule: typeof import("@workspace/db");
  let sms: typeof import("../src/lib/sms");
  let tracking: typeof import("../src/lib/tracking");
  const ids = { user: "", zone: "", table: "", slot: 0 };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);

  type Sent = { to: string; body: string };
  const fakeProvider = (reply: (call: number) => Awaited<ReturnType<import("../src/lib/sms").SmsProvider["send"]>>) => {
    const sent: Sent[] = [];
    const provider = {
      send: vi.fn(async (to: string, body: string) => {
        sent.push({ to, body });
        return reply(sent.length);
      }),
      parseDeliveryReport: () => null,
      fetchDeliveryReport: async () => null as import("../src/lib/sms/provider").DeliveryReport | null,
    };
    return { provider, sent };
  };
  const ok = () => ({ status: "sent" as const, providerMessageId: `SM${run}${++n}` });

  const newOrder = async (status = "booked") => {
    const dropoff = {
      governorate: "Tunis",
      landmark: "En face de la pharmacie",
      recipientName: "Salma Recipient",
      recipientPhoneE164: "+21620000099",
    };
    const { rows } = await q<{ id: string; public_code: string }>(
      `insert into orders (public_code, status, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes, slot_id)
       values ($1, $2, $3, $4, $4, $5, $5, 'small', $6, 7000, $7) returning id, public_code`,
      [`${run.toUpperCase()}-${++n}`.slice(0, 20), status, ids.user, ids.zone, JSON.stringify(dropoff), ids.table, ids.slot],
    );
    return rows[0];
  };
  const enqueue = async (orderId: string, event: import("../src/lib/sms").SmsEvent) => {
    const outbox = await import("../src/lib/outbox");
    for (const m of sms.smsOutbox(orderId, event)) await outbox.enqueueOutbox(dbModule.db, m);
  };
  const rowsOf = async (orderId: string) =>
    (
      await q<{
        dedupe_key: string;
        status: string;
        attempts: number;
        last_error: string | null;
        payload: Record<string, unknown>;
      }>("select dedupe_key, status, attempts, last_error, payload from outbox where dedupe_key like $1 order by dedupe_key", [
        `order:${orderId}:%`,
      ])
    ).rows;
  const batch = (
    orderId: string,
    provider: import("../src/lib/sms").SmsProvider,
    extra: Partial<Parameters<typeof sms.runSmsBatch>[0]> = {},
  ) => sms.runSmsBatch({ provider, flags: on, linkBase, dedupeKeyPrefix: `order:${orderId}:`, ...extra });

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    sms = await import("../src/lib/sms");
    tracking = await import("../src/lib/tracking");
    ids.user = (
      await q<{ id: string }>("insert into users (firebase_uid, phone_e164, lang) values ($1, $2, 'fr') returning id", [
        `${run}-alice`,
        `+2165${String(Date.now()).slice(-7)}`,
      ])
    ).rows[0].id;
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run,
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
    ids.slot = (
      await q<{ id: number }>(
        "insert into slots (zone_id, starts_at, ends_at, capacity) values ($1, '2026-12-12T08:00:00Z', '2026-12-12T10:00:00Z', 5) returning id",
        [ids.zone],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    await q(
      "delete from outbox where dedupe_key like 'order:%' and payload->>'orderId' in (select id::text from orders where customer_id = $1)",
      [ids.user],
    );
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await dbModule?.pool.end();
  });

  it("sends nothing while the sms flag is off", async () => {
    const order = await newOrder();
    await enqueue(order.id, "booked");
    const { provider, sent } = fakeProvider(ok);
    expect(
      await sms.runSmsBatch({
        provider,
        flags: { sms: false, sms_daily_cap: 10 },
        linkBase,
        dedupeKeyPrefix: `order:${order.id}:`,
      }),
    ).toMatchObject({
      disabled: true,
    });
    expect(sent).toEqual([]);
  });

  it("sends the booking messages once: no address or name, a working tracking link", async () => {
    const order = await newOrder();
    await enqueue(order.id, "booked");
    const { provider, sent } = fakeProvider(ok);
    expect(await batch(order.id, provider)).toMatchObject({ sent: 2, retried: 0, failed: 0 });
    expect((await batch(order.id, provider)).sent).toBe(0); // a second run sends nothing
    expect(sent).toHaveLength(2);

    const [customer, recipient] = sent;
    expect(customer!.body).toBe(`Dropi: commande ${order.public_code} confirmée. Enlèvement le 12/12 09:00.`);
    expect(recipient!.to).toBe("+21620000099");
    // The public code embeds Date.now() (e.g. SM1797000…), which can itself contain "7000": strip it first.
    for (const s of sent)
      for (const secret of ["Salma", "pharmacie", "Tunis", "7000", "7,000"])
        expect(s.body.replaceAll(order.public_code, "")).not.toContain(secret);
    const token = recipient!.body.match(/\/t\/([A-Za-z0-9_-]{22})$/)![1]!;
    expect((await tracking.findTrackedOrder(token))?.id).toBe(order.id);

    const rows = await rowsOf(order.id);
    expect(rows.map((r) => [r.status, r.attempts])).toEqual([
      ["sent", 1],
      ["sent", 1],
    ]);
    expect(rows[0]!.payload["providerMessageId"]).toMatch(/^SM/);
  });

  it("sends the delivery code to the recipient when the parcel is on its way", async () => {
    const order = await newOrder("in_transit");
    await enqueue(order.id, "in_transit");
    const { provider, sent } = fakeProvider(ok);
    await batch(order.id, provider);
    const otp = sent[0]!.body.match(/\b(\d{6})\b/)![1]!;
    const { rows } = await q<{ h: string }>("select delivery_code_hash h from orders where id = $1", [order.id]);
    expect(await tracking.verifyDeliveryCodeHash(otp, rows[0].h)).toBe(true);
  });

  it("retries a refused send with backoff, then gives up after MAX_ATTEMPTS", async () => {
    const order = await newOrder();
    await enqueue(order.id, "delivered");
    const { provider } = fakeProvider(() => ({ status: "retry", error: "http_503" }));
    let now = new Date(Date.now() + 1000); // after the row's next_attempt_at (database clock, microseconds)
    expect(await batch(order.id, provider, { now })).toMatchObject({ retried: 1 });
    expect(await batch(order.id, provider, { now })).toMatchObject({ retried: 0 }); // not due yet
    for (let i = 2; i <= sms.MAX_ATTEMPTS; i++) {
      now = new Date(now.getTime() + 2 * 60 * 60 * 1000);
      await batch(order.id, provider, { now });
    }
    expect(provider.send).toHaveBeenCalledTimes(sms.MAX_ATTEMPTS);
    expect(await rowsOf(order.id)).toMatchObject([{ status: "failed", attempts: sms.MAX_ATTEMPTS, last_error: "http_503" }]);
  });

  it("never resends an unknown outcome: timeouts and rows stuck in processing end failed", async () => {
    const timedOut = await newOrder();
    await enqueue(timedOut.id, "delivered");
    const { provider } = fakeProvider(() => ({ status: "failed", error: "timeout_unknown_outcome" }));
    await batch(timedOut.id, provider);
    await batch(timedOut.id, provider);
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(await rowsOf(timedOut.id)).toMatchObject([{ status: "failed", last_error: "timeout_unknown_outcome" }]);

    const stuck = await newOrder();
    await enqueue(stuck.id, "delivered");
    await q(
      "update outbox set status = 'processing', attempts = 1, next_attempt_at = now() - interval '20 minutes' where dedupe_key like $1",
      [`order:${stuck.id}:%`],
    );
    const second = fakeProvider(ok);
    expect(await batch(stuck.id, second.provider)).toMatchObject({ stale: 1, sent: 0 });
    expect(second.sent).toEqual([]);
    expect(await rowsOf(stuck.id)).toMatchObject([{ status: "failed", last_error: "unknown_outcome" }]);
  });

  it("stops at the daily cap; the rest waits", async () => {
    const order = await newOrder();
    await enqueue(order.id, "booked");
    const { rows } = await q<{ used: number }>(
      "select count(*)::int used from outbox where kind = 'sms' and (status = 'processing' or (status = 'sent' and sent_at >= $1))",
      [sms.tunisDayStart(new Date())],
    );
    const { provider, sent } = fakeProvider(ok);
    const capped = { sms: true, sms_daily_cap: rows[0].used + 1 };
    expect(await batch(order.id, provider, { flags: capped })).toMatchObject({ sent: 1 });
    expect(await batch(order.id, provider, { flags: capped })).toMatchObject({ capped: true, sent: 0 });
    expect(sent).toHaveLength(1);
    expect((await rowsOf(order.id)).map((r) => r.status).sort()).toEqual(["pending", "sent"]);
  });

  it("skips cancelled orders and survives a provider crash", async () => {
    const cancelled = await newOrder("cancelled");
    await enqueue(cancelled.id, "booked");
    const { provider, sent } = fakeProvider(ok);
    await batch(cancelled.id, provider);
    expect(sent).toEqual([]);
    expect((await rowsOf(cancelled.id)).map((r) => r.last_error)).toEqual(["skipped_order_cancelled", "skipped_order_cancelled"]);

    const crashing = await newOrder();
    await enqueue(crashing.id, "delivered");
    const boom = {
      send: vi.fn(async () => {
        throw new Error("boom");
      }),
      parseDeliveryReport: () => null,
      fetchDeliveryReport: async () => null,
    };
    expect(await batch(crashing.id, boom)).toMatchObject({ failed: 1 });
    expect(await rowsOf(crashing.id)).toMatchObject([{ status: "failed", last_error: "internal_error" }]);
  });

  it("polls delivery reports for recent SMS and stores the final status", async () => {
    const order = await newOrder();
    await enqueue(order.id, "booked");
    const { provider } = fakeProvider(ok);
    await batch(order.id, provider);
    const statuses: Record<string, { status: string; errorCode: string | null }> = {};
    const rows = await rowsOf(order.id);
    statuses[String(rows[0]!.payload["providerMessageId"])] = { status: "delivered", errorCode: null };
    statuses[String(rows[1]!.payload["providerMessageId"])] = { status: "undelivered", errorCode: "30003" };
    const reporter = {
      ...provider,
      fetchDeliveryReport: vi.fn(async (id: string) => (statuses[id] ? { providerMessageId: id, ...statuses[id]! } : null)),
    };
    const scope = { provider: reporter, dedupeKeyPrefix: `order:${order.id}:` };
    // Too recent: not asked yet.
    expect(await sms.pollDeliveryReports(scope)).toMatchObject({ checked: 0 });
    const later = new Date(Date.now() + 5 * 60 * 1000);
    expect(await sms.pollDeliveryReports({ ...scope, now: later })).toEqual({ checked: 2, delivered: 1, notDelivered: 1 });
    expect((await rowsOf(order.id)).map((r) => [r.payload["deliveryStatus"], r.payload["deliveryErrorCode"]])).toEqual([
      ["delivered", null],
      ["undelivered", "30003"],
    ]);
    // Final statuses are not asked again.
    expect(await sms.pollDeliveryReports({ ...scope, now: later })).toMatchObject({ checked: 0 });
    expect(reporter.fetchDeliveryReport).toHaveBeenCalledTimes(2);
  });
});
