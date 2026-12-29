import type { ClientConfig, CourierJobList, Me } from "@workspace/api-client-react";
import type { CachedJobs } from "./jobs/logic";

// What the signed-in courier sees, decided from the API, or from the cache when offline.
export type SessionState =
  | { kind: "jobs"; jobs: CachedJobs | null; offline: boolean }
  | { kind: "update" } // 426 app_version_unsupported (#181)
  | { kind: "closed" } // flag courier_app is off
  | { kind: "notCourier" } // no courier role, or 403 courier_profile_missing
  | { kind: "error" };

export type SessionDeps = {
  provisionMe(): Promise<Me>; // POST /v1/me, idempotent (#129)
  getConfig(): Promise<ClientConfig>;
  listJobs(): Promise<CourierJobList>;
  save(list: CourierJobList, courierCash: boolean): Promise<void>;
  load(): Promise<CachedJobs | null>;
  now(): Date;
};

/** An error with an HTTP status means the API answered; anything else is the network. */
const statusOf = (err: unknown): number | null =>
  typeof err === "object" && err !== null && typeof (err as { status?: unknown }).status === "number"
    ? (err as { status: number }).status
    : null;
/** ADR 0006 error body: `{ error, code, details?, requestId }`. */
const codeOf = (err: unknown): string | undefined => (err as { data?: { code?: string } | null })?.data?.code;

export async function loadSession(d: SessionDeps): Promise<SessionState> {
  try {
    const me = await d.provisionMe();
    if (!me.roles.some((r) => r.role === "courier")) return { kind: "notCourier" };
    const config = await d.getConfig();
    if (!config.courierApp) return { kind: "closed" };
    const list = await d.listJobs();
    const courierCash = config.courierCash;
    await d.save(list, courierCash);
    return { kind: "jobs", jobs: { list, fetchedAt: d.now().toISOString(), courierCash }, offline: false };
  } catch (err) {
    const status = statusOf(err);
    if (status === 426) return { kind: "update" };
    if (status === 403 && codeOf(err) === "courier_profile_missing") return { kind: "notCourier" };
    if (status !== null && status < 500) return { kind: "error" };
    // Offline, or the API is down: the last list this phone saw (ADR 0014 §6).
    return { kind: "jobs", jobs: await d.load(), offline: true };
  }
}
