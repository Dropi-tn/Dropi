import type { CourierJobList } from "@workspace/api-client-react";
import { openDb as open } from "../db";
import { fromCache, toCache, type CachedJobs } from "./logic";

// Today's job list cached on the phone (ADR 0014 §6), so it shows offline after one sync.
// One row; the offline action queue (#174) is the action_queue table (queue/store.ts). The cache holds the
// recipients' names, phones and landmarks of the courier's unfinished jobs: it is
// cleared on sign-out and replaced on every successful fetch (retention register).

export async function saveJobs(list: CourierJobList, courierCash = false, now = new Date()): Promise<void> {
  const d = await open();
  await d.runAsync("insert or replace into job_cache (id, body) values (1, ?)", toCache(list, now, courierCash));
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
