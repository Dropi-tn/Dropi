import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Payment tables (#110, ADR 0009) on a migrated throwaway Postgres, as the app role
// (DATABASE_URL). Never point at production. Orders stay (history); the zone is
// deactivated afterwards.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `pay${Date.now()}`;

describe.skipIf(!hasDb)("payment tables (#110)", () => {
  let dbModule: typeof import("@workspace/db");
  const ids = { user: "", zone: "", table: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  /** The SQLSTATE of a failing statement, or "ok". */
  const code = async (text: string, values: unknown[] = []) => {
    try {
      await q(text, values);
      return "ok";
    } catch (err) {
      return (err as { code?: string }).code ?? String(err);
    }
  };
  const order = async () => {
    const snapshot = JSON.stringify({
      governorate: "Tunis",
      landmark: "L",
      recipientName: "R",
      recipientPhoneE164: "+21620000003",
    });
    const { rows } = await q<{ id: string }>(
      `insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes)
       values ($1, $2, $3, $3, $4, $4, 'small', $5, 7000) returning id`,
      [`${run.toUpperCase()}-${++n}`, ids.user, ids.zone, snapshot, ids.table],
    );
    return rows[0].id;
  };
  const pay = (orderId: string, attempt: number, extra: { status?: string; ref?: string | null; currency?: string } = {}) =>
    code(
      `insert into payments (order_id, attempt, provider_ref, amount_millimes, amount_minor, currency, status)
       values ($1, $2, $3, 7000, 7000, $4, $5)`,
      [
        orderId,
        attempt,
        extra.ref === undefined ? `pi_${run}_${orderId.slice(0, 8)}_${attempt}` : extra.ref,
        extra.currency ?? "TND",
        extra.status ?? "pending",
      ],
    );

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    ids.user = (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-u`])).rows[0].id;
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run,
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
  });

  afterAll(async () => {
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await dbModule?.pool.end();
  });

  it("allows one attempt in flight and one success per order; retries are new attempts", async () => {
    const id = await order();
    expect(await pay(id, 1)).toBe("ok");
    expect(await pay(id, 2)).toBe("23505"); // attempt 1 is still pending
    await q(
      "update payments set status = 'failed', failure_code = 'card_declined', updated_at = now() where order_id = $1 and attempt = 1",
      [id],
    );
    expect(await pay(id, 1)).toBe("23505"); // attempt numbers are unique per order
    expect(await pay(id, 2, { status: "processing" })).toBe("ok");
    await q("update payments set status = 'succeeded' where order_id = $1 and attempt = 2", [id]);
    expect(await pay(id, 3, { status: "succeeded" })).toBe("23505"); // never paid twice
    expect(await pay(id, 3, { status: "canceled" })).toBe("ok");
  });

  it("checks amounts, currency, status, ids and codes", async () => {
    const id = await order();
    expect(await pay(id, 1, { currency: "tnd" })).toBe("23514");
    expect(await pay(id, 1, { status: "refunded" })).toBe("23514");
    expect(await pay(id, 1, { ref: "pi_bad id" })).toBe("23514");
    expect(
      await code(
        "insert into payments (order_id, attempt, amount_millimes, amount_minor, currency) values ($1, 1, 7000, 0, 'EUR')",
        [id],
      ),
    ).toBe("23514");
    expect(await pay(id, 1, { ref: null, currency: "EUR" })).toBe("ok"); // the PaymentIntent id comes later
    expect(await code("update payments set failure_code = 'Your card was declined.' where order_id = $1", [id])).toBe("23514");
    // A PaymentIntent belongs to one payment.
    const other = await order();
    expect(await pay(other, 1, { ref: `pi_${run}_shared` })).toBe("ok");
    const third = await order();
    expect(await pay(third, 1, { ref: `pi_${run}_shared` })).toBe("23505");
  });

  it("stores a provider event once (idempotent webhook ingest)", async () => {
    const insert = () =>
      q<{ id: string }>(
        `insert into payment_events (provider_event_id, type, payload) values ($1, 'payment_intent.succeeded', '{"id":"x"}')
         on conflict (provider, provider_event_id) do nothing returning id`,
        [`evt_${run}`],
      );
    expect((await insert()).rows).toHaveLength(1);
    expect((await insert()).rows).toHaveLength(0);
    expect(
      await code("insert into payment_events (provider_event_id, type) values ($1, 'Payment Intent!')", [`evt_${run}_2`]),
    ).toBe("23514");
    expect(await code("update payment_events set processed_at = now() where provider_event_id = $1", [`evt_${run}`])).toBe("ok");
  });

  it("never deletes payments or their events, for any role", async () => {
    const id = await order();
    expect(await pay(id, 1)).toBe("ok");
    expect(await code("delete from payments where order_id = $1", [id])).toBe("42501");
    expect(await code("delete from payment_events where provider_event_id = $1", [`evt_${run}`])).toBe("42501");
  });

  it("maps a user to one provider customer, removed with the user", async () => {
    const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-c`]);
    const user = rows[0].id;
    expect(
      await code("insert into payment_customers (user_id, provider_customer_id) values ($1, $2)", [user, `cus_${run}`]),
    ).toBe("ok");
    expect(
      await code("insert into payment_customers (user_id, provider_customer_id) values ($1, $2)", [user, `cus_${run}_2`]),
    ).toBe("23505");
    expect(
      await code("insert into payment_customers (user_id, provider_customer_id) values ($1, $2)", [ids.user, `cus_${run}`]),
    ).toBe("23505");
    await q("delete from users where id = $1", [user]);
    expect((await q("select 1 from payment_customers where provider_customer_id = $1", [`cus_${run}`])).rows).toHaveLength(0);
  });
});
