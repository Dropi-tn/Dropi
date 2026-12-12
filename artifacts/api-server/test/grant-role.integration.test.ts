import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Grant/remove role CLI used by the manual workflow (#160). Runs only against a
// migrated throwaway database (CI). Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = promisify(execFile);
const apiServerDir = fileURLToPath(new URL("..", import.meta.url));

describe.skipIf(!hasDb)("grant-role CLI (#160)", () => {
  let dbModule: typeof import("@workspace/db");
  let cli: typeof import("../src/cli/grant-role");
  const prefix = `cli${Date.now()}`;
  let seq = 0;

  const newUser = async (deleted = false) => {
    const uid = `${prefix}u${seq++}`;
    const phone = `+2167${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
    const { rows } = await dbModule.pool.query<{ id: string }>(
      "insert into users (firebase_uid, phone_e164, deleted_at) values ($1, $2, $3) returning id",
      [uid, phone, deleted ? new Date() : null],
    );
    return { uid, id: rows[0].id };
  };
  const roles = async (id: string) =>
    (await dbModule.pool.query<{ role: string }>("select role from user_roles where user_id = $1 order by id", [id])).rows.map(
      (r) => r.role,
    );
  const audits = async (id: string) =>
    (
      await dbModule.pool.query<{ action: string; summary: Record<string, unknown>; actor_role: string }>(
        "select action, summary, actor_role from audit_events where entity_type = 'user' and entity_id = $1 order by id",
        [id],
      )
    ).rows;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    cli = await import("../src/cli/grant-role");
  });

  afterAll(async () => {
    await dbModule.pool.query("delete from user_roles where user_id in (select id from users where firebase_uid like $1)", [
      `${prefix}%`,
    ]);
    await dbModule.pool.query("delete from users where firebase_uid like $1", [`${prefix}%`]);
    await dbModule.pool.end();
  });

  it("grants a role once (re-running is a no-op) and audits it with the operator", async () => {
    const user = await newUser();
    const first = await cli.changeRole({ uid: user.uid, role: "ops", action: "grant", operator: "Bouchiba43" });
    const again = await cli.changeRole({ uid: user.uid, role: "ops", action: "grant", operator: "Bouchiba43" });
    expect([first.changed, again.changed]).toEqual([true, false]);
    expect(await roles(user.id)).toEqual(["ops"]);
    expect(await audits(user.id)).toEqual([
      {
        action: "role.grant",
        actor_role: "system",
        summary: { role: "ops", shopId: null, via: "github-workflow", githubLogin: "Bouchiba43" },
      },
    ]);
  });

  it("removes a role and ends the user's sessions", async () => {
    const user = await newUser();
    await cli.changeRole({ uid: user.uid, role: "courier", action: "grant", operator: "Bouchiba43" });
    const removed = await cli.changeRole({ uid: user.uid, role: "courier", action: "remove", operator: "Bouchiba43" });
    expect(removed.changed).toBe(true);
    expect(await roles(user.id)).toEqual([]);
    const { rows } = await dbModule.pool.query("select tokens_valid_after is not null as revoked from users where id = $1", [
      user.id,
    ]);
    expect(rows[0].revoked).toBe(true);
    expect((await audits(user.id)).map((a) => a.action)).toEqual(["role.grant", "role.remove", "session.revoke"]);
    expect((await cli.changeRole({ uid: user.uid, role: "courier", action: "remove", operator: "Bouchiba43" })).changed).toBe(
      false,
    );
  });

  it.each([
    [{ role: "customer" }, /ROLE_NAME/],
    [{ role: "shop_member" }, /ROLE_NAME/],
    [{ action: "delete" }, /ROLE_ACTION/],
    [{ uid: "x'; drop table users; --" }, /ROLE_UID/],
    [{ operator: "" }, /ROLE_OPERATOR/],
  ])("rejects invalid input %j", async (override, message) => {
    const user = await newUser();
    await expect(
      cli.changeRole({ uid: user.uid, role: "ops", action: "grant", operator: "Bouchiba43", ...override }),
    ).rejects.toThrow(message);
    expect(await roles(user.id)).toEqual([]);
  });

  it("refuses unknown and deleted users", async () => {
    await expect(
      cli.changeRole({ uid: `${prefix}nobody`, role: "ops", action: "grant", operator: "Bouchiba43" }),
    ).rejects.toThrow(/No active Dropi user/);
    const deleted = await newUser(true);
    await expect(cli.changeRole({ uid: deleted.uid, role: "ops", action: "grant", operator: "Bouchiba43" })).rejects.toThrow(
      /No active Dropi user/,
    );
  });

  // Two cold `pnpm exec tsx` starts: own budget, as in flags.integration.test.ts.
  it("runs as a command (the workflow's entry point) and exits non-zero on errors", { timeout: 30_000 }, async () => {
    const user = await newUser();
    const env = { ...process.env, ROLE_UID: user.uid, ROLE_NAME: "support", ROLE_ACTION: "grant", ROLE_OPERATOR: "Bouchiba43" };
    const ok = await run("pnpm", ["exec", "tsx", "src/cli/grant-role.ts"], { cwd: apiServerDir, env });
    expect(ok.stdout).toContain(`Role support granted to user ${user.id} (audited).`);
    expect(ok.stdout).not.toContain(user.uid);

    await expect(
      run("pnpm", ["exec", "tsx", "src/cli/grant-role.ts"], { cwd: apiServerDir, env: { ...env, ROLE_NAME: "root" } }),
    ).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("::error::ROLE_NAME") });
  });
});
