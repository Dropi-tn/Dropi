import type { ClientConfig, Me } from "@workspace/api-client-react";
import { loadSession, type SessionDeps } from "../session";
import { list } from "./fixtures";

const me = (roles: Me["roles"] = [{ role: "courier", shopId: null }]) => ({ id: "u1", roles }) as Me;
const config = (courierApp = true, courierCash = false) => ({ courierApp, courierCash }) as ClientConfig;
const httpError = (status: number, code?: string) => Object.assign(new Error("x"), { status, data: code ? { code } : null });
const cached = { list: list([]), fetchedAt: "2026-12-11T18:00:00.000Z" };

function deps(over: Partial<SessionDeps> = {}): SessionDeps & { save: jest.Mock } {
  return {
    provisionMe: async () => me(),
    getConfig: async () => config(),
    listJobs: async () => list(),
    save: jest.fn(async () => {}),
    load: async () => cached,
    now: () => new Date("2026-12-12T09:00:00Z"),
    ...over,
  } as SessionDeps & { save: jest.Mock };
}

describe("loadSession", () => {
  it("online: shows today's jobs and saves them for offline use", async () => {
    const d = deps();
    expect(await loadSession(d)).toEqual({
      kind: "jobs",
      jobs: { list: list(), fetchedAt: "2026-12-12T09:00:00.000Z", courierCash: false },
      offline: false,
    });
    expect(d.save).toHaveBeenCalledWith(list(), false);
  });

  it("carries the cash setting with the jobs, and saves it for offline use (#451)", async () => {
    const d = deps({ getConfig: async () => config(true, true) });
    expect(await loadSession(d)).toMatchObject({ kind: "jobs", jobs: { courierCash: true } });
    expect(d.save).toHaveBeenCalledWith(list(), true);
  });

  it("offline (no HTTP status): shows the cached list, marked offline", async () => {
    const d = deps({ provisionMe: async () => Promise.reject(new TypeError("Network request failed")) });
    expect(await loadSession(d)).toEqual({ kind: "jobs", jobs: cached, offline: true });
    expect(d.save).not.toHaveBeenCalled();
  });

  it("offline with nothing cached: jobs null so the screen explains it", async () => {
    const d = deps({ listJobs: async () => Promise.reject(new TypeError("offline")), load: async () => null });
    expect(await loadSession(d)).toEqual({ kind: "jobs", jobs: null, offline: true });
  });

  it("API down (5xx) also falls back to the cache", async () => {
    expect(await loadSession(deps({ listJobs: async () => Promise.reject(httpError(503)) }))).toMatchObject({ offline: true });
  });

  it("426: asks for an update", async () => {
    expect(
      await loadSession(deps({ provisionMe: async () => Promise.reject(httpError(426, "app_version_unsupported")) })),
    ).toEqual({ kind: "update" });
  });

  it("closed while the courier_app flag is off", async () => {
    expect(await loadSession(deps({ getConfig: async () => config(false) }))).toEqual({ kind: "closed" });
  });

  it("not a courier: no role, or no courier profile", async () => {
    expect(await loadSession(deps({ provisionMe: async () => me([]) }))).toEqual({ kind: "notCourier" });
    expect(await loadSession(deps({ listJobs: async () => Promise.reject(httpError(403, "courier_profile_missing")) }))).toEqual({
      kind: "notCourier",
    });
  });

  it("other client errors are errors, not a stale list", async () => {
    expect(await loadSession(deps({ listJobs: async () => Promise.reject(httpError(401, "unauthenticated")) }))).toEqual({
      kind: "error",
    });
  });
});
