import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Runs only against a migrated throwaway database (CI). Never point at production.
// Guards #57: the nightly backup connects as `dropi_backup` (0013_backup_role.sql).
// It must read every table and sequence, including tables added by later migrations
// (default privileges), and must not be able to change anything.
const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("read-only backup role dropi_backup", () => {
  let dbModule: typeof import("@workspace/db");

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
  });

  afterAll(async () => {
    await dbModule?.pool.end();
  });

  it("can read every table, the migration bookkeeping included, and write none", async () => {
    const { rows } = await dbModule.pool.query<{ tablename: string; sel: boolean; write: boolean }>(
      `select tablename,
              has_table_privilege('dropi_backup', format('%I.%I', schemaname, tablename), 'SELECT') as sel,
              has_table_privilege('dropi_backup', format('%I.%I', schemaname, tablename), 'INSERT, UPDATE, DELETE, TRUNCATE') as write
         from pg_tables where schemaname = 'public' order by tablename`,
    );
    expect(rows.map((r) => r.tablename)).toContain("__drizzle_migrations");
    expect(rows.filter((r) => !r.sel).map((r) => r.tablename)).toEqual([]);
    expect(rows.filter((r) => r.write).map((r) => r.tablename)).toEqual([]);
  });

  it("can read every sequence but not advance it", async () => {
    const { rows } = await dbModule.pool.query<{ sequencename: string; sel: boolean; usage: boolean }>(
      `select sequencename,
              has_sequence_privilege('dropi_backup', format('%I.%I', schemaname, sequencename), 'SELECT') as sel,
              has_sequence_privilege('dropi_backup', format('%I.%I', schemaname, sequencename), 'USAGE, UPDATE') as usage
         from pg_sequences where schemaname = 'public'`,
    );
    expect(rows.filter((r) => !r.sel || r.usage).map((r) => r.sequencename)).toEqual([]);
  });

  it("cannot create objects and has no elevated attributes", async () => {
    const { rows } = await dbModule.pool.query(
      `select has_schema_privilege('dropi_backup', 'public', 'CREATE') as can_create,
              (select rolsuper or rolcreaterole or rolcreatedb or rolbypassrls from pg_roles where rolname = 'dropi_backup') as elevated`,
    );
    expect(rows[0]).toEqual({ can_create: false, elevated: false });
  });
});
