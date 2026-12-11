import express, { Router } from "express";
import pinoHttp from "pino-http";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../src/lib/auth/principal";

// Authorization matrix for /api/v1 (#96): role × endpoint × own/foreign/missing id.
// Firebase token verification and the Postgres user lookup are replaced by fixtures;
// the Auth emulator test (auth.emulator.test.ts) covers the real verification.

vi.mock("@workspace/db", () => ({
  db: {},
  pool: {},
  waitlistSignupsTable: {},
  usersTable: {},
  userRolesTable: {},
  STAFF_ROLES: ["ops", "support", "admin"],
}));

// Runtime flags without a database: defaults, plus what a test sets (staff MFA, #104).
const flagState = vi.hoisted(() => ({ staffMfaRequired: false }));
vi.mock("../src/lib/flags", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/flags")>();
  return {
    ...original,
    flags: { get: async () => ({ ...original.defaultFlags(), staff_mfa_required: flagState.staffMfaRequired }), reset() {} },
  };
});

const tokenError = (code: string) => Object.assign(new Error(code), { code });

// token → Firebase uid (or an error the SDK would throw)
const TOKENS: Record<string, string | Error> = {
  "tok.customer.a": "uid-a",
  "tok.customer.b": "uid-b",
  "tok.courier": "uid-courier",
  "tok.ops": "uid-ops",
  "tok.ops.mfa": "uid-ops", // same user, signed in with a second factor (TOTP)
  "tok.courier.mfa": "uid-courier",
  "tok.admin": "uid-admin",
  "tok.new": "uid-new",
  "tok.deleted": "uid-deleted",
  "tok.bad": tokenError("auth/argument-error"),
  "tok.expired": tokenError("auth/id-token-expired"),
  "tok.misconfigured": tokenError("auth/invalid-credential"),
};

const principal = (userId: string, roles: Principal["roles"], deletedAt: Date | null = null): Principal => ({
  userId,
  firebaseUid: `uid-${userId}`,
  phoneE164: null,
  lang: null,
  roles,
  createdAt: new Date(0),
  deletedAt,
  tokensValidAfter: null,
  bannedAt: null,
});

const PRINCIPALS: Record<string, Principal> = {
  "uid-a": principal("user-a", [{ role: "customer", shopId: null }]),
  "uid-b": principal("user-b", [{ role: "customer", shopId: null }]),
  "uid-courier": principal("user-courier", [
    { role: "customer", shopId: null },
    { role: "courier", shopId: null },
  ]),
  "uid-ops": principal("user-ops", [{ role: "ops", shopId: null }]),
  "uid-admin": principal("user-admin", [{ role: "admin", shopId: null }]),
  "uid-deleted": principal("user-deleted", [{ role: "customer", shopId: null }], new Date()),
};

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    verifyIdToken: vi.fn(async (token: string) => {
      const entry = TOKENS[token];
      if (entry === undefined) throw tokenError("auth/argument-error");
      if (entry instanceof Error) throw entry;
      const secondFactor = token.endsWith(".mfa") ? { sign_in_second_factor: "totp" } : {};
      return { uid: entry, auth_time: 0, firebase: { sign_in_provider: "phone", ...secondFactor } };
    }),
  };
});

vi.mock("../src/lib/auth/principal", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/principal")>();
  return { ...original, loadPrincipal: vi.fn(async (uid: string) => PRINCIPALS[uid] ?? null) };
});

const { createV1Router, V1_ROUTES } = await import("../src/routes/v1");
const { assertOwns, principalOf, requireRole } = await import("../src/middlewares/auth");
const { errorHandler } = await import("../src/middlewares/errors");
const { logger } = await import("../src/lib/logger");
const { default: realApp } = await import("../src/app");

// A sample resource owned by users, guarded with the helpers the real routes will use.
const WIDGET_OWNERS: Record<string, string> = { "w-a": "user-a", "w-b": "user-b" };

const publicRouter = Router().get("/public/ping", (_req, res) => {
  res.json({ ok: true });
});
const widgetsRouter = Router()
  .get("/widgets/:id", (req, res) => {
    assertOwns(principalOf(req), WIDGET_OWNERS[req.params.id], { staffRoles: ["ops", "admin"] });
    res.json({ id: req.params.id });
  })
  .get("/admin/ping", requireRole("admin"), (_req, res) => {
    res.json({ ok: true });
  })
  .get("/courier/jobs", requireRole("courier", "ops"), (_req, res) => {
    res.json({ items: [] });
  });

const testApp = express();
testApp.use(pinoHttp({ logger, autoLogging: false }));
testApp.use("/api/v1", createV1Router({ publicRoutes: [publicRouter], signedInRoutes: [], userRoutes: [widgetsRouter] }));
testApp.use(errorHandler);

const ENDPOINTS = {
  own: "/api/v1/widgets/w-a",
  foreign: "/api/v1/widgets/w-b",
  missing: "/api/v1/widgets/w-x",
  admin: "/api/v1/admin/ping",
  courier: "/api/v1/courier/jobs",
  public: "/api/v1/public/ping",
  unknown: "/api/v1/no-such-route",
} as const;
type Endpoint = keyof typeof ENDPOINTS;

// Expected status per caller and endpoint. `own` is customer A's widget.
const MATRIX: Record<string, { token?: string } & Record<Endpoint, number>> = {
  anonymous: { own: 401, foreign: 401, missing: 401, admin: 401, courier: 401, public: 200, unknown: 401 },
  "malformed token": {
    token: "tok.bad",
    own: 401,
    foreign: 401,
    missing: 401,
    admin: 401,
    courier: 401,
    public: 200,
    unknown: 401,
  },
  "expired token": {
    token: "tok.expired",
    own: 401,
    foreign: 401,
    missing: 401,
    admin: 401,
    courier: 401,
    public: 200,
    unknown: 401,
  },
  "deleted account": {
    token: "tok.deleted",
    own: 401,
    foreign: 401,
    missing: 401,
    admin: 401,
    courier: 401,
    public: 200,
    unknown: 401,
  },
  "not provisioned": {
    token: "tok.new",
    own: 403,
    foreign: 403,
    missing: 403,
    admin: 403,
    courier: 403,
    public: 200,
    unknown: 403,
  },
  "customer A": {
    token: "tok.customer.a",
    own: 200,
    foreign: 404,
    missing: 404,
    admin: 403,
    courier: 403,
    public: 200,
    unknown: 404,
  },
  "customer B": {
    token: "tok.customer.b",
    own: 404,
    foreign: 200,
    missing: 404,
    admin: 403,
    courier: 403,
    public: 200,
    unknown: 404,
  },
  courier: { token: "tok.courier", own: 404, foreign: 404, missing: 404, admin: 403, courier: 200, public: 200, unknown: 404 },
  ops: { token: "tok.ops", own: 200, foreign: 200, missing: 404, admin: 403, courier: 200, public: 200, unknown: 404 },
  admin: { token: "tok.admin", own: 200, foreign: 200, missing: 404, admin: 200, courier: 403, public: 200, unknown: 404 },
};

const CODES: Record<number, string> = { 401: "unauthenticated", 403: "forbidden", 404: "not_found" };

describe("authorization matrix (/api/v1)", () => {
  for (const [caller, row] of Object.entries(MATRIX)) {
    for (const endpoint of Object.keys(ENDPOINTS) as Endpoint[]) {
      it(`${caller} → ${endpoint}: ${row[endpoint]}`, async () => {
        let req = request(testApp).get(ENDPOINTS[endpoint]);
        if (row.token) req = req.set("Authorization", `Bearer ${row.token}`);
        const res = await req;
        expect(res.status).toBe(row[endpoint]);
        if (res.status >= 400) {
          expect(res.body.code).toBe(CODES[res.status]);
          expect(typeof res.body.error).toBe("string");
          expect(typeof res.body.requestId).toBe("string");
        }
      });
    }
  }

  it("answers a foreign object exactly like a missing one (no existence leak)", async () => {
    const auth = { Authorization: "Bearer tok.customer.a" };
    const foreign = await request(testApp).get(ENDPOINTS.foreign).set(auth);
    const missing = await request(testApp).get(ENDPOINTS.missing).set(auth);
    expect({ status: foreign.status, error: foreign.body.error, code: foreign.body.code }).toEqual({
      status: missing.status,
      error: missing.body.error,
      code: missing.body.code,
    });
  });

  it("tells a signed-in but unprovisioned user to call POST /v1/me", async () => {
    const res = await request(testApp).get(ENDPOINTS.own).set("Authorization", "Bearer tok.new");
    expect(res.body.details).toEqual({ reason: "not_provisioned" });
  });

  it("reports a verification failure that is not the token's fault as 500, not 401", async () => {
    const res = await request(testApp).get(ENDPOINTS.own).set("Authorization", "Bearer tok.misconfigured");
    expect(res.status).toBe(500);
    expect(res.body.code).toBe("internal");
  });

  it.each(["Basic dXNlcjpwYXNz", "Bearer", "Bearer  tok.customer.a", "bearer tok.customer.a", "tok.customer.a"])(
    "rejects a malformed Authorization header (%s)",
    async (header) => {
      const res = await request(testApp).get(ENDPOINTS.own).set("Authorization", header);
      expect(res.status).toBe(401);
    },
  );
});

describe("private by default", () => {
  it("makes a newly added /v1 route private without any policy of its own", async () => {
    const added = Router().get("/brand-new", (_req, res) => {
      res.json({ leaked: true });
    });
    const app = express();
    app.use(pinoHttp({ logger, autoLogging: false }));
    app.use("/api/v1", createV1Router({ publicRoutes: [], signedInRoutes: [], userRoutes: [added] }));
    app.use(errorHandler);

    expect((await request(app).get("/api/v1/brand-new")).status).toBe(401);
    expect((await request(app).get("/api/v1/brand-new").set("Authorization", "Bearer tok.new")).status).toBe(403);
    expect((await request(app).get("/api/v1/brand-new").set("Authorization", "Bearer tok.customer.a")).status).toBe(200);
  });

  it("has exactly the reviewed public /v1 routes (adding one is an explicit change)", async () => {
    // GET /v1/config (ADR 0012 §6, #75); GET /v1/zones and /v1/slots (#139);
    // POST /v1/tracking, the recipient's link token is the credential (#103).
    // Anything else needs a reviewed reason here.
    expect(V1_ROUTES.publicRoutes).toHaveLength(3);
    expect((await request(realApp).get("/api/v1/config")).status).toBe(200);
    expect((await request(realApp).post("/api/v1/config")).status).toBe(401);
  });

  it("answers any /api/v1 path on the real app with 401 JSON and no caching", async () => {
    const res = await request(realApp).get("/api/v1/orders/123");
    expect(res.status).toBe(401);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.body).toMatchObject({ code: "unauthenticated", error: "Sign in required." });
  });

  it("refuses to provision an identity without a verified phone number", async () => {
    // tok.new verifies to a token without `phone_number` (e.g. another sign-in provider).
    const res = await request(realApp).post("/api/v1/me").set("Authorization", "Bearer tok.new").send({});
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: "forbidden", details: { reason: "phone_required" } });
  });

  it("keeps the legacy routes public", async () => {
    const res = await request(realApp).get("/api/healthz");
    expect(res.status).toBe(200);
  });

  it("sends the invalid_json code on /v1 and on legacy routes, keeping the legacy message", async () => {
    const v1 = await request(realApp).post("/api/v1/me").set("Content-Type", "application/json").send("{");
    expect(v1.status).toBe(400);
    expect(v1.body).toMatchObject({ error: "Invalid JSON body.", code: "invalid_json" });
    const legacy = await request(realApp).post("/api/waitlist").set("Content-Type", "application/json").send("{");
    expect(legacy.body).toEqual({ error: "Invalid JSON body.", code: "invalid_json", requestId: expect.any(String) });
  });
});

describe("staff MFA (#104)", () => {
  const get = (path: string, token: string) => request(testApp).get(path).set("Authorization", `Bearer ${token}`);
  afterEach(() => {
    flagState.staffMfaRequired = false;
  });

  it("lets staff in without a second factor while the flag is off", async () => {
    expect((await get(ENDPOINTS.admin, "tok.admin")).status).toBe(200);
  });

  it("refuses staff roles without a second factor once the flag is on", async () => {
    flagState.staffMfaRequired = true;
    const res = await get(ENDPOINTS.admin, "tok.admin");
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: "forbidden", details: { reason: "mfa_required" } });
    // A route that also admits a non-staff role still needs MFA for a staff user.
    expect((await get(ENDPOINTS.courier, "tok.ops")).body.details).toEqual({ reason: "mfa_required" });
  });

  it("accepts staff signed in with a second factor", async () => {
    flagState.staffMfaRequired = true;
    expect((await get(ENDPOINTS.courier, "tok.ops.mfa")).status).toBe(200);
    expect((await get(ENDPOINTS.own, "tok.ops.mfa")).status).toBe(200);
  });

  it("keeps the role check first: a missing role is a plain 403, not an MFA prompt", async () => {
    flagState.staffMfaRequired = true;
    const res = await get(ENDPOINTS.admin, "tok.ops");
    expect(res.status).toBe(403);
    expect(res.body.details).toBeUndefined();
  });

  it("does not ask non-staff users for MFA", async () => {
    flagState.staffMfaRequired = true;
    expect((await get(ENDPOINTS.own, "tok.customer.a")).status).toBe(200);
    expect((await get(ENDPOINTS.courier, "tok.courier")).status).toBe(200);
  });
});
