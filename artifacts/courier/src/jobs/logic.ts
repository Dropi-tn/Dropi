import type { CourierJob, CourierJobList, CourierStatusInput, OrderStatus } from "@workspace/api-client-react";
import { courierMoves, returnIsNext } from "../queue/logic";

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

/**
 * The groups of the job list, in the order a courier works through them (pick up, deliver,
 * retry or return), finished jobs last. Values are catalog key suffixes.
 */
export type JobGroup = "pickUp" | "deliver" | "attempts" | "done";
export const JOB_GROUPS: readonly JobGroup[] = ["pickUp", "deliver", "attempts", "done"];

export function groupOf(status: OrderStatus): JobGroup {
  if (status === "assigned") return "pickUp";
  if (status === "picked_up" || status === "in_transit") return "deliver";
  if (status === "failed_attempt") return "attempts";
  return "done";
}

/** Non-empty groups with their jobs, each sorted by slot start (sortJobs). */
export function groupJobs<J extends CourierJob>(items: readonly J[]): { group: JobGroup; data: J[] }[] {
  return JOB_GROUPS.map((group) => ({
    group,
    data: sortJobs(items.filter((j) => groupOf(j.status) === group)) as J[],
  })).filter((g) => g.data.length > 0);
}

type Place = Pick<CourierJob["pickup"], "area" | "delegation" | "governorate">;

/** Where a stop is, in two words at most (area or delegation, then governorate). No street. */
export function areaOf(stop: Place): string {
  return [stop.area ?? stop.delegation, stop.governorate].filter(Boolean).join(", ");
}

/**
 * An amount the courier collects, as the server computed it (ADR 0025): never added up or
 * split here. `pickup`: from the sender before taking the parcel; `delivery`: from the
 * recipient; `return`: from the sender at hand-back; `ifReturned`: the same, should the
 * parcel go back.
 */
/**
 * The size limits of each parcel size, as the booking shows them (BookPage, cards of #508).
 * The courier checks the parcel against them at pickup (runbook §3a, #540).
 */
export const SIZE_DIMS: Record<CourierJob["size"], string> = {
  small: "30 × 20 × 10",
  medium: "40 × 30 × 20",
  large: "60 × 40 × 40",
};

export type Collect = { at: "pickup" | "delivery" | "return" | "ifReturned"; millimes: number };

/**
 * What to collect on a job, the next one first. `cash`: whether cash is recorded in the
 * app (#451), which keeps the pickup amount visible past the pickup until it is recorded.
 */
export function amountsFor(job: CourierJob, cash: boolean): Collect[] {
  const active = courierMoves(job).length > 0;
  const back = returnIsNext(job);
  const out: Collect[] = [];
  // One amount at each end (ADR 0025). At pickup: what the sender pays, until it is recorded.
  const atPickup = job.pickupFeeCollectedAt ? 0 : job.collectAtPickupMillimes;
  if (atPickup > 0 && (job.status === "assigned" || (cash && active))) out.push({ at: "pickup", millimes: atPickup });
  // Not once the parcel can only go back (#468): the return fee is then the one amount.
  if (job.collectAtDeliveryMillimes > 0 && active && !back) out.push({ at: "delivery", millimes: job.collectAtDeliveryMillimes });
  if (job.collectAtReturnMillimes > 0) out.push({ at: back ? "return" : "ifReturned", millimes: job.collectAtReturnMillimes });
  const first = job.status === "assigned" ? "pickup" : back ? "return" : "delivery";
  return out.sort((a, b) => Number(b.at === first) - Number(a.at === first));
}

/**
 * The next move on a job, the one the big button makes, as a catalog key suffix of
 * `courier.action.*` / `courier.next.*` (`retry` after a failed attempt), or null.
 */
export function nextMove(job: Parameters<typeof courierMoves>[0]): CourierStatusInput["to"] | "retry" | null {
  const to = courierMoves(job)[0];
  if (!to) return null;
  return to === "in_transit" && job.status === "failed_attempt" ? "retry" : to;
}
