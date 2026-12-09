import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

// App Check on /api/v1 and Tunisia-only phone numbers (#130). Firebase verification
// and the Postgres user lookup are replaced by fixtures.

vi.mock("@workspace/db", () => ({ db: {}, pool: {}, waitlistSignupsTable: {}, usersTable: {}, userRolesTable: {} }));

const appCheckError = (code: string) => Object.assign(new Error(code), { code });

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    verifyAppCheckToken: vi.fn(async (token: string) => {
      if (token === "appcheck.valid") return { appId: "1:324597913182:web:x", token: {} };
      if (token === "appcheck.broken-config") throw appCheckError("app-check/invalid-credential");
      throw appCheckError("app-check/invalid-argument");
    }),
    verifyIdToken: vi.fn(async (token: string) => {
      const phones: Record<string, string> = { "tok.fr": "+33612345678", "tok.tn-short": "+2162000000" };
      if (!(token in phones)) throw Object.assign(new Error("bad"), { code: "auth/argument-error" });
      return { uid: `uid-${token}`, auth_time: 0, phone_number: phones[token] };
    }),
  };
});

vi.mock("../src/lib/auth/principal", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/principal")>();
  return { ...original, loadPrincipal: vi.fn(async () => null) };
});

const { appCheckEnforced } = await import("../src/middlewares/app-check");
const { isAllowedPhone } = await import("../src/lib/auth/phone");
const { default: app } = await import("../src/app");

afterEach(() => {
  delete process.env.APP_CHECK_ENFORCE;
});

describe("appCheckEnforced", () => {
  it.each([
    [{}, false],
    [{ K_SERVICE: "api" }, true],
    [{ K_SERVICE: "api", FUNCTIONS_EMULATOR: "true" }, false],
    [{ K_SERVICE: "api", APP_CHECK_ENFORCE: "false" }, false],
    [{ APP_CHECK_ENFORCE: "true" }, true],
  ])("%j → %s", (env, expected) => {
    expect(appCheckEnforced(env as NodeJS.ProcessEnv)).toBe(expected);
  });
});

describe("App Check on /api/v1 (enforced)", () => {
  it("refuses a request without an App Check token before authentication", async () => {
    process.env.APP_CHECK_ENFORCE = "true";
    const res = await request(app).get("/api/v1/me");
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ code: "unauthenticated", details: { reason: "app_check_required" } });
  });

  it("refuses an invalid App Check token", async () => {
    process.env.APP_CHECK_ENFORCE = "true";
    const res = await request(app).get("/api/v1/me").set("X-Firebase-AppCheck", "appcheck.forged");
    expect(res.status).toBe(401);
    expect(res.body.details).toEqual({ reason: "app_check_failed" });
  });

  it("reports a server-side App Check failure as 500, not 401", async () => {
    process.env.APP_CHECK_ENFORCE = "true";
    const res = await request(app).get("/api/v1/me").set("X-Firebase-AppCheck", "appcheck.broken-config");
    expect(res.status).toBe(500);
  });

  it("lets a valid App Check token through to authentication", async () => {
    process.env.APP_CHECK_ENFORCE = "true";
    const res = await request(app).get("/api/v1/me").set("X-Firebase-AppCheck", "appcheck.valid");
    expect(res.status).toBe(401);
    expect(res.body.details).toBeUndefined(); // the ID token is now what is missing
  });

  it("does not apply to the legacy routes", async () => {
    process.env.APP_CHECK_ENFORCE = "true";
    expect((await request(app).get("/api/healthz")).status).toBe(200);
  });
});

describe("Tunisia-only phone numbers", () => {
  it.each([
    ["+21620000001", true],
    ["+21699123456", true],
    ["+2162000000", false],
    ["+216200000012", false],
    ["+33612345678", false],
    ["+12025550123", false],
  ])("isAllowedPhone(%s) = %s", (phone, expected) => {
    expect(isAllowedPhone(phone)).toBe(expected);
  });

  it.each(["tok.fr", "tok.tn-short"])("refuses to provision an account for a non-Tunisian number (%s)", async (token) => {
    const res = await request(app).post("/api/v1/me").set("Authorization", `Bearer ${token}`).send({});
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: "forbidden", details: { reason: "phone_country_not_supported" } });
  });
});
