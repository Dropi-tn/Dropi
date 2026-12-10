import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signInWithPhone, testPhone } from "./support/auth-emulator";

// Real token verification (Firebase Admin SDK against the Auth emulator) + real
// Postgres user lookup (#96). Runs only under:
//   firebase emulators:exec --project demo-dropi --only auth "pnpm --filter @workspace/api-server exec vitest run test/auth.emulator.test.ts"
// with DATABASE_URL pointing at a migrated throwaway database (CI). Never production.
const enabled = Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST && process.env.DATABASE_URL);

describe.skipIf(!enabled)("auth against the Firebase Auth emulator", () => {
  let dbModule: typeof import("@workspace/db");
  let app: typeof import("../src/app").default;
  const uids: string[] = [];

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

  const provision = async (uid: string, phone: string) => {
    const { rows } = await dbModule.pool.query<{ id: string }>(
      "insert into users (firebase_uid, phone_e164) values ($1, $2) returning id",
      [uid, phone],
    );
    await dbModule.pool.query("insert into user_roles (user_id, role) values ($1, 'customer')", [rows[0].id]);
    return rows[0].id;
  };

  it("accepts a real ID token, then requires the user to be provisioned", async () => {
    const phone = testPhone();
    const { idToken, uid } = await signInWithPhone(phone);
    uids.push(uid);
    const auth = { Authorization: `Bearer ${idToken}` };

    const before = await request(app).get("/api/v1/anything").set(auth);
    expect(before.status).toBe(403);
    expect(before.body).toMatchObject({ code: "forbidden", details: { reason: "not_provisioned" } });

    await provision(uid, phone);
    // Authenticated and provisioned: the request reaches routing (no such route).
    const after = await request(app).get("/api/v1/anything").set(auth);
    expect(after.status).toBe(404);
    expect(after.body.code).toBe("not_found");
  });

  it("rejects a tampered token", async () => {
    const { idToken, uid } = await signInWithPhone(testPhone());
    uids.push(uid);
    const [header, payload, signature] = idToken.split(".");
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    const forged = Buffer.from(JSON.stringify({ ...claims, aud: "another-project" })).toString("base64url");
    const res = await request(app).get("/api/v1/anything").set("Authorization", `Bearer ${header}.${forged}.${signature}`);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("unauthenticated");
  });

  it("rejects garbage and missing tokens", async () => {
    expect((await request(app).get("/api/v1/anything").set("Authorization", "Bearer not.a.jwt")).status).toBe(401);
    expect((await request(app).get("/api/v1/anything")).status).toBe(401);
  });

  it("refuses a deleted account even with a valid token", async () => {
    const phone = testPhone();
    const { idToken, uid } = await signInWithPhone(phone);
    uids.push(uid);
    const id = await provision(uid, phone);
    await dbModule.pool.query("update users set deleted_at = now() where id = $1", [id]);
    const res = await request(app).get("/api/v1/anything").set("Authorization", `Bearer ${idToken}`);
    expect(res.status).toBe(401);
  });
});
