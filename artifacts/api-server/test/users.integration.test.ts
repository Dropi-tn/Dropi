import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Runs only against a migrated throwaway database (CI). Never point at production.
// Covers the constraints of `users` and `user_roles` (#95).
const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("users and user_roles", () => {
  let dbModule: typeof import("@workspace/db");
  const run = `t${Date.now()}`;
  // Unique per run so parallel or repeated runs never collide (8 random digits).
  const phone = () => `+2169${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;

  const insertUser = (uid: string, phoneE164: string | null, lang: string | null = null) =>
    dbModule.pool.query<{ id: string }>("insert into users (firebase_uid, phone_e164, lang) values ($1, $2, $3) returning id", [
      uid,
      phoneE164,
      lang,
    ]);
  const insertRole = (userId: string, role: string, shopId: string | null = null) =>
    dbModule.pool.query("insert into user_roles (user_id, role, shop_id) values ($1, $2, $3)", [userId, role, shopId]);

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
  });

  afterAll(async () => {
    await dbModule?.pool.query("delete from user_roles where user_id in (select id from users where firebase_uid like $1)", [
      `${run}%`,
    ]);
    await dbModule?.pool.query("delete from users where firebase_uid like $1", [`${run}%`]);
    await dbModule?.pool.end();
  });

  it("creates a user with a generated uuid and timestamps", async () => {
    const { rows } = await insertUser(`${run}-a`, phone(), "ar");
    expect(rows[0].id).toMatch(/^[0-9a-f-]{36}$/);
    const { rows: stored } = await dbModule.pool.query(
      "select lang, deleted_at, created_at is not null as has_created from users where id = $1",
      [rows[0].id],
    );
    expect(stored[0]).toEqual({ lang: "ar", deleted_at: null, has_created: true });
  });

  it("rejects a duplicate firebase_uid and a duplicate phone number", async () => {
    const p = phone();
    await insertUser(`${run}-dup`, p);
    await expect(insertUser(`${run}-dup`, phone())).rejects.toMatchObject({
      code: "23505",
      constraint: "users_firebase_uid_unique",
    });
    await expect(insertUser(`${run}-dup2`, p)).rejects.toMatchObject({ code: "23505", constraint: "users_phone_e164_unique" });
  });

  it("allows several anonymised users without a phone number", async () => {
    await insertUser(`${run}-anon1`, null);
    await expect(insertUser(`${run}-anon2`, null)).resolves.toBeDefined();
  });

  it("rejects a phone number that is not E.164 and an unknown language", async () => {
    await expect(insertUser(`${run}-bad1`, "20 000 001")).rejects.toMatchObject({
      code: "23514",
      constraint: "users_phone_e164_format",
    });
    await expect(insertUser(`${run}-bad2`, phone(), "de")).rejects.toMatchObject({
      code: "23514",
      constraint: "users_lang_check",
    });
  });

  it("holds each global role once per user and checks role values", async () => {
    const { rows } = await insertUser(`${run}-roles`, phone());
    const id = rows[0].id;
    await insertRole(id, "customer");
    await insertRole(id, "courier");
    await expect(insertRole(id, "customer")).rejects.toMatchObject({
      code: "23505",
      constraint: "user_roles_user_role_shop_unique",
    });
    await expect(insertRole(id, "superuser")).rejects.toMatchObject({ code: "23514", constraint: "user_roles_role_check" });
  });

  it("requires a shop id exactly for shop_member, once per shop", async () => {
    const { rows } = await insertUser(`${run}-shop`, phone());
    const id = rows[0].id;
    const shopA = randomUUID();
    await insertRole(id, "shop_member", shopA);
    await insertRole(id, "shop_member", randomUUID());
    await expect(insertRole(id, "shop_member", shopA)).rejects.toMatchObject({ code: "23505" });
    await expect(insertRole(id, "shop_member")).rejects.toMatchObject({ code: "23514", constraint: "user_roles_shop_check" });
    await expect(insertRole(id, "ops", randomUUID())).rejects.toMatchObject({
      code: "23514",
      constraint: "user_roles_shop_check",
    });
  });

  it("refuses a role for a user that does not exist", async () => {
    await expect(insertRole(randomUUID(), "customer")).rejects.toMatchObject({ code: "23503" });
  });
});
