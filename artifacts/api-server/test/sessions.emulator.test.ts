import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signInWithPhone, testPhone, type EmulatorSignIn } from "./support/auth-emulator";

// Session revocation, bans and role changes (#97) with real ID tokens from the Auth
// emulator and a real Postgres. Runs only under `firebase emulators:exec --only auth`
// with DATABASE_URL pointing at a migrated throwaway database (CI). Never production.
const enabled = Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST && process.env.DATABASE_URL);

// auth_time has a resolution of one second: wait until the next second starts.
const nextSecond = () => new Promise((resolve) => setTimeout(resolve, 1100 - (Date.now() % 1000)));

describe.skipIf(!enabled)("session revocation (#97)", () => {
  let dbModule: typeof import("@workspace/db");
  let sessions: typeof import("../src/lib/auth/sessions");
  let app: typeof import("../src/app").default;
  const uids: string[] = [];
  const system = { userId: null, role: "system" as const };

  const bearer = (s: EmulatorSignIn) => ({ Authorization: `Bearer ${s.idToken}` });
  const me = (s: EmulatorSignIn) => request(app).get("/api/v1/me").set(bearer(s));
  const signUp = async (phone = testPhone()) => {
    const s = await signInWithPhone(phone);
    uids.push(s.uid);
    const res = await request(app).post("/api/v1/me").set(bearer(s));
    expect(res.status).toBe(201);
    return { ...s, phone, userId: res.body.id as string };
  };
  const auditActions = async (userId: string) =>
    (
      await dbModule.pool.query<{ action: string }>(
        "select action from audit_events where entity_type = 'user' and entity_id = $1 order by id",
        [userId],
      )
    ).rows.map((r) => r.action);

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    sessions = await import("../src/lib/auth/sessions");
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

  it("rejects a revoked token on a private route until the user signs in again", async () => {
    const user = await signUp();
    expect((await me(user)).status).toBe(200);

    await sessions.revokeSessions(dbModule.db, user.userId, system, "manual");
    const revoked = await me(user);
    expect(revoked.status).toBe(401);
    expect(revoked.body).toMatchObject({ code: "unauthenticated", details: { reason: "session_revoked" } });
    // Also on the provisioning endpoint: a revoked session cannot re-provision.
    expect((await request(app).post("/api/v1/me").set(bearer(user))).status).toBe(401);

    await nextSecond();
    const fresh = await signInWithPhone(user.phone);
    expect(fresh.uid).toBe(user.uid);
    expect((await me(fresh)).status).toBe(200);
    expect(await auditActions(user.userId)).toEqual(["session.revoke"]);
  });

  it("bans: current sessions end, new sign-ins are refused until unbanned", async () => {
    const user = await signUp();
    await dbModule.db.transaction((tx) => sessions.banUser(tx, user.userId, system));
    expect((await me(user)).status).toBe(401);

    await nextSecond();
    const again = await signInWithPhone(user.phone);
    const banned = await me(again);
    expect(banned.status).toBe(403);
    expect(banned.body.details).toEqual({ reason: "account_suspended" });

    await sessions.unbanUser(dbModule.db, user.userId, system);
    expect((await me(again)).status).toBe(200);
    expect(await auditActions(user.userId)).toEqual(["user.ban", "session.revoke", "user.unban"]);
  });

  it("applies a granted role at once and ends sessions when a role is removed", async () => {
    const user = await signUp();
    expect(await sessions.grantRole(dbModule.db, user.userId, "courier", system)).toBe(true);
    expect(await sessions.grantRole(dbModule.db, user.userId, "courier", system)).toBe(false); // idempotent
    const granted = await me(user);
    expect(granted.status).toBe(200);
    expect(granted.body.roles.map((r: { role: string }) => r.role)).toEqual(["customer", "courier"]);

    expect(await sessions.removeRole(dbModule.db, user.userId, "courier", system)).toBe(true);
    expect((await me(user)).status).toBe(401);
    await nextSecond();
    const again = await signInWithPhone(user.phone);
    expect((await me(again)).body.roles.map((r: { role: string }) => r.role)).toEqual(["customer"]);
    expect(await auditActions(user.userId)).toEqual(["role.grant", "role.remove", "session.revoke"]);
  });

  it("on a phone change keeps the current session and ends the older ones", async () => {
    const phone = testPhone();
    const user = await signUp(phone);
    await nextSecond();
    const newer = await signInWithPhone(phone);
    // Simulate the number stored before the change (the account had another number).
    await dbModule.pool.query("update users set phone_e164 = $1 where id = $2", [testPhone(), user.userId]);

    const synced = await request(app).post("/api/v1/me").set(bearer(newer));
    expect(synced.status).toBe(200);
    expect(synced.body.phoneE164).toBe(phone);
    expect((await me(newer)).status).toBe(200);
    expect((await me(user)).status).toBe(401);
    expect(await auditActions(user.userId)).toEqual(["session.revoke"]);
  });

  it("never moves the revocation cutoff backwards", async () => {
    const user = await signUp();
    await sessions.revokeSessions(dbModule.db, user.userId, system, "manual");
    await sessions.revokeSessions(dbModule.db, user.userId, system, "phone_changed", { before: new Date(0) });
    expect((await me(user)).status).toBe(401);
  });
});
