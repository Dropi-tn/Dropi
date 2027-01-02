import type { OrderStatus, TrackedParcel } from "@workspace/api-client-react/fetch";

// Pure rules of the tracking page (#162, ADR 0023): no DOM, unit-tested in logic.test.ts.

/** The token of `/t/<token>` (base64url, at most 64 characters, as TrackingLookupInput), or null. */
export function tokenFromPath(pathname: string): string | null {
  const match = /^\/t\/([A-Za-z0-9_-]{1,64})\/?$/.exec(pathname);
  return match ? match[1] : null;
}

/** Statuses after which nothing changes any more: polling stops. */
export const FINAL_STATUSES: ReadonlySet<OrderStatus> = new Set(["delivered", "returned", "cancelled"]);

/** Statuses shown as a problem (coral) rather than progress. */
export const PROBLEM_STATUSES: ReadonlySet<OrderStatus> = new Set(["failed_attempt", "returned", "cancelled"]);

/**
 * The pickup slot tells the recipient when the parcel leaves: only before pickup. After it, the
 * slot is stale and reads like a delivery time (#576).
 */
export const showsPickupSlot = (status: OrderStatus): boolean => status === "booked" || status === "assigned";

/** Catalog id suffix (camelCase) of a status: `picked_up` → `pickedUp`. */
export const statusKey = (status: OrderStatus): string => status.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** The four steps of the progress bar, in order. */
export const STEPS = ["booked", "picked_up", "in_transit", "delivered"] as const;
export type Step = (typeof STEPS)[number];

/** How far along the progress bar the parcel is: index of the last step reached (0–3). */
export function stepReached(parcel: Pick<TrackedParcel, "status" | "timeline">): number {
  const seen = new Set<OrderStatus>([parcel.status, ...parcel.timeline.map((e) => e.status)]);
  let reached = 0;
  STEPS.forEach((step, i) => {
    if (seen.has(step)) reached = i;
  });
  // A failed attempt means the parcel was out for delivery.
  if (seen.has("failed_attempt")) reached = Math.max(reached, 2);
  return reached;
}

/** Whether the delivery-code hint applies: the parcel is still on its way to the recipient. */
export const showsCodeHint = (status: OrderStatus): boolean =>
  status === "assigned" || status === "picked_up" || status === "in_transit" || status === "failed_attempt";

/** What the recipient still has to pay at delivery, as one amount (ADR 0025); null = nothing to show. */
export const amountToPay = (parcel: Pick<TrackedParcel, "status" | "amountDueMillimes">): number | null =>
  parcel.amountDueMillimes > 0 && !FINAL_STATUSES.has(parcel.status) ? parcel.amountDueMillimes : null;

/** Timeline newest first, for display. */
export const timelineNewestFirst = (parcel: Pick<TrackedParcel, "timeline">) => [...parcel.timeline].reverse();

export type LoadProblem = "notFound" | "rateLimited" | "offline" | "generic";

/** What a failed lookup means for the page. `304` is not a problem: keep the data shown. */
export function classifyError(error: unknown, online: boolean): LoadProblem | "notModified" {
  const status = (error as { status?: unknown } | null)?.status;
  if (status === 304) return "notModified";
  if (status === 404 || status === 400) return "notFound";
  if (status === 429) return "rateLimited";
  if (!online || error instanceof TypeError) return "offline";
  return "generic";
}

export const POLL_MS = 30_000;

/** Delay before the next lookup: Retry-After when rate-limited (capped at 10 minutes), else the polling interval. */
export function nextDelayMs(problem: LoadProblem | null, retryAfter: string | null): number {
  if (problem === "rateLimited") {
    const seconds = Number(retryAfter);
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 600) * 1000 : 5 * 60_000;
  }
  return POLL_MS;
}
