import type { CourierJob, CourierJobList, OrderStatus } from "@workspace/api-client-react";

/**
 * Today's jobs as last fetched, with when (shown when offline), and whether the cash steps
 * were on then (#451), so they still show offline.
 */
export type CachedJobs = { list: CourierJobList; fetchedAt: string; courierCash?: boolean };

/** Unfinished jobs first, by slot start; then the rest. Stable for equal keys. */
export function sortJobs(items: readonly CourierJob[]): CourierJob[] {
  const done = (s: OrderStatus) => s === "delivered" || s === "returned" || s === "cancelled";
  const start = (j: CourierJob) => (j.slot ? Date.parse(j.slot.startsAt) : Number.MAX_SAFE_INTEGER);
  return [...items].sort((a, b) => Number(done(a.status)) - Number(done(b.status)) || start(a) - start(b));
}

/** The next step a courier takes for a job, as a catalog key suffix, or null when none. */
export function nextStep(status: OrderStatus): "pickUp" | "deliver" | null {
  if (status === "assigned") return "pickUp";
  if (status === "picked_up" || status === "in_transit" || status === "failed_attempt") return "deliver";
  return null;
}

/** Serialise for the cache; parse back, refusing anything that isn't a job list. */
export function toCache(list: CourierJobList, now: Date, courierCash = false): string {
  return JSON.stringify({ list, fetchedAt: now.toISOString(), courierCash } satisfies CachedJobs);
}

export function fromCache(raw: string | null | undefined): CachedJobs | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<CachedJobs>;
    if (!value || typeof value.fetchedAt !== "string" || !value.list || !Array.isArray(value.list.items)) return null;
    return value as CachedJobs;
  } catch {
    return null;
  }
}
