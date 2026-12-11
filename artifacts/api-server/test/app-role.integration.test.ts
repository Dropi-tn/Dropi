import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Runs only against a migrated throwaway database (CI). Never point at production.
// Guards #64: every table and sequence created by a migration must be usable by
// the restricted runtime role `dropi_app` (default privileges from 0001_app_role.sql),
// otherwise production would return 500 for that table while tests as the owner pass.
const hasDb = Boolean(process.env.DATABASE_URL);

// Owned by the migrator only (0001_app_role.sql revokes it from the app role).
const MIGRATOR_ONLY = new Set(["__drizzle_migrations"]);
// Append-only tables (audit_events in 0002, and any later one) carry a trigger named
// `<table>_no_update_delete`; the app role may only INSERT and SELECT on them. Found
// from the schema, not a list, so the previous code's tests still pass when a new
// append-only table is added (the rollback-compat job runs them on the new schema).
const appendOnlyTables = async (pool: { query: (text: string) => Promise<{ rows: { table: string }[] }> }) =>
  new Set(
    (
      await pool.query(
        `select c.relname as table from pg_trigger t join pg_class c on c.oid = t.tgrelid
          where not t.tgisinternal and t.tgname = c.relname || '_no_update_delete'`,
      )
    ).rows.map((r) => r.table),
  );

describe.skipIf(!hasDb)("restricted app role dropi_app", () => {
  let dbModule: typeof import("@workspace/db");

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
  });

  afterAll(async () => {
    await dbModule?.pool.end();
  });

  it("can SELECT, INSERT, UPDATE and DELETE on every application table (INSERT and SELECT on append-only ones)", async () => {
    const { rows } = await dbModule.pool.query<{ tablename: string; sel: boolean; ins: boolean; upd: boolean; del: boolean }>(
      `select tablename,
              has_table_privilege('dropi_app', format('%I.%I', schemaname, tablename), 'SELECT') as sel,
              has_table_privilege('dropi_app', format('%I.%I', schemaname, tablename), 'INSERT') as ins,
              has_table_privilege('dropi_app', format('%I.%I', schemaname, tablename), 'UPDATE') as upd,
              has_table_privilege('dropi_app', format('%I.%I', schemaname, tablename), 'DELETE') as del
         from pg_tables where schemaname = 'public' order by tablename`,
    );
    const tables = rows.filter((r) => !MIGRATOR_ONLY.has(r.tablename));
    expect(tables.length).toBeGreaterThan(0);
    const APPEND_ONLY = await appendOnlyTables(dbModule.pool);
    expect(APPEND_ONLY.has("audit_events")).toBe(true);
    const broken = tables.filter((r) => !(r.sel && r.ins && (APPEND_ONLY.has(r.tablename) || (r.upd && r.del))));
    expect(broken.map((r) => r.tablename)).toEqual([]);
  });

  it("can use every sequence of an application table", async () => {
    const { rows } = await dbModule.pool.query<{ sequencename: string; ok: boolean }>(
      `select sequencename,
              has_sequence_privilege('dropi_app', format('%I.%I', schemaname, sequencename), 'USAGE')
          and has_sequence_privilege('dropi_app', format('%I.%I', schemaname, sequencename), 'SELECT') as ok
         from pg_sequences where schemaname = 'public' order by sequencename`,
    );
    const sequences = rows.filter((r) => !r.sequencename.startsWith("__drizzle_migrations"));
    expect(sequences.filter((r) => !r.ok).map((r) => r.sequencename)).toEqual([]);
  });

  it("has no DDL, TRUNCATE or access to the migration bookkeeping table", async () => {
    const { rows } = await dbModule.pool.query(
      `select has_schema_privilege('dropi_app', 'public', 'CREATE') as can_create,
              has_table_privilege('dropi_app', 'public.__drizzle_migrations', 'SELECT') as can_read_migrations,
              (select bool_or(has_table_privilege('dropi_app', format('%I.%I', schemaname, tablename), 'TRUNCATE'))
                 from pg_tables where schemaname = 'public') as can_truncate`,
    );
    expect(rows[0]).toEqual({ can_create: false, can_read_migrations: false, can_truncate: false });
  });
});
