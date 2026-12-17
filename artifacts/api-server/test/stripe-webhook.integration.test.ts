import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Stripe webhook ingestion (#111) on a migrated throwaway Postgres, as the app role.
// Never point at production. Payment rows are permanent (no DELETE): every run uses
// new ids.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `swh${Date.now()}`;

describe.skipIf(!hasDb)("Stripe webhook ingestion (#111)", () => {
  let dbModule: typeof import("@workspace/db");
  let webhook: typeof import("../src/lib/payments/stripe-webhook");
  const ids = { user: "", zone: "", table: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  /** An order with a pending payment of 7.500 DT (7500 minor units of TND); returns the PaymentIntent id. */
  const payment = async () => {
    const snapshot = JSON.stringify({
      governorate: "Tunis",
      landmark: "L",
      recipientName: "R",
      recipientPhoneE164: "+21620000003",
    });
    const order = (
      await q<{ id: string }>(
        `insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes)
         values ($1, $2, $3, $3, $4, $4, 'small', $5, 7500) returning id`,
        [`${run.toUpperCase()}-${++n}`, ids.user, ids.zone, snapshot, ids.table],
      )
    ).rows[0].id;
    const ref = `pi_${run}_${n}`;
    await q(
      "insert into payments (order_id, attempt, provider_ref, amount_millimes, amount_minor, currency) values ($1, 1, $2, 7500, 7500, 'TND')",
      [order, ref],
    );
    return ref;
  };
  const event = (ref: string, amount = 7500, currency = "tnd", id = `evt_${run}_${++n}`) => ({
    id,
    type: "payment_intent.succeeded",
    created: 1,
    livemode: false,
    data: { object: { object: "payment_intent", id: ref, amount, currency, status: "succeeded", receipt_email: "x@example.tn" } },
  });

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    webhook = await import("../src/lib/payments/stripe-webhook");
    ids.user = (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-u`])).rows[0].id;
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run,
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
  });
  afterAll(async () => {
    await q("update zones set active = false where id = $1", [ids.zone]);
  });

  it("runs the effect once: a replayed event id is a no-op", async () => {
    const ref = await payment();
    const e = event(ref);
    const effect = vi.fn(async (tx: unknown, p: { providerRef: string | null } | null) => {
      expect(p?.providerRef).toBe(ref);
    });
    expect(await webhook.ingestStripeEvent(e, effect)).toMatchObject({ outcome: "accepted" });
    expect(await webhook.ingestStripeEvent(e, effect)).toEqual({ outcome: "duplicate" });
    expect(effect).toHaveBeenCalledTimes(1);
    const { rows } = await q<{ processed: boolean; payment_id: string | null; payload: string }>(
      "select processed_at is not null as processed, payment_id, payload::text from payment_events where provider_event_id = $1",
      [e.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].processed).toBe(true);
    expect(rows[0].payment_id).not.toBeNull();
    expect(rows[0].payload).not.toContain("example.tn");
  });

  it("flags an amount or currency mismatch, audited, and never runs the effect", async () => {
    for (const [amount, currency] of [
      [750, "tnd"],
      [7500, "eur"],
    ] as const) {
      const ref = await payment();
      const effect = vi.fn(async () => {});
      const result = await webhook.ingestStripeEvent(event(ref, amount, currency), effect);
      expect(result.outcome).toBe("amount_mismatch");
      expect(effect).not.toHaveBeenCalled();
      const audit = await q<{ summary: Record<string, unknown> }>(
        "select summary from audit_events where action = 'payment.amount_mismatch' and entity_id = $1",
        [(result as { paymentId: string }).paymentId],
      );
      expect(audit.rows[0].summary).toMatchObject({ expectedMinor: 7500, expectedCurrency: "TND", chargedMinor: amount });
      const status = await q<{ status: string }>("select status from payments where provider_ref = $1", [ref]);
      expect(status.rows[0].status).toBe("pending");
    }
  });

  it("rolls the stored event back when the effect fails, so Stripe's retry is processed", async () => {
    const ref = await payment();
    const e = event(ref);
    await expect(
      webhook.ingestStripeEvent(e, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect((await q("select 1 from payment_events where provider_event_id = $1", [e.id])).rowCount).toBe(0);
    expect(await webhook.ingestStripeEvent(e, async () => {})).toMatchObject({ outcome: "accepted" });
  });

  it("concurrent deliveries of one event id: exactly one effect", async () => {
    const ref = await payment();
    const e = event(ref);
    let effects = 0;
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        webhook.ingestStripeEvent(e, async () => {
          effects++;
        }),
      ),
    );
    expect(effects).toBe(1);
    expect(results.filter((r) => r.outcome === "duplicate")).toHaveLength(4);
  });

  it("accepts an event for an unknown PaymentIntent with no payment", async () => {
    const effect = vi.fn(async () => {});
    expect(await webhook.ingestStripeEvent(event(`pi_${run}_unknown`), effect)).toEqual({ outcome: "accepted", paymentId: null });
    expect(effect).toHaveBeenCalledWith(expect.anything(), null);
  });
});
