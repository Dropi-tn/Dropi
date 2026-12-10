import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Constraints of the couriers table (#157) on a migrated throwaway database (CI).
// Never point at production. Refusing inactive couriers at assignment is tested with
// the assignment endpoint (#158), which does not exist yet.
const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("couriers (#157)", () => {
  let dbModule: typeof import("@workspace/db");
  const run = `t${Date.now()}`;
  // Unique per run so parallel or repeated runs never collide.
  const phonePrefix = `+2169${String(Date.now()).slice(-6)}`;
  const phone = (n: number) => `${phonePrefix}${n}`;
  let userId: string;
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
  const courier = async (name: string, phoneE164: string, extra: { user_id?: string; active?: boolean } = {}) =>
    (
      await q<{ id: string; active: boolean }>(
        "insert into couriers (name, phone_e164, user_id, active) values ($1, $2, $3, coalesce($4, true)) returning id, active",
        [name, phoneE164, extra.user_id ?? null, extra.active ?? null],
      )
    ).rows[0];

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    userId = (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-courier`])).rows[0]
      .id;
  });

  afterAll(async () => {
    await q("delete from couriers where name like $1", [`${run}%`]);
    await q("delete from users where id = $1", [userId]);
    await dbModule?.pool.end();
  });

  it("creates an active courier without a user account (ops-assisted pilot)", async () => {
    const row = await courier(`${run} Sami`, phone(1));
    expect(row.active).toBe(true);
  });

  it("phone numbers are unique and E.164", async () => {
    await courier(`${run} Ali`, phone(2));
    expect(await pgCode(courier(`${run} Ali bis`, phone(2)))).toMatchObject({
      code: "23505",
      constraint: "couriers_phone_e164_unique",
    });
    expect(await pgCode(courier(`${run} Bad`, "22123456"))).toMatchObject({
      code: "23514",
      constraint: "couriers_phone_e164_format",
    });
  });

  it("a user account is linked to at most one courier", async () => {
    await courier(`${run} Linked`, phone(3), { user_id: userId });
    expect(await pgCode(courier(`${run} Linked bis`, phone(4), { user_id: userId }))).toMatchObject({
      code: "23505",
      constraint: "couriers_user_id_unique",
    });
  });

  it("requires a name", async () => {
    expect(await pgCode(courier("  ", phone(5)))).toMatchObject({ code: "23514", constraint: "couriers_name_not_blank" });
  });

  it("deactivation keeps the row, and it drops out of the active list", async () => {
    const row = await courier(`${run} Former`, phone(6));
    await q("update couriers set active = false, updated_at = now() where id = $1", [row.id]);
    const active = await q<{ id: string }>("select id from couriers where active and name like $1", [`${run}%`]);
    expect(active.rows.map((r) => r.id)).not.toContain(row.id);
    expect((await q("select active from couriers where id = $1", [row.id])).rows[0]).toEqual({ active: false });
  });
});
