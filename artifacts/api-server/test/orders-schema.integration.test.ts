import { afterAll, beforeAll, describe, expect, it } from "vitest";

// orders and order_events (#101) on a migrated throwaway Postgres, as the runtime
// role (CI's DATABASE_URL is dropi_app). Never point at production. order_events is
// append-only, so the rows written here stay (unique codes per run).
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `O${Date.now().toString(36).toUpperCase()}`;

const snapshot = {
  governorate: "Ariana",
  delegation: null,
  area: "Ennasr 2",
  landmark: "En face de la pharmacie",
  street: null,
  lat: null,
  lng: null,
  recipientName: "Test",
  recipientPhoneE164: "+21620123456",
};

describe.skipIf(!hasDb)("orders schema (#101)", () => {
  let dbModule: typeof import("@workspace/db");
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const ids = { user: "", zone: "", table: "" };

  const insertOrder = async (code: string, extra: Record<string, unknown> = {}) => {
    const { db, ordersTable } = dbModule;
    const [row] = await db
      .insert(ordersTable)
      .values({
        publicCode: code,
        customerId: ids.user,
        pickupZoneId: ids.zone,
        dropoffZoneId: ids.zone,
        pickup: snapshot,
        dropoff: snapshot,
        size: "small",
        priceTableId: ids.table,
        priceMillimes: 7500,
        ...extra,
      })
      .returning();
    return row;
  };
  // Drizzle wraps driver errors; the pg error (with the constraint name) is the cause.
  const violated = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (err) {
      return ((err as { cause?: { constraint?: string } }).cause ?? (err as { constraint?: string })).constraint;
    }
    return "no error";
  };
  const appendEvent = (orderId: string, seq: number, from: string | null, to: string, reason: string | null = null) =>
    q(
      "insert into order_events (order_id, seq, from_status, to_status, actor_role, reason) values ($1, $2, $3, $4, 'system', $5)",
      [orderId, seq, from, to, reason],
    );

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    ids.user = (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-c`])).rows[0].id;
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

  it("stores an order with its snapshots and defaults (booked, version 0, no cash)", async () => {
    const order = await insertOrder(`${run}-A`);
    expect(order).toMatchObject({ status: "booked", version: 0, codMillimes: 0, courierId: null, pickup: snapshot });
    expect(await violated(insertOrder(`${run}-A`))).toBe("orders_public_code_unique");
    expect(await violated(insertOrder(`${run.toLowerCase()}-b`))).toBe("orders_public_code_format");
    expect(await violated(insertOrder(`${run}-C`, { codMillimes: -1 }))).toBe("orders_amounts_range");
    expect(await violated(insertOrder(`${run}-D`, { pickup: ["not", "an", "object"] }))).toBe("orders_snapshots_are_objects");
  });

  it("stores the accepted terms version as a date, null for older orders (#150)", async () => {
    expect((await insertOrder(`${run}-TV1`)).termsVersion).toBeNull();
    expect((await insertOrder(`${run}-TV2`, { termsVersion: "2026-12-11" })).termsVersion).toBe("2026-12-11");
    expect(await violated(insertOrder(`${run}-TV3`, { termsVersion: "v1" }))).toBe("orders_terms_version_format");
  });

  it("supports optimistic locking on version: a stale writer changes nothing", async () => {
    const order = await insertOrder(`${run}-L`);
    const move = (version: number) =>
      q("update orders set status = 'assigned', version = version + 1, updated_at = now() where id = $1 and version = $2", [
        order.id,
        version,
      ]);
    expect((await move(0)).rowCount).toBe(1);
    expect((await move(0)).rowCount).toBe(0);
  });

  it("numbers events per order; the first has no from-status; reasons are codes", async () => {
    const order = await insertOrder(`${run}-E`);
    await appendEvent(order.id, 1, null, "booked");
    await appendEvent(order.id, 2, "booked", "cancelled", "customer_request");
    await expect(appendEvent(order.id, 2, "booked", "assigned")).rejects.toThrow(/order_events_order_seq_unique/);
    await expect(appendEvent(order.id, 3, null, "assigned")).rejects.toThrow(/order_events_first_has_no_from/);
    await expect(appendEvent(order.id, 3, "cancelled", "returned", "Called Mr X on +216…")).rejects.toThrow(
      /order_events_reason_format/,
    );
  });

  it("keeps order_events append-only for the app role", async () => {
    const order = await insertOrder(`${run}-P`);
    await appendEvent(order.id, 1, null, "booked");
    const { rows } = await q<{ ins: boolean; sel: boolean; upd: boolean; del: boolean; trn: boolean }>(
      `select has_table_privilege('dropi_app','order_events','INSERT') ins,
              has_table_privilege('dropi_app','order_events','SELECT') sel,
              has_table_privilege('dropi_app','order_events','UPDATE') upd,
              has_table_privilege('dropi_app','order_events','DELETE') del,
              has_table_privilege('dropi_app','order_events','TRUNCATE') trn`,
    );
    expect(rows[0]).toEqual({ ins: true, sel: true, upd: false, del: false, trn: false });
    await expect(q("update order_events set reason = 'x' where order_id = $1", [order.id])).rejects.toThrow(
      /permission denied|append-only/,
    );
    await expect(q("delete from order_events where order_id = $1", [order.id])).rejects.toThrow(/permission denied|append-only/);
    // An order with history cannot be deleted either (anonymise instead, #165).
    await expect(q("delete from orders where id = $1", [order.id])).rejects.toThrow(/order_events_order_id_orders_id_fk/);
  });

  describe("tracking tokens and delivery codes (#102)", () => {
    const hex = (c: string) => c.repeat(64);

    it("stores only a SHA-256 hex digest per token, linked to an order, expiring later", async () => {
      const order = await insertOrder(`${run}-T1`);
      const { db, trackingTokensTable } = dbModule;
      const tokenHash = `${hex("a").slice(0, 60)}${Date.now().toString(16).slice(-4)}`;
      const [token] = await db.insert(trackingTokensTable).values({ tokenHash, orderId: order.id }).returning();
      expect(token.expiresAt).toBeNull();
      await q("update tracking_tokens set expires_at = now() + interval '7 days' where token_hash = $1", [tokenHash]);

      expect(await violated(db.insert(trackingTokensTable).values({ tokenHash: "not-a-digest", orderId: order.id }))).toBe(
        "tracking_tokens_hash_format",
      );
      expect(await violated(db.insert(trackingTokensTable).values({ tokenHash: hex("A"), orderId: order.id }))).toBe(
        "tracking_tokens_hash_format",
      );
      expect(await violated(db.insert(trackingTokensTable).values({ tokenHash: hex("b"), orderId: crypto.randomUUID() }))).toBe(
        "tracking_tokens_order_id_orders_id_fk",
      );
      // The runtime role may purge expired tokens.
      await q("delete from tracking_tokens where token_hash = $1", [tokenHash]);
    });

    it("defaults to no delivery code and no attempts; rejects a clear-text code and negative counts", async () => {
      const order = await insertOrder(`${run}-T2`);
      expect(order).toMatchObject({ deliveryCodeHash: null, deliveryCodeAttempts: 0, deliveryCodeLockedAt: null });
      expect(await violated(q("update orders set delivery_code_hash = '1234' where id = $1", [order.id]))).toBe(
        "orders_delivery_code_hash_length",
      );
      expect(await violated(q("update orders set delivery_code_attempts = -1 where id = $1", [order.id]))).toBe(
        "orders_delivery_code_attempts_non_negative",
      );
      const stored = ["scrypt", "s".repeat(22), "h".repeat(43)].join(":");
      await q(
        "update orders set delivery_code_hash = $2, delivery_code_attempts = 5, delivery_code_locked_at = now() where id = $1",
        [order.id, stored],
      );
    });
  });
});
