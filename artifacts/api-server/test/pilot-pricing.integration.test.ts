import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The pilot pricing seed (#142, lib/db/seed/pilot-pricing.sql) on a migrated throwaway
// Postgres: it is idempotent, and once its draft table is activated, a quote for every
// zone pair, size and weight bracket equals the signed-off price sheet (test/fixtures/pilot-price-sheet.csv).
// Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);
const root = path.resolve(import.meta.dirname, "../../..");
const seedSql = readFileSync(path.join(root, "lib/db/seed/pilot-pricing.sql"), "utf8");
const sheet = readFileSync(path.join(import.meta.dirname, "fixtures/pilot-price-sheet.csv"), "utf8")
  .trim()
  .split("\n")
  .slice(1)
  .map((line) => {
    const [from, to, size, weightBracket, amount] = line.split(",");
    return {
      from,
      to,
      size: size as "small" | "medium" | "large",
      weightBracket: weightBracket as "w2" | "w5" | "w10" | "w20",
      amount: Number(amount),
    };
  });
const TABLE = "Pilot Grand Tunis 2026-12";

describe.skipIf(!hasDb)("pilot pricing seed (#142)", () => {
  let dbModule: typeof import("@workspace/db");
  let quotes: typeof import("../src/lib/quotes");
  let flagsModule: typeof import("../src/lib/flags");
  let userId: string;
  let previouslyActive: string[] = [];
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const counts = async () =>
    (
      await q<{ zones: string; tables: string; cells: string }>(
        `select (select count(*) from zones where code in ('tunis', 'ariana', 'ben-arous', 'manouba')) as zones,
                (select count(*) from price_tables where name = $1) as tables,
                (select count(*) from prices p join price_tables t on t.id = p.price_table_id where t.name = $1) as cells`,
        [TABLE],
      )
    ).rows[0];

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    quotes = await import("../src/lib/quotes");
    flagsModule = await import("../src/lib/flags");
    userId = (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`seed142-${Date.now()}`]))
      .rows[0].id;
  });

  afterAll(async () => {
    if (!dbModule) return;
    await q("delete from quotes where user_id = $1", [userId]);
    await q("delete from users where id = $1", [userId]);
    await q("delete from price_tables where name = $1", [TABLE]);
    await q("delete from zones where code in ('tunis', 'ariana', 'ben-arous', 'manouba')");
    await q("update price_tables set status = 'active' where id = any($1::uuid[])", [previouslyActive]);
    await dbModule.pool.end();
  });

  it("is idempotent: a second run changes nothing", async () => {
    await q(seedSql);
    const first = await counts();
    await q(seedSql);
    expect(await counts()).toEqual(first);
    expect(first).toEqual({ zones: "4", tables: "1", cells: String(sheet.length) });
    expect(sheet).toHaveLength(4 * 4 * 3 * 4); // zones × zones × sizes × weight brackets (#466)
  });

  it("each zone covers its own governorate (#490)", async () => {
    const { rows } = await q<{ code: string; governorates: string[] }>(
      "select code, governorates from zones where code in ('tunis', 'ariana', 'ben-arous', 'manouba') order by sort_order",
    );
    expect(rows).toEqual([
      { code: "tunis", governorates: ["Tunis"] },
      { code: "ariana", governorates: ["Ariana"] },
      { code: "ben-arous", governorates: ["Ben Arous"] },
      { code: "manouba", governorates: ["Manouba"] },
    ]);
  });

  it("creates a draft, and never rewrites a table once it is active", async () => {
    expect((await q<{ status: string }>("select status from price_tables where name = $1", [TABLE])).rows[0].status).toBe(
      "draft",
    );
    previouslyActive = (
      await q<{ id: string }>("update price_tables set status = 'archived' where status = 'active' returning id")
    ).rows.map((r) => r.id);
    await q("update price_tables set status = 'active', activated_at = now() where name = $1", [TABLE]);
    await q("update prices set amount_millimes = 1 where price_table_id = (select id from price_tables where name = $1)", [
      TABLE,
    ]);
    await q(seedSql);
    const { rows } = await q<{ n: string }>(
      "select count(*) as n from prices p join price_tables t on t.id = p.price_table_id where t.name = $1 and p.amount_millimes = 1",
      [TABLE],
    );
    expect(rows[0].n).toBe(String(sheet.length));
    // Put the reviewed amounts back for the next test (as if the draft had been activated as seeded).
    await q("update price_tables set status = 'draft', activated_at = null where name = $1", [TABLE]);
    await q(seedSql);
    await q("update price_tables set status = 'active', activated_at = now() where name = $1", [TABLE]);
  });

  it("quotes every zone pair, size and weight bracket at the price sheet's amount", async () => {
    // Booking open on the four pilot zones (passed directly: no shared runtime_config writes).
    const flags = { ...flagsModule.defaultFlags(), booking: true, pilot_cities: ["tunis", "ariana", "ben-arous", "manouba"] };
    for (const row of sheet) {
      const quote = await quotes.createQuote(
        userId,
        { pickup: { zoneCode: row.from }, delivery: { zoneCode: row.to }, size: row.size, weightBracket: row.weightBracket },
        flags,
      );
      expect({ ...row, quoted: quote.totalMillimes }).toEqual({ ...row, quoted: row.amount });
    }
  });
});
