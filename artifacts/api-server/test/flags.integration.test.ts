import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Feature flags against a migrated throwaway Postgres (#75). Never production.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = promisify(execFile);
const apiServerDir = fileURLToPath(new URL("..", import.meta.url));

describe.skipIf(!hasDb)("runtime_config (#75)", () => {
  let dbModule: typeof import("@workspace/db");
  let flagsModule: typeof import("../src/lib/flags");
  let cli: typeof import("../src/cli/set-config");

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    flagsModule = await import("../src/lib/flags");
    cli = await import("../src/cli/set-config");
  });
  beforeEach(async () => {
    await dbModule.pool.query("delete from runtime_config");
  });
  afterAll(async () => {
    await dbModule.pool.query("delete from runtime_config");
    await dbModule.pool.end();
  });

  const audits = async () =>
    (
      await dbModule.pool.query<{ action: string; entity_id: string; summary: Record<string, unknown> }>(
        "select action, entity_id, summary from audit_events where entity_type = 'runtime_config' order by id desc limit 1",
      )
    ).rows[0];

  it("flipping a flag takes effect within the cache TTL", async () => {
    let t = 0;
    const reader = flagsModule.createFlagReader({ now: () => t });
    expect((await reader.get()).booking).toBe(false);
    await cli.changeConfig({ key: "booking", value: "true", operator: "Bouchiba43" });
    t = flagsModule.FLAGS_TTL_MS - 1;
    expect((await reader.get()).booking).toBe(false); // cached
    t = flagsModule.FLAGS_TTL_MS;
    expect((await reader.get()).booking).toBe(true); // within one TTL
  });

  it("audits each change with from/to and the operator; re-running is a no-op", async () => {
    const first = await cli.changeConfig({ key: "pilot_cities", value: '["tunis","ariana"]', operator: "Bouchiba43" });
    expect(first).toMatchObject({ changed: true, from: null, to: ["tunis", "ariana"] });
    expect(await audits()).toMatchObject({
      action: "config.set",
      entity_id: "pilot_cities",
      summary: { key: "pilot_cities", from: null, to: ["tunis", "ariana"], githubLogin: "Bouchiba43" },
    });
    expect((await cli.changeConfig({ key: "pilot_cities", value: '["tunis","ariana"]', operator: "Bouchiba43" })).changed).toBe(
      false,
    );
    const reset = await cli.changeConfig({ key: "pilot_cities", value: "default", operator: "Bouchiba43" });
    expect(reset).toMatchObject({ changed: true, to: null });
    expect((await dbModule.pool.query("select count(*)::int as n from runtime_config")).rows[0].n).toBe(0);
  });

  it.each([
    [{ key: "nope" }, /CONFIG_KEY/],
    [{ value: "yes" }, /JSON/],
    [{ value: '"true"' }, /not valid/],
    [{ key: "pilot_cities", value: '["Tunis"]' }, /not valid/],
    [{ operator: "" }, /CONFIG_OPERATOR/],
  ])("rejects %j and writes nothing", async (override, message) => {
    await expect(cli.changeConfig({ key: "booking", value: "true", operator: "Bouchiba43", ...override })).rejects.toThrow(
      message,
    );
    expect((await dbModule.pool.query("select count(*)::int as n from runtime_config")).rows[0].n).toBe(0);
  });

  // Two cold `pnpm exec tsx` starts (each compiles the CLI): close to vitest's 5 s
  // default on a loaded CI runner, so this test gets its own budget.
  it("runs as a command (the workflow's entry point)", { timeout: 30_000 }, async () => {
    const env = { ...process.env, CONFIG_KEY: "live_map", CONFIG_VALUE: "true", CONFIG_OPERATOR: "Bouchiba43" };
    const ok = await run("pnpm", ["exec", "tsx", "src/cli/set-config.ts"], { cwd: apiServerDir, env });
    expect(ok.stdout).toContain("live_map: default -> true (audited)");
    await expect(
      run("pnpm", ["exec", "tsx", "src/cli/set-config.ts"], { cwd: apiServerDir, env: { ...env, CONFIG_KEY: "root" } }),
    ).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("::error::CONFIG_KEY") });
  });
});
