import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../src/app";
import { defaultFlags, flags } from "../src/lib/flags";
import { compareVersions, parseClientHeader } from "../src/middlewares/client-version";

// Minimum client version gate (#181, ADR 0014 §9): 426 below the minimum, at or
// above it allowed, missing header allowed, /v1/config and queued replays exempt.

const withMinimum = (min: Record<string, string>, latest: Record<string, string> = {}) =>
  vi.spyOn(flags, "get").mockResolvedValue({ ...defaultFlags(), client_min_version: min, client_latest_version: latest });

// Invalid query: if the gate lets the request through, the route answers 400
// without touching the database, so the status alone tells which side ran.
const GATED = "/api/v1/slots?zone=Bad";

afterEach(() => vi.restoreAllMocks());

describe("parseClientHeader / compareVersions", () => {
  it.each([
    ["courier/1.4.2", { app: "courier", version: "1.4.2" }],
    ["courier/1.4.2+57", { app: "courier", version: "1.4.2" }],
    [" courier/10.0.0 ", { app: "courier", version: "10.0.0" }],
    ["courier/1.4", null],
    ["Courier/1.4.2", null],
    ["courier/01.4.2", null],
    ["courier/1.4.2 extra", null],
    ["", null],
    [undefined, null],
  ])("%j -> %j", (header, expected) => {
    expect(parseClientHeader(header)).toEqual(expected);
  });

  it("compares numerically, not as text", () => {
    expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.4.2", "1.4.2")).toBe(0);
    expect(compareVersions("0.9.0", "1.0.0")).toBeLessThan(0);
  });
});

describe("clientVersionGate on /api/v1", () => {
  it("below the minimum: 426 app_version_unsupported with the minimum, not cached", async () => {
    withMinimum({ courier: "1.4.0" });
    const res = await request(app).get(GATED).set("X-Dropi-Client", "courier/1.3.9+40");
    expect(res.status).toBe(426);
    expect(res.body).toMatchObject({ code: "app_version_unsupported", details: { app: "courier", minVersion: "1.4.0" } });
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });

  it.each(["courier/1.4.0", "courier/1.10.0", "customer/0.0.1"])(
    "at or above the minimum, or another app (%s): allowed",
    async (h) => {
      withMinimum({ courier: "1.4.0" });
      expect((await request(app).get(GATED).set("X-Dropi-Client", h)).status).toBe(400);
    },
  );

  it("missing or unparseable header: allowed (web clients)", async () => {
    withMinimum({ courier: "1.4.0" });
    expect((await request(app).get(GATED)).status).toBe(400);
    expect((await request(app).get(GATED).set("X-Dropi-Client", "courier")).status).toBe(400);
  });

  it("no minimum configured (default, or the flag reader failing closed): allowed", async () => {
    withMinimum({});
    expect((await request(app).get(GATED).set("X-Dropi-Client", "courier/0.0.1")).status).toBe(400);
  });

  it("replays of queued actions (Idempotency-Key) are never blocked (E3)", async () => {
    withMinimum({ courier: "2.0.0" });
    const res = await request(app).get(GATED).set("X-Dropi-Client", "courier/1.0.0").set("Idempotency-Key", "k-123");
    expect(res.status).toBe(400);
  });

  it("GET /v1/config stays reachable and exposes minVersion and latestVersion", async () => {
    withMinimum({ courier: "1.4.0" }, { courier: "1.6.1" });
    const res = await request(app).get("/api/v1/config").set("X-Dropi-Client", "courier/1.0.0");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ minVersion: { courier: "1.4.0" }, latestVersion: { courier: "1.6.1" } });
  });

  it("does not apply outside /api/v1", async () => {
    withMinimum({ courier: "9.0.0" });
    expect((await request(app).get("/api/healthz").set("X-Dropi-Client", "courier/1.0.0")).status).toBe(200);
  });
});

describe("client_min_version flag values", () => {
  it("rejects malformed app names or versions (keeps the default: no gate)", async () => {
    const { parseRuntimeConfig } = await import("../src/lib/flags");
    for (const value of [{ Courier: "1.0.0" }, { courier: "1.0" }, { courier: 1 }, ["1.0.0"], "1.0.0"]) {
      expect(parseRuntimeConfig([{ key: "client_min_version", value }]).flags.client_min_version).toEqual({});
    }
    expect(parseRuntimeConfig([{ key: "client_min_version", value: { courier: "1.4.0" } }]).flags.client_min_version).toEqual({
      courier: "1.4.0",
    });
  });
});
