import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// shops and orders.external_ref (#189) on a migrated throwaway Postgres, as the
// runtime role (CI's DATABASE_URL is dropi_app). Never production. Orders stay
// (append-only history); the zone is deactivated afterwards.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `S${Date.now().toString(36).toUpperCase()}`;
const snapshot = JSON.stringify({ governorate: "Tunis", landmark: "L", recipientName: "R", recipientPhoneE164: "+21620000002" });

describe.skipIf(!hasDb)("shops and external references (#189)", () => {
  let dbModule: typeof import("@workspace/db");
  const ids = { customer: "", zone: "", table: "", shopA: "", shopB: "" };
  let n = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const violated = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (err) {
      return (err as { constraint?: string }).constraint ?? (err as Error).message;
    }
    return "no error";
  };
  const order = (shopId: string | null, externalRef: string | null) =>
    q(
      `insert into orders (public_code, customer_id, pickup_zone_id, dropoff_zone_id, pickup, dropoff, size, price_table_id, price_millimes, shop_id, external_ref)
       values ($1, $2, $3, $3, $4, $4, 'small', $5, 7000, $6, $7)`,
      [`${run}-${++n}`, ids.customer, ids.zone, snapshot, ids.table, shopId, externalRef],
    );
  const shop = async (name: string, phone: string | null = null) =>
    (await q<{ id: string }>("insert into shops (name, contact_phone_e164) values ($1, $2) returning id", [name, phone])).rows[0]
      .id;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    ids.customer = (
      await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-c`])
    ).rows[0].id;
    ids.zone = (
      await q<{ id: string }>("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z') returning id", [
        run.toLowerCase(),
      ])
    ).rows[0].id;
    ids.table = (await q<{ id: string }>("insert into price_tables (name) values ($1) returning id", [`${run} t`])).rows[0].id;
    ids.shopA = await shop(`${run} A`, "+21671000000");
    ids.shopB = await shop(`${run} B`);
  });

  afterAll(async () => {
    if (ids.zone) await q("update zones set active = false where id = $1", [ids.zone]);
    await q("update shops set active = false where name like $1", [`${run} %`]);
    await dbModule?.pool.end();
  });

  it("validates shops", async () => {
    expect(await violated(shop("  "))).toBe("shops_name_not_blank");
    expect(await violated(shop(`${run} C`, "71000000"))).toBe("shops_contact_phone_e164_format");
  });

  it("keeps each shop's own order reference unique within that shop", async () => {
    await order(ids.shopA, "WC-1001");
    expect(await violated(order(ids.shopA, "WC-1001"))).toBe("orders_shop_external_ref_unique");
    await order(ids.shopB, "WC-1001"); // another shop may use the same number
    await order(ids.shopA, null); // the reference is optional
    await order(ids.shopA, null);
    await order(null, null); // a customer order without a shop
  });

  it("rejects references without a shop, malformed references, and unknown shops", async () => {
    expect(await violated(order(null, "WC-1"))).toBe("orders_external_ref_format");
    expect(await violated(order(ids.shopA, "has space"))).toBe("orders_external_ref_format");
    expect(await violated(order(ids.shopA, "x".repeat(65)))).toBe("orders_external_ref_format");
    expect(await violated(order(randomUUID(), null))).toBe("orders_shop_id_shops_id_fk");
  });
});
