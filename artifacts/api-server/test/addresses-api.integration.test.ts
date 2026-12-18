import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// /api/v1/addresses (#136) on the real app and a migrated throwaway Postgres. Only
// Firebase token verification is faked; users, zones and addresses are real rows.
// Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `ad${Date.now()}`;

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    // "Bearer tok-<firebase uid>"
    verifyIdToken: vi.fn(async (token: string) => {
      if (!token.startsWith("tok-")) throw Object.assign(new Error("bad"), { code: "auth/argument-error" });
      return { uid: token.slice(4), auth_time: Math.floor(Date.now() / 1000) };
    }),
  };
});

describe.skipIf(!hasDb)("/api/v1/addresses (#136)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  const users = ["alice", "bob", "ops", "fresh"] as const;
  const as = (who: (typeof users)[number] | "unprovisioned") => `Bearer tok-${run}-${who}`;
  const activeZone = `${run}-a`;
  const inactiveZone = `${run}-off`;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  const body = (overrides: Record<string, unknown> = {}) => ({
    label: "Maison",
    governorate: "Ariana",
    landmark: "Près de la station Total",
    recipientName: "Amira",
    recipientPhone: "20 123 456",
    ...overrides,
  });
  const create = (who: (typeof users)[number], overrides: Record<string, unknown> = {}) =>
    request(app).post("/api/v1/addresses").set("Authorization", as(who)).send(body(overrides));

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    for (const who of users) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${who}`]);
      await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, who === "ops" ? "ops" : "customer"]);
    }
    await q("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'A', 'أ', 'A')", [activeZone]);
    await q("insert into zones (code, name_fr, name_ar, name_en, active) values ($1, 'Off', 'م', 'Off', false)", [inactiveZone]);
  });

  afterAll(async () => {
    const mine = "(select id from users where firebase_uid like $1)";
    await q(`delete from addresses where user_id in ${mine}`, [`${run}-%`]);
    await q(`delete from idempotency_keys where user_id in ${mine}`, [`${run}-%`]);
    await q(`delete from user_roles where user_id in ${mine}`, [`${run}-%`]);
    await q("delete from users where firebase_uid like $1", [`${run}-%`]);
    await q("delete from zones where code like $1", [`${run}-%`]);
    await dbModule?.pool.end();
  });

  it("creates an address with trimmed text and a resolved zone; a sent contact is ignored (ADR 0025)", async () => {
    const res = await create("alice", { zoneCode: activeZone, street: "  ", area: " Ennasr ", pin: { lat: 36.86, lng: 10.19 } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      label: "Maison",
      governorate: "Ariana",
      area: "Ennasr",
      street: null,
      delegation: null,
      landmark: "Près de la station Total",
      pin: { lat: 36.86, lng: 10.19 },
      zoneCode: activeZone,
      recipientName: null,
      recipientPhoneE164: null,
    });
    expect(Object.keys(res.body)).not.toContain("userId");
    const row = await q(
      "select user_id, zone_id, deleted_at, recipient_name, recipient_phone_e164 from addresses where id = $1",
      [res.body.id],
    );
    // The recipient is never written to addresses (#462).
    expect(row.rows[0]).toMatchObject({ recipient_name: null, recipient_phone_e164: null });
    expect(row.rows[0].zone_id).not.toBeNull();
    expect(row.rows[0].deleted_at).toBeNull();
  });

  it("saves an address without zone or pin as not served yet", async () => {
    const res = await create("alice");
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ zoneCode: null, pin: null });
  });

  it("rejects invalid input with validation_failed and the invalid fields", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ landmark: "   " }, "landmark"],
      [{ governorate: "" }, "governorate"],
      [{ zoneCode: inactiveZone }, "zoneCode"],
      [{ zoneCode: "no-such-zone" }, "zoneCode"],
      [{ pin: { lat: 91, lng: 10 } }, "pin"],
      [{ pin: { lat: 36.8 } }, "pin"],
      [{ landmark: "x".repeat(201) }, "landmark"],
    ];
    for (const [overrides, field] of cases) {
      const res = await create("alice", overrides);
      expect(res.status, JSON.stringify(overrides)).toBe(400);
      expect(res.body.code).toBe("validation_failed");
      expect(res.body.requestId).toEqual(expect.any(String));
      expect(
        (res.body.details.invalid as string[]).some((p) => p.startsWith(field)),
        JSON.stringify(res.body),
      ).toBe(true);
    }
    const missing = await request(app).post("/api/v1/addresses").set("Authorization", as("alice")).send({});
    expect(missing.status).toBe(400);
    // Own addresses (ADR 0025): only the place is required; there is no contact.
    expect([...missing.body.details.invalid].sort()).toEqual(["governorate", "landmark"]);
  });

  it("saves an own address without a contact (ADR 0025, #462)", async () => {
    const res = await request(app)
      .post("/api/v1/addresses")
      .set("Authorization", as("alice"))
      .send({ governorate: "Tunis", landmark: "Près de la poste", recipientName: null, recipientPhone: null });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ governorate: "Tunis", recipientName: null, recipientPhoneE164: null });
    const bare = await request(app)
      .post("/api/v1/addresses")
      .set("Authorization", as("alice"))
      .send({ governorate: "Tunis", landmark: "Près du lycée" });
    expect(bare.status).toBe(201);
    expect(bare.body).toMatchObject({ recipientName: null, recipientPhoneE164: null });
  });

  it("authorization matrix: another user's address is a 404 on every endpoint, and stays unchanged", async () => {
    const mine = (await create("alice", { label: "Alice" })).body.id as string;
    const unknown = randomUUID();
    for (const who of ["bob", "ops"] as const) {
      const auth = as(who);
      for (const id of [mine, unknown, "not-a-uuid"]) {
        expect((await request(app).get(`/api/v1/addresses/${id}`).set("Authorization", auth)).status).toBe(404);
        const patch = await request(app).patch(`/api/v1/addresses/${id}`).set("Authorization", auth).send({ label: "Pwned" });
        expect(patch.status).toBe(404);
        expect(patch.body.code).toBe("not_found");
        expect((await request(app).delete(`/api/v1/addresses/${id}`).set("Authorization", auth)).status).toBe(404);
      }
      const list = await request(app).get("/api/v1/addresses").set("Authorization", auth);
      expect(list.status).toBe(200);
      expect(list.body.items.map((a: { id: string }) => a.id)).not.toContain(mine);
    }
    const row = await q<{ label: string; deleted_at: Date | null }>("select label, deleted_at from addresses where id = $1", [
      mine,
    ]);
    expect(row.rows[0]).toEqual({ label: "Alice", deleted_at: null });
  });

  it("anonymous is 401 and a signed-in but unprovisioned user is 403", async () => {
    expect((await request(app).get("/api/v1/addresses")).status).toBe(401);
    expect((await request(app).post("/api/v1/addresses").send(body())).status).toBe(401);
    const unprovisioned = await request(app).get("/api/v1/addresses").set("Authorization", as("unprovisioned"));
    expect(unprovisioned.status).toBe(403);
    expect(unprovisioned.body.details).toEqual({ reason: "not_provisioned" });
  });

  it("updates only the fields sent; null clears optional fields; required fields cannot be cleared; a contact is ignored", async () => {
    const created = (await create("alice", { zoneCode: activeZone, pin: { lat: 36.8, lng: 10.1 }, street: "Rue 1" })).body;
    const auth = as("alice");
    const res = await request(app)
      .patch(`/api/v1/addresses/${created.id}`)
      .set("Authorization", auth)
      .send({ landmark: " Derrière la mosquée ", recipientPhone: "+216 98 765 432", street: null, pin: null, zoneCode: null });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: created.id,
      label: "Maison",
      governorate: "Ariana",
      landmark: "Derrière la mosquée",
      street: null,
      pin: null,
      zoneCode: null,
      recipientPhoneE164: null,
    });
    expect(new Date(res.body.updatedAt).getTime()).toBeGreaterThanOrEqual(new Date(created.updatedAt).getTime());

    for (const cleared of [{ landmark: null }, { governorate: null }]) {
      const bad = await request(app).patch(`/api/v1/addresses/${created.id}`).set("Authorization", auth).send(cleared);
      expect(bad.status, JSON.stringify(cleared)).toBe(400);
      expect(bad.body.code).toBe("validation_failed");
    }
    // An address saved before ADR 0025 keeps its recipient: the API reads it but never writes it.
    await q("update addresses set recipient_name = 'Amira', recipient_phone_e164 = '+21620123456' where id = $1", [created.id]);
    const legacy = await request(app)
      .patch(`/api/v1/addresses/${created.id}`)
      .set("Authorization", auth)
      .send({ recipientName: "Other", recipientPhone: null, label: "Bureau" });
    expect(legacy.status).toBe(200);
    expect(legacy.body).toMatchObject({ label: "Bureau", recipientName: "Amira", recipientPhoneE164: "+21620123456" });
  });

  it("deletes softly: gone from the list and the API, kept in the table", async () => {
    const id = (await create("alice")).body.id as string;
    const auth = as("alice");
    expect((await request(app).delete(`/api/v1/addresses/${id}`).set("Authorization", auth)).status).toBe(204);
    expect((await request(app).delete(`/api/v1/addresses/${id}`).set("Authorization", auth)).status).toBe(404);
    expect((await request(app).get(`/api/v1/addresses/${id}`).set("Authorization", auth)).status).toBe(404);
    expect((await request(app).patch(`/api/v1/addresses/${id}`).set("Authorization", auth).send({ label: "x" })).status).toBe(
      404,
    );
    const list = await request(app).get("/api/v1/addresses?limit=100").set("Authorization", auth);
    expect(list.body.items.map((a: { id: string }) => a.id)).not.toContain(id);
    const row = await q<{ deleted_at: Date | null }>("select deleted_at from addresses where id = $1", [id]);
    expect(row.rows[0].deleted_at).toBeInstanceOf(Date);
  });

  it("lists newest first with cursor pagination", async () => {
    const auth = as("bob");
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await create("bob", { label: `B${i}` })).body.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await request(app)
        .get("/api/v1/addresses")
        .query({ limit: 2, ...(cursor ? { cursor } : {}) })
        .set("Authorization", auth);
      expect(res.status).toBe(200);
      expect(res.body.items.length).toBeLessThanOrEqual(2);
      seen.push(...res.body.items.map((a: { id: string }) => a.id));
      cursor = res.body.nextCursor;
    } while (cursor);
    expect(seen).toEqual([...ids].reverse());
    const bad = await request(app).get("/api/v1/addresses?cursor=nope").set("Authorization", auth);
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("validation_failed");
  });

  it("replays a create with the same Idempotency-Key instead of saving a second address", async () => {
    const key = randomUUID();
    const send = () =>
      request(app).post("/api/v1/addresses").set("Authorization", as("fresh")).set("Idempotency-Key", key).send(body());
    const first = await send();
    const second = await send();
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers["idempotent-replayed"]).toBe("true");
    expect(second.body.id).toBe(first.body.id);
    const count = await q<{ n: string }>(
      "select count(*) as n from addresses where user_id = (select id from users where firebase_uid = $1)",
      [`${run}-fresh`],
    );
    expect(Number(count.rows[0].n)).toBe(1);
  });

  it("caps live addresses per user at 50, counting deleted ones out", async () => {
    const { MAX_ADDRESSES_PER_USER } = await import("../src/lib/addresses");
    const userId = (await q<{ id: string }>("select id from users where firebase_uid = $1", [`${run}-ops`])).rows[0].id;
    const live = Number(
      (await q<{ n: string }>("select count(*) as n from addresses where user_id = $1 and deleted_at is null", [userId])).rows[0]
        .n,
    );
    for (let i = live; i < MAX_ADDRESSES_PER_USER; i++) {
      await q(
        "insert into addresses (user_id, governorate, landmark, recipient_name, recipient_phone_e164) values ($1, 'Tunis', 'L', 'R', '+21620123456')",
        [userId],
      );
    }
    const full = await create("ops");
    expect(full.status).toBe(409);
    expect(full.body).toMatchObject({ code: "conflict", details: { reason: "address_limit_reached" } });

    const one = (await request(app).get("/api/v1/addresses?limit=1").set("Authorization", as("ops"))).body.items[0].id;
    expect((await request(app).delete(`/api/v1/addresses/${one}`).set("Authorization", as("ops"))).status).toBe(204);
    expect((await create("ops")).status).toBe(201);
  });
});
