import { createHash, randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Shop API keys (#193, ADR 0020) on the real app and a migrated throwaway Postgres. Only
// Firebase token verification is faked. Never point at production. Keys and shops stay
// (revoked keys are history); the shops are deactivated afterwards.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `sk${Date.now()}`;

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    verifyIdToken: vi.fn(async (token: string) => {
      if (!token.startsWith("tok-")) throw Object.assign(new Error("bad"), { code: "auth/argument-error" });
      return { uid: token.slice(4), auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: "phone" } };
    }),
  };
});

type Who = "memberA" | "memberB" | "admin" | "customer" | "ops";
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
let ipCounter = Math.floor(Math.random() * 2 ** 20);
const freshIp = () => `10.99.${(ipCounter >> 8) & 255}.${ipCounter++ & 255}`;

describe.skipIf(!hasDb)("shop API keys (#193)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  const userId: Partial<Record<Who, string>> = {};
  const shop = { a: "", b: "", inactive: "", limit: "" };
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const as = (who: Who) => `Bearer tok-${run}-${who}`;
  const keys = (shopId: string) => `/api/v1/shops/${shopId}/api-keys`;
  const create = (shopId: string, who: Who, body: object = { name: "WooCommerce", scopes: ["orders:read"] }) =>
    request(app).post(keys(shopId)).set("Authorization", as(who)).send(body);
  // The failure counter of an address outlives a run: CI runs these tests twice on one database
  // within its 10-minute window, and a random address can repeat the one the 429 test filled (#581).
  const clearFailures = (ip: string) => q("delete from rate_limits where key = $1", [sha256(`shop-api-fail:${ip}`)]); // = hashKey()
  const callShopApi = async (secret: string | null) => {
    const ip = freshIp();
    await clearFailures(ip);
    const r = request(app).get("/api/shop-api/v1/shop").set("X-Forwarded-For", ip);
    return secret === null ? r : r.set("Authorization", `Bearer ${secret}`);
  };

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    const newShop = async (name: string, active = true) =>
      (await q<{ id: string }>("insert into shops (name, active) values ($1, $2) returning id", [name, active])).rows[0].id;
    shop.a = await newShop(`${run} A`);
    shop.b = await newShop(`${run} B`);
    shop.inactive = await newShop(`${run} closed`, false);
    shop.limit = await newShop(`${run} limit`);
    for (const who of ["memberA", "memberB", "admin", "customer", "ops"] as const) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${who}`]);
      userId[who] = rows[0].id;
    }
    await q("insert into user_roles (user_id, role, shop_id) values ($1, 'shop_member', $2)", [userId.memberA, shop.a]);
    await q("insert into user_roles (user_id, role, shop_id) values ($1, 'shop_member', $2)", [userId.memberA, shop.limit]);
    await q("insert into user_roles (user_id, role, shop_id) values ($1, 'shop_member', $2)", [userId.memberB, shop.b]);
    await q("insert into user_roles (user_id, role) values ($1, 'admin')", [userId.admin]);
    await q("insert into user_roles (user_id, role) values ($1, 'ops')", [userId.ops]);
  });

  afterAll(async () => {
    await q("update shops set active = false where name like $1", [`${run}%`]);
    await q("delete from user_roles where user_id in (select id from users where firebase_uid like $1)", [`${run}-%`]);
    await dbModule?.pool.end();
  });

  it("a member creates a key: shown once, stored only as its SHA-256, audited; it works on the shop API", async () => {
    const res = await create(shop.a, "memberA", { name: " WooCommerce ", scopes: ["orders:write", "orders:read"] });
    expect(res.status).toBe(201);
    const { key, secret } = res.body as { key: Record<string, unknown>; secret: string };
    expect(secret).toMatch(/^dsk_live_[A-Za-z0-9_-]{43}$/);
    expect(key).toMatchObject({
      name: "WooCommerce",
      prefix: secret.slice(0, 21),
      scopes: ["orders:read", "orders:write"],
      lastUsedAt: null,
      revokedAt: null,
    });

    const { rows } = await q<Record<string, unknown>>("select * from shop_api_keys where id = $1", [key.id]);
    expect(rows[0].key_hash).toBe(sha256(secret));
    expect(JSON.stringify(rows[0])).not.toContain(secret);
    const audit = await q<{ summary: unknown }>(
      "select summary from audit_events where action = 'shop_api_key.create' and entity_id = $1",
      [key.id],
    );
    expect(audit.rows).toHaveLength(1);
    expect(JSON.stringify(audit.rows[0].summary)).not.toContain(secret);

    const me = await callShopApi(secret);
    expect(me.status).toBe(200);
    expect(me.body).toEqual({ shopId: shop.a, shopName: `${run} A`, scopes: ["orders:read", "orders:write"] });
    expect(me.headers["cache-control"]).toBe("private, no-store");
    const used = await q<{ last_used_at: Date | null }>("select last_used_at from shop_api_keys where id = $1", [key.id]);
    expect(used.rows[0].last_used_at).not.toBeNull();

    const list = await request(app).get(keys(shop.a)).set("Authorization", as("memberA"));
    expect(list.status).toBe(200);
    const listed = (list.body as { items: Record<string, unknown>[] }).items.find((k) => k.id === key.id)!;
    expect(listed.lastUsedAt).not.toBeNull();
    expect(JSON.stringify(list.body)).not.toContain(secret);
    expect(Object.keys(listed).sort()).toEqual(["createdAt", "id", "lastUsedAt", "name", "prefix", "revokedAt", "scopes"]);
  });

  it("only members of that shop and admins manage its keys: 404 for another shop's member, 403 without a role", async () => {
    expect((await create(shop.a, "memberB")).status).toBe(404);
    expect((await request(app).get(keys(shop.a)).set("Authorization", as("memberB"))).status).toBe(404);
    expect((await create(shop.a, "customer")).status).toBe(403);
    expect((await create(shop.a, "ops")).status).toBe(403);
    expect((await request(app).get(keys(randomUUID())).set("Authorization", as("admin"))).status).toBe(404);
    const byAdmin = await create(shop.b, "admin");
    expect(byAdmin.status).toBe(201);
    const audit = await q<{ actor_role: string }>("select actor_role from audit_events where entity_id = $1", [
      byAdmin.body.key.id,
    ]);
    expect(audit.rows[0].actor_role).toBe("admin");
  });

  it("revoking works at once; revoking again is a no-op; another shop's key id is a 404", async () => {
    const { body } = await create(shop.a, "memberA");
    expect((await callShopApi(body.secret)).status).toBe(200);
    const del = (shopId: string, keyId: string, who: Who = "memberA") =>
      request(app)
        .delete(`${keys(shopId)}/${keyId}`)
        .set("Authorization", as(who));
    expect((await del(shop.b, body.key.id, "memberB")).status).toBe(404); // wrong shop
    expect((await del(shop.a, body.key.id)).status).toBe(204);
    expect((await callShopApi(body.secret)).status).toBe(401);
    expect((await del(shop.a, body.key.id)).status).toBe(204);
    expect((await del(shop.a, randomUUID())).status).toBe(404);
    const audit = await q("select 1 from audit_events where action = 'shop_api_key.revoke' and entity_id = $1", [body.key.id]);
    expect(audit.rows).toHaveLength(1);
  });

  it("at most 5 active keys per shop, also under concurrent creation", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => create(shop.limit, "memberA")));
    expect(results.filter((r) => r.status === 201)).toHaveLength(5);
    const refused = results.filter((r) => r.status !== 201);
    expect(refused.every((r) => r.status === 409 && r.body.details?.reason === "key_limit")).toBe(true);
  });

  it("an inactive shop gets no new key, and its existing keys stop working", async () => {
    expect((await create(shop.inactive, "admin")).body).toMatchObject({ code: "conflict", details: { reason: "shop_inactive" } });
    const { body } = await create(shop.b, "memberB");
    expect((await callShopApi(body.secret)).status).toBe(200);
    await q("update shops set active = false where id = $1", [shop.b]);
    try {
      expect((await callShopApi(body.secret)).status).toBe(401);
    } finally {
      await q("update shops set active = true where id = $1", [shop.b]);
    }
  });

  it("every bad credential gets the same 401; Firebase tokens don't open the shop API, keys don't open /v1", async () => {
    const { body } = await create(shop.a, "memberA");
    const messages = new Set<string>();
    for (const secret of [null, "dsk_live_short", `dsk_live_${"A".repeat(43)}`, `tok-${run}-admin`, `${body.secret}x`]) {
      const res = await callShopApi(secret);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe("unauthenticated");
      messages.add(res.body.error);
    }
    expect(messages.size).toBe(1);
    const v1 = await request(app).get(keys(shop.a)).set("Authorization", `Bearer ${body.secret}`);
    expect(v1.status).toBe(401);
  });

  it("validates the request: unknown fields, unknown scopes, blank names", async () => {
    for (const bad of [
      { name: "x", scopes: ["orders:read"], extra: 1 },
      { name: "x", scopes: ["admin"] },
      { name: "x", scopes: [] },
      { name: "x", scopes: ["orders:read", "orders:read"] },
      { name: "   ", scopes: ["orders:read"] },
      { name: "x".repeat(61), scopes: ["orders:read"] },
    ]) {
      const res = await create(shop.a, "memberA", bad);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("validation_failed");
    }
  });

  it("too many failed keys from one IP address -> 429 with Retry-After", async () => {
    const ip = freshIp();
    await clearFailures(ip);
    const statuses: number[] = [];
    try {
      for (let i = 0; i < 21; i++) {
        statuses.push(
          (await request(app).get("/api/shop-api/v1/shop").set("X-Forwarded-For", ip).set("Authorization", "Bearer nope")).status,
        );
      }
    } finally {
      await clearFailures(ip); // no full counter left behind for a later run on this database
    }
    expect(statuses.slice(0, 20).every((s) => s === 401)).toBe(true);
    expect(statuses[20]).toBe(429);
  });
});
