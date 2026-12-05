import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

// The pool is created on first use, not at import time: the Firebase CLI loads
// the Cloud Functions bundle to discover functions while no secrets (and so no
// DATABASE_URL) are available, and an import-time throw would break deploys.

let poolInstance: pg.Pool | undefined;
let dbInstance: NodePgDatabase<typeof schema> | undefined;

export function getPool(): pg.Pool {
  if (!poolInstance) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        "DATABASE_URL must be set. Did you forget to provision a database?",
      );
    }
    poolInstance = new Pool({
      connectionString,
      // Small pool: each Cloud Functions instance serves one request at a time
      // (256 MiB = fractional CPU) and Neon's pooler multiplexes the rest.
      max: Number(process.env.PG_POOL_MAX ?? 2),
      idleTimeoutMillis: 10_000,
      // Neon may need ~1s to wake a suspended compute.
      connectionTimeoutMillis: 10_000,
    });
    // Neon closes idle connections when it suspends; never crash on that.
    poolInstance.on("error", (err) => {
      console.error("Postgres pool error (connection will be replaced)", err);
    });
  }
  return poolInstance;
}

export function getDb(): NodePgDatabase<typeof schema> {
  if (!dbInstance) {
    dbInstance = drizzle(getPool(), { schema });
  }
  return dbInstance;
}

// Backwards-compatible lazy exports: existing `db.insert(...)` / `pool.query(...)`
// call sites keep working and only connect when first used.
function lazy<T extends object>(resolve: () => T): T {
  return new Proxy({} as T, {
    get(_target, property) {
      const target = resolve();
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export const pool: pg.Pool = lazy(getPool);
export const db: NodePgDatabase<typeof schema> = lazy(getDb);

export * from "./schema";
