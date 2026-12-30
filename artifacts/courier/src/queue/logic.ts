import type { CourierJob, CourierJobList, CourierStatusInput } from "@workspace/api-client-react";

// Offline action queue (#174, ADR 0014 §6): every courier action is stored first, with the
// Idempotency-Key it keeps for life, then replayed in order. Pure logic, unit-tested; the
// SQLite table is store.ts and the network loop is runner.ts.

export type ActionState = "queued" | "sending" | "conflict";
/** What the courier did. `version` is the job's version the action expects (ADR 0006). */
export type ActionPayload =
  | { kind: "shiftStart" }
  | { kind: "shiftEnd" }
  | { kind: "status"; orderId: string; publicCode: string; input: CourierStatusInput }
  // Cash (#451, API #180), only while `courierCash` is on. A collection is queued right
  // after its delivery, so it is sent once the order is delivered.
  | { kind: "cashCollection"; orderId: string; publicCode: string; amountMillimes: number }
  // The sender paid the delivery at pickup (#465): queued right after the pickup. No amount:
  // the server records the order's price.
  | { kind: "pickupFee"; orderId: string; publicCode: string }
  | { kind: "cashClose"; countedMillimes: number };

export type QueuedAction = {
  /** The Idempotency-Key (UUID), generated when the action is queued; never changes. */
  key: string;
  seq: number;
  payload: ActionPayload;
  /** Device time of the action. */
  createdAt: string;
  state: ActionState;
  attempts: number;
  /** Earliest time of the next try after a network or server error (ISO). */
  nextAttemptAt: string | null;
  /** Why the server refused it (conflict), as an API error code and reason. */
  error: { code: string; reason: string | null; attemptsLeft: number | null } | null;
};

/** How an answer moves an action: done, retry later, or show it to the courier. */
export type Outcome =
  { kind: "synced" } | { kind: "retry" } | { kind: "conflict"; code: string; reason: string | null; attemptsLeft: number | null };

type ErrorLike = { status?: unknown; data?: unknown };

/**
 * Classifies a send result. Retry (keep the order, back off): network errors, 5xx, 401
 * (token refresh), 408, 425, 426, rate limits other than the locked code, and
 * `idempotency_in_progress` (the first try is still running). Everything else from the
 * API is final for this key: stored with it on the server, so a fix needs a new action.
 */
export function classify(error: unknown): Outcome {
  if (error === null || error === undefined) return { kind: "synced" };
  const e = error as ErrorLike;
  if (typeof e.status !== "number") return { kind: "retry" }; // fetch failed: offline, DNS, timeout
  const data = (e.data ?? {}) as { code?: unknown; details?: { reason?: unknown; attemptsLeft?: unknown } };
  const code = typeof data.code === "string" ? data.code : `http_${e.status}`;
  const reason = typeof data.details?.reason === "string" ? data.details.reason : null;
  const attemptsLeft = typeof data.details?.attemptsLeft === "number" ? data.details.attemptsLeft : null;
  if (
    (e.status >= 500 && code !== "cash_disabled") ||
    e.status === 401 ||
    e.status === 408 ||
    e.status === 425 ||
    e.status === 426
  )
    return { kind: "retry" };
  if (e.status === 409 && code === "idempotency_in_progress") return { kind: "retry" };
  if (e.status === 429 && reason !== "delivery_code_locked") return { kind: "retry" };
  // Cash turned off by ops (#451): retrying would wait forever; show it instead.
  if (e.status === 503 && code === "cash_disabled") return { kind: "conflict", code, reason, attemptsLeft };
  return { kind: "conflict", code, reason, attemptsLeft };
}

/** Backoff after `attempts` failed tries: 5 s, 10 s, 20 s… capped at 5 minutes. */
export function backoffMs(attempts: number): number {
  return Math.min(5_000 * 2 ** Math.max(0, attempts - 1), 300_000);
}

/** The next action to send now, or null. In order; conflicts don't block the rest. */
export function nextToSend(actions: readonly QueuedAction[], now: Date): QueuedAction | null {
  for (const a of [...actions].sort((x, y) => x.seq - y.seq)) {
    if (a.state === "conflict") continue;
    if (a.nextAttemptAt && Date.parse(a.nextAttemptAt) > now.getTime()) return null; // keep the order
    return a;
  }
  return null;
}

/** After a restart: anything left `sending` was cut off; resend it with the same key. */
export function recover(actions: readonly QueuedAction[]): QueuedAction[] {
  return actions.map((a) => (a.state === "sending" ? { ...a, state: "queued" } : a));
}

export const pending = (actions: readonly QueuedAction[]) => actions.filter((a) => a.state !== "conflict");
export const conflicts = (actions: readonly QueuedAction[]) => actions.filter((a) => a.state === "conflict");

/**
 * The jobs as the courier should see them: the last list from the server with the unsent
 * actions applied (status and version), each job marked when it has an action waiting.
 */
export type ShownJob = CourierJob & { pendingActions: number };

export function applyPending(list: CourierJobList, actions: readonly QueuedAction[]): { list: CourierJobList; jobs: ShownJob[] } {
  const waiting = pending(actions).sort((a, b) => a.seq - b.seq);
  let shift = list.shift;
  const jobs: ShownJob[] = list.items.map((j) => ({ ...j, pendingActions: 0 }));
  for (const a of waiting) {
    if (a.payload.kind === "shiftStart") shift = { id: `pending-${a.key}`, startedAt: a.createdAt, endedAt: null };
    else if (a.payload.kind === "shiftEnd") shift = shift ? { ...shift, endedAt: a.createdAt } : shift;
    else if (a.payload.kind === "cashCollection") {
      const job = jobs.find((j) => j.id === (a.payload as { orderId: string }).orderId);
      if (job) job.pendingActions += 1;
    } else if (a.payload.kind === "pickupFee") {
      const job = jobs.find((j) => j.id === (a.payload as { orderId: string }).orderId);
      if (job) {
        job.pickupFeeCollectedAt ??= a.createdAt;
        job.pendingActions += 1;
      }
    } else if (a.payload.kind === "status") {
      const { orderId, input } = a.payload;
      const job = jobs.find((j) => j.id === orderId);
      if (job) {
        job.status = input.to;
        job.version = input.version + 1;
        // A failed attempt waiting to be sent already counts (#468): no retry offered past the last one.
        if (input.to === "failed_attempt") job.deliveryAttempts = attemptsMade(job) + 1;
        job.pendingActions += 1;
      }
    }
  }
  return { list: { ...list, shift }, jobs };
}

/** The version a new action on this job must send: after the ones already waiting. */
export function expectedVersion(job: CourierJob, actions: readonly QueuedAction[]): number {
  return applyPending({ items: [job], shift: null }, actions).jobs[0]!.version;
}

/**
 * The attempt fields of a job. They can be missing on a job from an API without #468, or
 * from a job list cached offline by an older app version: the app then counts 0 attempts
 * and keeps offering the retry, and the API still refuses a 4th attempt (409
 * `attempts_exhausted`).
 */
type AttemptFields = Pick<CourierJob, "status"> & Partial<Pick<CourierJob, "deliveryAttempts" | "maxDeliveryAttempts">>;

function attemptsMade(job: AttemptFields): number {
  return job.deliveryAttempts ?? 0;
}

/** Whether another delivery attempt is allowed: true when the limit is unknown. */
function canRetry(job: AttemptFields): boolean {
  return job.maxDeliveryAttempts == null || attemptsMade(job) < job.maxDeliveryAttempts;
}

/** Whether the return is the next step, so the return fee is due at hand-back (#468). */
export function returnIsNext(job: AttemptFields): boolean {
  return job.status === "returned" || (job.status === "failed_attempt" && !canRetry(job));
}

/**
 * The moves a courier can make on a job (the API checks again, #143). After the last
 * failed attempt (#468) the only move left is the return: a retry would get 409
 * `attempts_exhausted`, like the console's movesFor().
 */
export function courierMoves(job: AttemptFields): readonly CourierStatusInput["to"][] {
  switch (job.status) {
    case "assigned":
      return ["picked_up"];
    case "picked_up":
      return ["in_transit"];
    case "in_transit":
      return ["delivered", "failed_attempt"];
    case "failed_attempt":
      return canRetry(job) ? ["in_transit", "returned"] : ["returned"];
    default:
      return [];
  }
}

/** Reason codes the courier picks from (same codes as the ops console). */
export const COURIER_REASONS: Readonly<Partial<Record<CourierStatusInput["to"], readonly string[]>>> = {
  failed_attempt: ["recipient_absent", "recipient_refused", "wrong_address", "recipient_unreachable"],
  returned: ["returned_to_sender"],
};

/** Largest amounts the API takes (CourierCashCollectionInput, CashCountInput). */
export const MAX_COLLECTED_MILLIMES = 10_000_000;
export const MAX_COUNTED_MILLIMES = 100_000_000;

/**
 * Dinars typed by the courier ("35", "35.5", "35,500", " 1 250 ") to millimes, or null.
 * At most 3 decimals; 0 is allowed (nothing collected).
 */
export function parseDinars(input: string, max: number): number | null {
  const t = input.replace(/[\s\u00a0\u202f]/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,3})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  const millimes = Number(whole) * 1000 + Number(frac.padEnd(3, "0"));
  return Number.isSafeInteger(millimes) && millimes <= max ? millimes : null;
}

/** Millimes as the dinars the courier types back ("7.5", "35"). */
export function dinarsInput(millimes: number): string {
  return (millimes / 1000).toString();
}
