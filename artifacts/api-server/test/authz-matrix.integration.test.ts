import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";

// Authorization matrix (#171): every operation of the API contract, called by every
// kind of caller, against the real app and a migrated throwaway Postgres (never
// production). Only Firebase token verification is faked; users and roles are rows.
//
// The expectation table below is the reviewed decision for each operation. A new
// operation in openapi.yaml without an entry fails this test, so adding an endpoint
// forces an explicit authorization decision (ADR 0007: private by default).
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `az${Date.now()}`;

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    verifyIdToken: vi.fn(async (token: string) => {
      if (!token.startsWith("tok-")) throw Object.assign(new Error("bad"), { code: "auth/argument-error" });
      return {
        uid: token.slice(4),
        auth_time: Math.floor(Date.now() / 1000),
        phone_number: "+21620000000",
        firebase: { sign_in_provider: "phone" },
      };
    }),
  };
});

const CALLERS = ["anonymous", "customer", "courier", "support", "ops", "admin"] as const;
type Caller = (typeof CALLERS)[number];
const SIGNED_IN: Caller[] = ["customer", "courier", "support", "ops", "admin"];

/** Who may reach the handler (anything but 401/403). Everyone else: 401 anonymous, 403 signed in. */
type Rule = { public: true } | { allowed: Caller[] } | { shopKeyOnly: true };
const PUBLIC: Rule = { public: true };
// Shop API (ADR 0020): only a shop API key gets in; every Firebase caller gets 401.
// Keys themselves are covered by shop-api-keys.integration.test.ts.
const SHOP_KEY_ONLY: Rule = { shopKeyOnly: true };
const ANY_USER: Rule = { allowed: SIGNED_IN }; // ownership is checked inside (404 for others' objects)
const PRICE_EDITORS: Rule = { allowed: ["ops", "admin"] }; // also cash (#169)
const STAFF: Rule = { allowed: ["support", "ops", "admin"] };

const MATRIX: Record<string, Rule> = {
  // Legacy, outside /v1 (ADR 0006): public by design.
  "GET /healthz": PUBLIC,
  "GET /readyz": PUBLIC,
  "POST /waitlist": PUBLIC,
  "GET /seller-guide.pdf": PUBLIC,
  // Browser error reports (#197): outside /v1 by decision (no App Check on the landing page); log-only.
  "POST /client-errors": PUBLIC,
  // Unsubscribe links of optional emails (#229): outside /v1 and public, the token in the
  // email is the credential (mail providers send the one-click POST, no App Check).
  "GET /email/unsubscribe": PUBLIC,
  "POST /email/unsubscribe": PUBLIC,
  "POST /email/unsubscribe/status": PUBLIC,
  // Shop API (ADR 0020, #193): API keys only.
  "GET /shop-api/v1/shop": SHOP_KEY_ONLY,
  // Webhook subscriptions (#194): keys with webhooks:manage, see webhooks.integration.test.ts.
  "GET /shop-api/v1/webhooks": SHOP_KEY_ONLY,
  "POST /shop-api/v1/webhooks": SHOP_KEY_ONLY,
  "DELETE /shop-api/v1/webhooks/{webhookId}": SHOP_KEY_ONLY,
  "POST /shop-api/v1/webhooks/{webhookId}/rotate-secret": SHOP_KEY_ONLY,
  "POST /shop-api/v1/webhooks/{webhookId}/enable": SHOP_KEY_ONLY,
  "GET /shop-api/v1/webhooks/{webhookId}/deliveries": SHOP_KEY_ONLY,
  // Reviewed public /v1 routes (routes/v1/index.ts `publicRoutes`).
  "GET /v1/config": PUBLIC,
  "GET /v1/zones": PUBLIC,
  "GET /v1/slots": PUBLIC,
  "POST /v1/tracking": PUBLIC,
  // Signed in.
  "GET /v1/me": ANY_USER,
  "POST /v1/me": ANY_USER,
  "PATCH /v1/me": ANY_USER,
  "POST /v1/me/deletion": ANY_USER,
  "GET /v1/me/export": ANY_USER,
  // Shop API keys (#193): shop members of that shop (not a matrix caller; see
  // shop-api-keys.integration.test.ts) and admins.
  "GET /v1/shops/{shopId}/api-keys": { allowed: ["admin"] },
  "POST /v1/shops/{shopId}/api-keys": { allowed: ["admin"] },
  "DELETE /v1/shops/{shopId}/api-keys/{keyId}": { allowed: ["admin"] },
  "GET /v1/addresses": ANY_USER,
  "POST /v1/addresses": ANY_USER,
  "GET /v1/addresses/{id}": ANY_USER,
  "PATCH /v1/addresses/{id}": ANY_USER,
  "DELETE /v1/addresses/{id}": ANY_USER,
  "POST /v1/quotes": ANY_USER,
  "GET /v1/orders": ANY_USER,
  "POST /v1/orders": ANY_USER,
  "GET /v1/orders/summary": ANY_USER, // own figures only (#645)
  "GET /v1/orders/{id}": ANY_USER,
  "GET /v1/orders/{id}/events": ANY_USER,
  // Courier app (#177): the courier caller has a courier profile (beforeAll).
  "POST /v1/courier/shift/start": { allowed: ["courier"] },
  "POST /v1/courier/shift/end": { allowed: ["courier"] },
  "GET /v1/courier/jobs": { allowed: ["courier"] },
  "POST /v1/courier/jobs/{id}/status": { allowed: ["courier"] },
  // Cash in the ledger and daily closes (#180).
  "POST /v1/courier/jobs/{id}/cash-collection": { allowed: ["courier"] },
  "POST /v1/courier/jobs/{id}/pickup-fee": { allowed: ["courier"] },
  "POST /v1/courier/cash/close": { allowed: ["courier"] },
  "GET /v1/ops/cash/closes": PRICE_EDITORS,
  "POST /v1/ops/cash/closes/{courierId}/{date}/declaration": PRICE_EDITORS,
  "POST /v1/ops/cash/closes/{courierId}/{date}/confirmation": PRICE_EDITORS,
  "POST /v1/orders/{id}/cancel": ANY_USER,
  "POST /v1/orders/{id}/reschedule": ANY_USER,
  "POST /v1/orders/{id}/share": ANY_USER, // owner only: another user's order is 404 (ADR 0024)
  // Staff.
  "GET /v1/ops/price-tables": PRICE_EDITORS,
  "POST /v1/ops/price-tables": PRICE_EDITORS,
  "GET /v1/ops/slots": PRICE_EDITORS,
  "POST /v1/ops/slots/generate": PRICE_EDITORS,
  "PATCH /v1/ops/slots/{slotId}": PRICE_EDITORS,
  "GET /v1/ops/price-tables/{id}": PRICE_EDITORS,
  "PUT /v1/ops/price-tables/{id}/prices": PRICE_EDITORS,
  "POST /v1/ops/price-tables/{id}/activate": PRICE_EDITORS,
  "GET /v1/ops/couriers": PRICE_EDITORS,
  "POST /v1/ops/couriers/{courierId}/deactivation": PRICE_EDITORS, // offboarding (#402)
  // Courier applications (#176): any signed-in user for their own ("me"); the review
  // and the documents (streamed, audited) for ops and admin only.
  "POST /v1/courier-applications": ANY_USER,
  "GET /v1/courier-applications/me": ANY_USER,
  "PUT /v1/courier-applications/me/documents/{type}": ANY_USER,
  "GET /v1/ops/courier-applications": PRICE_EDITORS,
  "GET /v1/ops/courier-applications/{id}": PRICE_EDITORS,
  "GET /v1/ops/courier-applications/{id}/documents/{documentId}": PRICE_EDITORS,
  "POST /v1/ops/courier-applications/{id}/decision": PRICE_EDITORS,
  "POST /v1/ops/orders/{id}/assignment": PRICE_EDITORS,
  "POST /v1/ops/orders/{id}/status": PRICE_EDITORS,
  "GET /v1/ops/orders": PRICE_EDITORS,
  // Support tools (#185).
  "POST /v1/support/orders/search": { allowed: ["support", "admin"] },
  "GET /v1/support/orders/{id}/events": { allowed: ["support", "admin"] },
  "GET /v1/support/orders/{id}/notes": { allowed: ["support", "admin"] },
  "POST /v1/support/orders/{id}/notes": { allowed: ["support", "admin"] },
  "POST /v1/support/orders/{id}/sms-resend": { allowed: ["support", "admin"] },
  "POST /v1/ops/orders/{id}/contact-reveal": STAFF,
  "POST /v1/ops/orders/{id}/cash-collection": PRICE_EDITORS,
  "POST /v1/ops/orders/{id}/pickup-fee": PRICE_EDITORS,
  "POST /v1/ops/orders/{id}/pickup-fee/reversal": PRICE_EDITORS,
  "POST /v1/ops/orders/{id}/cash-remittance": PRICE_EDITORS,
  "GET /v1/ops/cash-report": PRICE_EDITORS,
  "GET /v1/ops/cash/orders": PRICE_EDITORS,
  "GET /v1/ops/shops": PRICE_EDITORS,
  "GET /v1/ops/shop-statement": PRICE_EDITORS,
  "GET /v1/ops/shop-statement/export": PRICE_EDITORS,
  "POST /v1/ops/shops/{shopId}/payouts": PRICE_EDITORS,
  "GET /v1/ops/anomalies": PRICE_EDITORS,
};

type Operation = { method: string; path: string; key: string };
const METHODS = ["get", "post", "put", "patch", "delete"] as const;

function specOperations(): Operation[] {
  const spec = parse(readFileSync(new URL("../../../lib/api-spec/openapi.yaml", import.meta.url), "utf8")) as {
    paths: Record<string, Record<string, unknown>>;
  };
  return Object.entries(spec.paths).flatMap(([path, item]) =>
    METHODS.filter((m) => item[m]).map((m) => ({ method: m, path, key: `${m.toUpperCase()} ${path}` })),
  );
}

describe.skipIf(!hasDb)("authorization matrix (#171)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  const operations = specOperations();

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    for (const caller of SIGNED_IN) {
      const { rows } = await dbModule.pool.query<{ id: string }>(
        "insert into users (firebase_uid, phone_e164) values ($1, $2) returning id",
        [`${run}-${caller}`, `+2162${String(Date.now()).slice(-6)}${SIGNED_IN.indexOf(caller)}`],
      );
      if (caller !== "customer") {
        await dbModule.pool.query("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, caller]);
      }
      if (caller === "courier") {
        await dbModule.pool.query("insert into couriers (name, phone_e164, user_id) values ('Matrix', $1, $2)", [
          `+2165${String(Date.now()).slice(-7)}`,
          rows[0].id,
        ]);
      }
    }
  });

  afterAll(async () => {
    const users = "select id from users where firebase_uid like $1";
    await dbModule.pool.query(`delete from user_roles where user_id in (${users})`, [`${run}-%`]);
    await dbModule.pool.query(`delete from idempotency_keys where user_id in (${users})`, [`${run}-%`]);
    await dbModule.pool.query(`update couriers set active = false where user_id in (${users})`, [`${run}-%`]);
    await dbModule?.pool.end();
  });

  it("has a reviewed rule for every operation of the contract, and none left over", () => {
    const keys = operations.map((o) => o.key);
    expect(
      keys.filter((k) => !(k in MATRIX)),
      "operations without an authorization rule",
    ).toEqual([]);
    expect(
      Object.keys(MATRIX).filter((k) => !keys.includes(k)),
      "rules for operations not in the contract",
    ).toEqual([]);
  });

  it("lets only the allowed callers through, for every operation", async () => {
    const failures: string[] = [];
    let n = Math.floor(Math.random() * 2 ** 24);
    for (const op of operations) {
      const rule = MATRIX[op.key]!;
      const url = `/api${op.path.replace(/\{[^}]+\}/g, randomUUID())}`;
      for (const caller of CALLERS) {
        let req = request(app)[op.method as (typeof METHODS)[number]](url);
        if (caller !== "anonymous") req = req.set("Authorization", `Bearer tok-${run}-${caller}`);
        // Own client address per request: per-IP limits never decide the outcome here.
        req = req.set("X-Forwarded-For", `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n++ & 255}`);
        // Empty bodies: allowed callers get a validation or not-found error, never a side effect.
        const { status } = op.method === "get" || op.method === "delete" ? await req : await req.send({});
        const allowed = "public" in rule || ("allowed" in rule && rule.allowed.includes(caller));
        const expected = allowed ? "not 401/403" : caller === "anonymous" || "shopKeyOnly" in rule ? "401" : "403";
        const ok = allowed ? status !== 401 && status !== 403 : status === Number(expected);
        if (!ok) failures.push(`${op.key} as ${caller}: got ${status}, expected ${expected}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("answers unknown /v1 paths with 401 anonymous and 404 signed in (nothing public by accident)", async () => {
    expect((await request(app).get("/api/v1/not-a-route")).status).toBe(401);
    expect((await request(app).get("/api/v1/not-a-route").set("Authorization", `Bearer tok-${run}-admin`)).status).toBe(404);
  });
});
