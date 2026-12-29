import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Constraints of zones, price_tables, prices and slots (#99) on a migrated
// throwaway database (CI). Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("zones, price tables, prices and slots (#99)", () => {
  let dbModule: typeof import("@workspace/db");
  const run = `t${Date.now()}`;
  let zoneA: string;
  let zoneB: string;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const pgCode = async (p: Promise<unknown>) => {
    try {
      await p;
      return null;
    } catch (err) {
      return { code: (err as { code?: string }).code, constraint: (err as { constraint?: string }).constraint };
    }
  };
  const zone = async (suffix: string) =>
    (
      await q<{ id: string }>(
        "insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Zone', 'منطقة', 'Zone') returning id",
        [`${run}-${suffix}`],
      )
    ).rows[0].id;
  const priceTable = async (status: string) =>
    (await q<{ id: string }>("insert into price_tables (name, status) values ($1, $2) returning id", [run, status])).rows[0].id;
  const slot = async (capacity: number, hour: number) =>
    (
      await q<{ id: string }>("insert into slots (zone_id, starts_at, ends_at, capacity) values ($1, $2, $3, $4) returning id", [
        zoneA,
        `2030-01-01T${hour}:00:00Z`,
        `2030-01-01T${hour + 1}:00:00Z`,
        capacity,
      ])
    ).rows[0].id;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    zoneA = await zone("a");
    zoneB = await zone("b");
  });

  afterAll(async () => {
    await q("delete from price_tables where name = $1", [run]); // cascades to prices
    await q("delete from slots where zone_id in (select id from zones where code like $1)", [`${run}-%`]);
    await q("delete from zones where code like $1", [`${run}-%`]);
    await dbModule?.pool.end();
  });

  it("zone codes are unique and lowercase", async () => {
    expect(await pgCode(zone("a"))).toMatchObject({ code: "23505", constraint: "zones_code_unique" });
    expect(await pgCode(zone("Upper"))).toMatchObject({ code: "23514", constraint: "zones_code_format" });
  });

  it("only one active price table is possible", async () => {
    const first = await priceTable("active");
    expect(await pgCode(priceTable("active"))).toMatchObject({ code: "23505", constraint: "price_tables_one_active" });
    // Drafts and archives are unlimited; switching active is one transaction (#140).
    const draft = await priceTable("draft");
    await priceTable("archived");
    const client = await dbModule.pool.connect();
    try {
      await client.query("begin");
      await client.query("update price_tables set status = 'archived' where id = $1", [first]);
      await client.query("update price_tables set status = 'active', activated_at = now() where id = $1", [draft]);
      await client.query("commit");
    } finally {
      client.release();
    }
    const { rows } = await q<{ id: string }>("select id from price_tables where status = 'active'");
    expect(rows.map((r) => r.id)).toEqual([draft]);
    expect(await pgCode(priceTable("published"))).toMatchObject({ code: "23514" });
  });

  it("prices: integer millimes >= 0, one per zone pair and size, real zones only", async () => {
    const table = await priceTable("draft");
    const insert = (from: string, to: string, size: string, amount: number) =>
      q("insert into prices (price_table_id, from_zone_id, to_zone_id, size, amount_millimes) values ($1, $2, $3, $4, $5)", [
        table,
        from,
        to,
        size,
        amount,
      ]);
    await insert(zoneA, zoneB, "small", 7500);
    expect(await pgCode(insert(zoneA, zoneB, "small", 8000))).toMatchObject({ code: "23505" });
    expect(await pgCode(insert(zoneA, zoneB, "medium", -1))).toMatchObject({ constraint: "prices_amount_non_negative" });
    expect(await pgCode(insert(zoneA, zoneB, "medium", 7.5))).toMatchObject({ code: "22P02" }); // not an integer
    expect(await pgCode(insert(zoneA, "00000000-0000-0000-0000-000000000000", "small", 1))).toMatchObject({ code: "23503" });
  });

  it("prices: one per zone pair, size and weight bracket; old rows read w2 (#466)", async () => {
    const table = await priceTable("draft");
    const insert = (size: string, weight: string | null, amount: number) =>
      weight === null
        ? q("insert into prices (price_table_id, from_zone_id, to_zone_id, size, amount_millimes) values ($1, $2, $3, $4, $5)", [
            table,
            zoneA,
            zoneB,
            size,
            amount,
          ])
        : q(
            "insert into prices (price_table_id, from_zone_id, to_zone_id, size, weight_bracket, amount_millimes) values ($1, $2, $3, $4, $5, $6)",
            [table, zoneA, zoneB, size, weight, amount],
          );
    await insert("small", null, 7000); // written as before #466
    expect(await pgCode(insert("small", "w2", 7100))).toMatchObject({ code: "23505", constraint: "prices_pkey" });
    await insert("small", "w5", 8000);
    await insert("small", "w20", 13_000);
    expect(await pgCode(insert("small", "W 5", 1))).toMatchObject({ constraint: "prices_weight_bracket_format" });
    const { rows } = await q(
      "select weight_bracket, amount_millimes from prices where price_table_id = $1 order by amount_millimes",
      [table],
    );
    // Quotes and orders made before #466 read the lightest bracket too.
    const defaults = await q(
      "select table_name, column_default from information_schema.columns where column_name = 'weight_bracket' and table_name in ('quotes', 'orders') order by table_name",
    );
    expect(defaults.rows).toEqual([
      { table_name: "orders", column_default: "'w2'::text" },
      { table_name: "quotes", column_default: "'w2'::text" },
    ]);
    expect(rows).toEqual([
      { weight_bracket: "w2", amount_millimes: 7000 },
      { weight_bracket: "w5", amount_millimes: 8000 },
      { weight_bracket: "w20", amount_millimes: 13_000 },
    ]);
  });

  it("overbooking is impossible via constraint, even with concurrent bookings", async () => {
    const id = await slot(3, 8);
    expect(await pgCode(q("update slots set booked = 4 where id = $1", [id]))).toMatchObject({
      constraint: "slots_booked_within_capacity",
    });
    // 10 concurrent bookings of a 3-place slot with the documented guarded increment.
    const results = await Promise.all(
      Array.from({ length: 10 }, () => q("update slots set booked = booked + 1 where id = $1 and booked < capacity", [id])),
    );
    expect(results.filter((r) => r.rowCount === 1)).toHaveLength(3);
    expect((await q<{ booked: number }>("select booked from slots where id = $1", [id])).rows[0].booked).toBe(3);
    // Even an unguarded increment past capacity fails, and capacity can't drop below booked.
    expect(await pgCode(q("update slots set booked = booked + 1 where id = $1", [id]))).toMatchObject({ code: "23514" });
    expect(await pgCode(q("update slots set capacity = 2 where id = $1", [id]))).toMatchObject({ code: "23514" });
  });

  it("slots: end after start, one slot per zone and start time", async () => {
    await slot(1, 10);
    expect(await pgCode(slot(1, 10))).toMatchObject({ constraint: "slots_zone_start_unique" });
    expect(
      await pgCode(
        q("insert into slots (zone_id, starts_at, ends_at, capacity) values ($1, '2030-01-02T10:00Z', '2030-01-02T09:00Z', 1)", [
          zoneA,
        ]),
      ),
    ).toMatchObject({ constraint: "slots_time_order" });
  });
});
