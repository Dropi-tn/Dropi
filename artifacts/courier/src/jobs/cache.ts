import * as SQLite from "expo-sqlite";
import type { CourierJobList } from "@workspace/api-client-react";
import { fromCache, toCache, type CachedJobs } from "./logic";

// Today's job list cached on the phone (ADR 0014 §6), so it shows offline after one sync.
// One row; the offline action queue (#174) gets its own table. The cache holds the
// recipients' names, phones and landmarks of the courier's unfinished jobs: it is
// cleared on sign-out and replaced on every successful fetch (retention register).

let db: SQLite.SQLiteDatabase | null = null;

async function open(): Promise<SQLite.SQLiteDatabase> {
  if (!db) {
    db = await SQLite.openDatabaseAsync("courier.db");
    await db.execAsync("create table if not exists job_cache (id integer primary key check (id = 1), body text not null)");
  }
  return db;
}

export async function saveJobs(list: CourierJobList, now = new Date()): Promise<void> {
  const d = await open();
  await d.runAsync("insert or replace into job_cache (id, body) values (1, ?)", toCache(list, now));
}

export async function loadJobs(): Promise<CachedJobs | null> {
  const d = await open();
  const row = await d.getFirstAsync<{ body: string }>("select body from job_cache where id = 1");
  return fromCache(row?.body);
}

export async function clearJobs(): Promise<void> {
  const d = await open();
  await d.runAsync("delete from job_cache");
}
