import * as SQLite from "expo-sqlite";

// The app's one SQLite file (ADR 0014 §6): today's job cache and the offline action queue.
let db: Promise<SQLite.SQLiteDatabase> | null = null;

export function openDb(): Promise<SQLite.SQLiteDatabase> {
  db ??= (async () => {
    const d = await SQLite.openDatabaseAsync("courier.db");
    await d.execAsync(`
      create table if not exists job_cache (id integer primary key check (id = 1), body text not null);
      create table if not exists action_queue (
        key text primary key,
        seq integer not null unique,
        payload text not null,
        created_at text not null,
        state text not null check (state in ('queued', 'sending', 'conflict')),
        attempts integer not null default 0,
        next_attempt_at text,
        error text
      );`);
    return d;
  })();
  return db;
}
