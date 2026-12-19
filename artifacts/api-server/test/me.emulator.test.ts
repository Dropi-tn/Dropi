import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signInWithPhone, testPhone, type EmulatorSignIn } from "./support/auth-emulator";

// GET/POST/PATCH /api/v1/me (#129) with real ID tokens from the Auth emulator and a
// real Postgres. Runs only under `firebase emulators:exec --only auth` with
// DATABASE_URL pointing at a migrated throwaway database (CI). Never production.
const enabled = Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST && process.env.DATABASE_URL);

describe.skipIf(!enabled)("/api/v1/me", () => {
  let dbModule: typeof import("@workspace/db");
  let app: typeof import("../src/app").default;
  const uids: string[] = [];

  const signIn = async (phone = testPhone()): Promise<EmulatorSignIn & { phone: string }> => {
    const result = await signInWithPhone(phone);
    uids.push(result.uid);
    return { ...result, phone };
  };
  const bearer = (s: EmulatorSignIn) => ({ Authorization: `Bearer ${s.idToken}` });
  const counts = async (uid: string) => {
    const { rows } = await dbModule.pool.query(
      `select (select count(*)::int from users where firebase_uid = $1) as users,
              (select count(*)::int from user_roles r join users u on u.id = r.user_id where u.firebase_uid = $1) as roles`,
      [uid],
    );
    return rows[0];
  };

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
  });

  afterAll(async () => {
    if (uids.length) {
      await dbModule.pool.query("delete from user_roles where user_id in (select id from users where firebase_uid = any($1))", [
        uids,
      ]);
      await dbModule.pool.query("delete from users where firebase_uid = any($1)", [uids]);
    }
    await dbModule?.pool.end();
  });

  it("answers 401 without a token", async () => {
    expect((await request(app).get("/api/v1/me")).status).toBe(401);
    expect((await request(app).post("/api/v1/me")).status).toBe(401);
    expect((await request(app).patch("/api/v1/me").send({ lang: "fr" })).status).toBe(401);
  });

  it("provisions on the first POST, with the phone from the token and the customer role", async () => {
    const s = await signIn();
    const before = await request(app).get("/api/v1/me").set(bearer(s));
    expect(before.status).toBe(403);
    expect(before.body.details).toEqual({ reason: "not_provisioned" });

    // A phone number in the body is ignored: only the verified token counts.
    const created = await request(app).post("/api/v1/me").set(bearer(s)).send({ lang: "ar", phoneE164: "+21699999999" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ phoneE164: s.phone, lang: "ar", roles: [{ role: "customer", shopId: null }] });
    expect(created.body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Date(created.body.createdAt).toString()).not.toBe("Invalid Date");

    const me = await request(app).get("/api/v1/me").set(bearer(s));
    expect(me.status).toBe(200);
    expect(me.body).toEqual(created.body);
  });

  it("is idempotent: repeated and concurrent POSTs create one user", async () => {
    const s = await signIn();
    const results = await Promise.all([1, 2, 3].map(() => request(app).post("/api/v1/me").set(bearer(s)).send({})));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    const again = await request(app).post("/api/v1/me").set(bearer(s));
    expect(again.status).toBe(200);
    expect(new Set([...results, again].map((r) => r.body.id)).size).toBe(1);
    expect(await counts(s.uid)).toEqual({ users: 1, roles: 1 });
  });

  it("updates the language with PATCH and validates it", async () => {
    const s = await signIn();
    await request(app).post("/api/v1/me").set(bearer(s));
    const patched = await request(app).patch("/api/v1/me").set(bearer(s)).send({ lang: "en" });
    expect(patched.status).toBe(200);
    expect(patched.body.lang).toBe("en");
    expect((await request(app).get("/api/v1/me").set(bearer(s))).body.lang).toBe("en");

    const bad = await request(app).patch("/api/v1/me").set(bearer(s)).send({ lang: "de" });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("validation_failed");
    expect((await request(app).patch("/api/v1/me").set(bearer(s)).send({})).status).toBe(400);
  });

  it("stores the name given once, trimmed; refuses a blank or too long one; null clears it (#496)", async () => {
    const s = await signIn();
    expect((await request(app).post("/api/v1/me").set(bearer(s))).body.name).toBeNull();
    const named = await request(app).patch("/api/v1/me").set(bearer(s)).send({ name: "  Amel Ben Salah " });
    expect(named.status).toBe(200);
    expect(named.body).toMatchObject({ name: "Amel Ben Salah" });
    expect((await request(app).get("/api/v1/me").set(bearer(s))).body.name).toBe("Amel Ben Salah");
    // The language is kept when only the name changes, and the other way round.
    await request(app).patch("/api/v1/me").set(bearer(s)).send({ lang: "ar" });
    expect((await request(app).get("/api/v1/me").set(bearer(s))).body).toMatchObject({ lang: "ar", name: "Amel Ben Salah" });
    for (const name of ["   ", "x".repeat(121), "Amel\nBen Salah", "Amel\tBen"]) {
      expect((await request(app).patch("/api/v1/me").set(bearer(s)).send({ name })).status).toBe(400);
    }
    expect((await request(app).patch("/api/v1/me").set(bearer(s)).send({ name: null })).body.name).toBeNull();
  });

  it("rejects an invalid POST body", async () => {
    const s = await signIn();
    const res = await request(app).post("/api/v1/me").set(bearer(s)).send({ lang: "xx" });
    expect(res.status).toBe(400);
    expect(await counts(s.uid)).toEqual({ users: 0, roles: 0 });
  });

  it("answers 409 when the phone number belongs to another account", async () => {
    const phone = testPhone();
    const other = `${Date.now()}-older-account`;
    uids.push(other);
    await dbModule.pool.query("insert into users (firebase_uid, phone_e164) values ($1, $2)", [other, phone]);
    const s = await signIn(phone);
    const res = await request(app).post("/api/v1/me").set(bearer(s));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("conflict");
    expect(await counts(s.uid)).toEqual({ users: 0, roles: 0 });
  });

  it("answers 429 after 30 POSTs from one IP within an hour (#130)", async () => {
    const { PROVISION_LIMITS } = await import("../src/routes/v1/me");
    const { hashKey } = await import("../src/lib/rate-limit");
    // A documentation address (RFC 5737) unique to this run; loopback is a trusted
    // proxy, so X-Forwarded-For is the client address. The other tests use loopback.
    const n = Math.floor(Math.random() * 254) + 1;
    const from = `198.51.100.${n}`;
    const other = `203.0.113.${n}`;
    const s = await signIn();
    const post = (ip: string) => request(app).post("/api/v1/me").set(bearer(s)).set("X-Forwarded-For", ip).send({});
    try {
      const { limit } = PROVISION_LIMITS.perIp;
      for (let i = 1; i <= limit; i++) expect((await post(from)).status).toBeLessThan(300);
      const limited = await post(from);
      expect(limited.status).toBe(429);
      expect(limited.body.code).toBe("rate_limited");
      expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
      expect((await post(other)).status).toBe(200); // other addresses unaffected
      // GET and PATCH are not limited.
      expect((await request(app).get("/api/v1/me").set(bearer(s)).set("X-Forwarded-For", from)).status).toBe(200);
    } finally {
      const keys = [from, other].map((ip) => hashKey(`me-provision-ip:${ip}`));
      await dbModule.pool.query("delete from rate_limits where key = any($1)", [keys]);
    }
  });
});
