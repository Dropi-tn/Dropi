import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Retention job against a migrated throwaway Postgres (#115). Never production.
const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("retention job (#115)", () => {
  let dbModule: typeof import("@workspace/db");
  let retention: typeof import("../src/lib/retention");
  const tag = `ret-${Date.now()}`;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    retention = await import("../src/lib/retention");
    await dbModule.pool.query(
      `insert into waitlist_signups (email, tag, updated_at) values
        ($1, $2, now() - interval '25 months'),
        ($3, $2, now() - interval '23 months'),
        ($4, $2, now())`,
      [`old-${tag}@example.test`, tag, `recent-${tag}@example.test`, `new-${tag}@example.test`],
    );
  });
  afterAll(async () => {
    await dbModule.pool.query("delete from waitlist_signups where tag = $1", [tag]);
    await dbModule.pool.end();
  });

  const rule = () => {
    const base = retention.RETENTION_RULES.find((r) => r.name === "waitlist-24-months")!;
    return [base];
  };
  const mine = async () =>
    (await dbModule.pool.query("select email from waitlist_signups where tag = $1 order by email", [tag])).rows.map(
      (r) => r.email as string,
    );

  it("a dry run counts the expired rows and deletes nothing", async () => {
    const report = await retention.runRetention({ rules: rule(), objectRules: [] });
    expect(report.dryRun).toBe(true);
    expect(report.rules[0]!.expired).toBeGreaterThanOrEqual(1);
    expect(report.rules[0]!.deleted).toBe(0);
    expect(await mine()).toHaveLength(3);
  });

  it("apply deletes only rows older than 24 months and reports the count", async () => {
    const report = await retention.runRetention({ apply: true, rules: rule(), objectRules: [] });
    expect(report.dryRun).toBe(false);
    expect(report.failed).toEqual([]);
    expect(report.rules[0]!.deleted).toBeGreaterThanOrEqual(1);
    expect(await mine()).toEqual([`new-${tag}@example.test`, `recent-${tag}@example.test`]);
  });

  it("respects the per-rule cap and runs again as a no-op", async () => {
    await dbModule.pool.query(
      `insert into waitlist_signups (email, tag, updated_at)
       select 'cap-' || g || '-${tag}@example.test', $1, now() - interval '30 months' from generate_series(1, 5) g`,
      [tag],
    );
    const capped = await retention.runRetention({ apply: true, batchSize: 2, maxPerRule: 3, rules: rule(), objectRules: [] });
    expect(capped.rules[0]!.deleted).toBe(3);
    const rest = await retention.runRetention({ apply: true, batchSize: 2, rules: rule(), objectRules: [] });
    expect(rest.rules[0]!.deleted).toBeGreaterThanOrEqual(2);
    const again = await retention.runRetention({ apply: true, rules: rule(), objectRules: [] });
    expect(again.rules[0]!.deleted).toBe(0);
  });

  it("webhook deliveries older than 30 days are a rule too", () => {
    expect(retention.RETENTION_RULES.map((r) => r.name)).toContain("webhook-deliveries-30-days");
  });
});
