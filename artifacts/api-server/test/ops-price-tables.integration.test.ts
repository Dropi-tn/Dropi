import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Ops price-table endpoints (#140) on the real app and a migrated throwaway
// Postgres. Only Firebase token verification is faked; users, roles, audit and
// price tables are real rows. Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `pt${Date.now()}`;

vi.mock("../src/lib/auth/firebase", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/auth/firebase")>();
  return {
    ...original,
    // "Bearer tok-<firebase uid>"
    verifyIdToken: vi.fn(async (token: string) => {
      // "mfa-<uid>": the same user signed in with a second factor (staff MFA, #104).
      const mfa = token.startsWith("mfa-");
      if (!token.startsWith("tok-") && !mfa) throw Object.assign(new Error("bad"), { code: "auth/argument-error" });
      return {
        uid: token.slice(4),
        auth_time: Math.floor(Date.now() / 1000),
        firebase: { sign_in_provider: "phone", ...(mfa ? { sign_in_second_factor: "totp" } : {}) },
      };
    }),
  };
});

describe.skipIf(!hasDb)("ops price tables (#140)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: import("express").Express;
  const zoneCodes = [`${run}-a`, `${run}-b`];
  const as = (who: "ops" | "admin" | "customer" | "courier") => `Bearer tok-${run}-${who}`;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);
  // A complete grid: every route × size `small` × every weight bracket (ADR 0025): 2 × 2 × 4 = 16 cells.
  const brackets = ["w2", "w5", "w10", "w20"] as const;
  const grid = (amount: number) =>
    zoneCodes.flatMap((from) =>
      zoneCodes.flatMap((to) =>
        brackets.map((weightBracket, i) => ({ from, to, size: "small", weightBracket, amountMillimes: amount + i * 1000 })),
      ),
    );
  const createDraft = async (body: object = { name: `${run} draft` }) =>
    request(app).post("/api/v1/ops/price-tables").set("Authorization", as("ops")).send(body);
  const activeIds = async () =>
    (await q<{ id: string }>("select id from price_tables where status = 'active'")).rows.map((r) => r.id);

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
    for (const role of ["ops", "admin", "customer", "courier"]) {
      const { rows } = await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-${role}`]);
      await q("insert into user_roles (user_id, role) values ($1, $2)", [rows[0].id, role]);
    }
    for (const code of zoneCodes)
      await q("insert into zones (code, name_fr, name_ar, name_en) values ($1, 'Z', 'م', 'Z')", [code]);
  });

  afterAll(async () => {
    await q("delete from price_tables where name like $1", [`${run}%`]); // cascades to prices
    await q("delete from zones where code like $1", [`${run}-%`]);
    await q("delete from idempotency_keys where user_id in (select id from users where firebase_uid like $1)", [`${run}-%`]);
    await q("delete from user_roles where user_id in (select id from users where firebase_uid like $1)", [`${run}-%`]);
    await q("delete from users where firebase_uid like $1", [`${run}-%`]);
    await dbModule?.pool.end();
  });

  it("non-ops users get 403 on every endpoint, anonymous 401", async () => {
    const id = randomUUID();
    for (const who of ["customer", "courier"] as const) {
      const auth = as(who);
      expect((await request(app).get("/api/v1/ops/price-tables").set("Authorization", auth)).status).toBe(403);
      expect((await request(app).post("/api/v1/ops/price-tables").set("Authorization", auth).send({ name: "x" })).status).toBe(
        403,
      );
      expect((await request(app).get(`/api/v1/ops/price-tables/${id}`).set("Authorization", auth)).status).toBe(403);
      expect(
        (await request(app).put(`/api/v1/ops/price-tables/${id}/prices`).set("Authorization", auth).send({ prices: [] })).status,
      ).toBe(403);
      expect((await request(app).post(`/api/v1/ops/price-tables/${id}/activate`).set("Authorization", auth)).status).toBe(403);
    }
    expect((await request(app).get("/api/v1/ops/price-tables")).status).toBe(401);
  });

  it("creates a draft, replaces its cells, and audits both without personal data", async () => {
    const created = await createDraft();
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: "draft", cellCount: 0, prices: [], activatedAt: null });
    const id = created.body.id as string;

    const put = await request(app)
      .put(`/api/v1/ops/price-tables/${id}/prices`)
      .set("Authorization", as("admin"))
      .send({ prices: grid(7000) });
    expect(put.status).toBe(200);
    expect(put.body.cellCount).toBe(16);
    expect(put.body.prices).toContainEqual({
      from: zoneCodes[0],
      to: zoneCodes[1],
      size: "small",
      weightBracket: "w2",
      amountMillimes: 7000,
    });
    expect(put.body.prices).toContainEqual({
      from: zoneCodes[0],
      to: zoneCodes[1],
      size: "small",
      weightBracket: "w20",
      amountMillimes: 10000,
    });

    const audit = await q("select action, actor_role, summary from audit_events where entity_id = $1 order by id", [id]);
    expect(audit.rows).toEqual([
      { action: "price_table.create", actor_role: "ops", summary: { copyFrom: null, cells: 0 } },
      { action: "price_table.update", actor_role: "admin", summary: { cellsBefore: 0, cellsAfter: 16 } },
    ]);
  });

  it("rejects unknown zones, duplicate cells, bad amounts and malformed ids", async () => {
    const id = (await createDraft()).body.id as string;
    const put = (prices: object[]) =>
      request(app).put(`/api/v1/ops/price-tables/${id}/prices`).set("Authorization", as("ops")).send({ prices });
    const unknown = await put([{ from: zoneCodes[0], to: `${run}-nowhere`, size: "small", amountMillimes: 1 }]);
    expect(unknown.status).toBe(400);
    expect(unknown.body.details.invalid).toEqual(["prices.0.to"]);
    const cell = { from: zoneCodes[0], to: zoneCodes[1], size: "small", amountMillimes: 1 };
    expect((await put([cell, { ...cell, amountMillimes: 2 }])).body.details.invalid).toEqual(["prices.1"]);
    expect((await put([{ ...cell, amountMillimes: 1.5 }])).status).toBe(400);
    expect((await put([{ ...cell, amountMillimes: -1 }])).status).toBe(400);
    expect((await put([{ ...cell, size: "huge" }])).status).toBe(400);
    expect((await request(app).get("/api/v1/ops/price-tables/not-a-uuid").set("Authorization", as("ops"))).status).toBe(404);
    expect((await request(app).get(`/api/v1/ops/price-tables/${randomUUID()}`).set("Authorization", as("ops"))).status).toBe(404);
  });

  it("accepts a full pilot grid above the default 32 kB body limit", async () => {
    const id = (await createDraft()).body.id as string;
    const big = Array.from({ length: 1200 }, (_, i) => ({
      from: zoneCodes[i % 2],
      to: zoneCodes[(i >> 1) % 2],
      size: "small",
      amountMillimes: i,
    }));
    // Duplicates on purpose: the body is parsed (not 413) and then validated (400).
    const res = await request(app)
      .put(`/api/v1/ops/price-tables/${id}/prices`)
      .set("Authorization", as("ops"))
      .send({ prices: big });
    expect(JSON.stringify({ prices: big }).length).toBeGreaterThan(32 * 1024);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("validation_failed");
  });

  it("activation is atomic: concurrent activations leave exactly one active table, readers never see zero or two", async () => {
    const drafts: string[] = [];
    for (let i = 0; i < 4; i++) {
      const id = (await createDraft({ name: `${run} concurrent ${i}` })).body.id as string;
      await request(app)
        .put(`/api/v1/ops/price-tables/${id}/prices`)
        .set("Authorization", as("ops"))
        .send({ prices: grid(1000 + i) });
      drafts.push(id);
    }
    // Make sure one table is active before the race, so readers can expect exactly one.
    expect(
      (await request(app).post(`/api/v1/ops/price-tables/${drafts[0]}/activate`).set("Authorization", as("ops"))).status,
    ).toBe(200);

    let polling = true;
    const seen: number[] = [];
    const poller = (async () => {
      while (polling) seen.push((await activeIds()).length);
    })();
    const results = await Promise.all(
      drafts.slice(1).map((id) => request(app).post(`/api/v1/ops/price-tables/${id}/activate`).set("Authorization", as("ops"))),
    );
    polling = false;
    await poller;

    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const active = await activeIds();
    expect(active).toHaveLength(1);
    expect(drafts.slice(1)).toContain(active[0]);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set([1]));
    const statuses = await q<{ status: string }>("select status from price_tables where id = any($1) order by status", [drafts]);
    expect(statuses.rows.map((r) => r.status)).toEqual(["active", "archived", "archived", "archived"]);
  });

  it("activated and archived tables are read-only; empty drafts and archived tables cannot be activated", async () => {
    const active = (await activeIds())[0];
    const put = await request(app)
      .put(`/api/v1/ops/price-tables/${active}/prices`)
      .set("Authorization", as("ops"))
      .send({ prices: grid(1) });
    expect(put.status).toBe(409);
    expect(put.body.code).toBe("conflict");

    // Re-activating the active table is a no-op.
    expect((await request(app).post(`/api/v1/ops/price-tables/${active}/activate`).set("Authorization", as("ops"))).status).toBe(
      200,
    );

    const empty = (await createDraft()).body.id as string;
    const res = await request(app).post(`/api/v1/ops/price-tables/${empty}/activate`).set("Authorization", as("ops"));
    expect(res.status).toBe(409);
    expect(res.body.details).toEqual({ reason: "empty" });
    expect(await activeIds()).toEqual([active]); // the failed activation changed nothing

    const archived = (
      await q<{ id: string }>("select id from price_tables where status = 'archived' and name like $1 limit 1", [`${run}%`])
    ).rows[0].id;
    expect(
      (await request(app).post(`/api/v1/ops/price-tables/${archived}/activate`).set("Authorization", as("ops"))).status,
    ).toBe(409);
  });

  it("activates only a complete grid once a table uses weight brackets (ADR 0025)", async () => {
    const id = (await createDraft({ name: `${run} incomplete` })).body.id as string;
    // Two routes: one with w2 and w5 only, one with w2 only. Brackets are used, so both are incomplete.
    const put = await request(app)
      .put(`/api/v1/ops/price-tables/${id}/prices`)
      .set("Authorization", as("ops"))
      .send({
        prices: [
          { from: zoneCodes[0], to: zoneCodes[1], size: "small", amountMillimes: 7000 },
          { from: zoneCodes[0], to: zoneCodes[1], size: "small", weightBracket: "w5", amountMillimes: 8000 },
          { from: zoneCodes[1], to: zoneCodes[0], size: "small", amountMillimes: 7000 },
        ],
      });
    expect(put.status).toBe(200);
    expect(put.body.prices.find((c: { to: string }) => c.to === zoneCodes[0]).weightBracket).toBe("w2"); // absent = w2
    const before = await activeIds();
    const res = await request(app).post(`/api/v1/ops/price-tables/${id}/activate`).set("Authorization", as("ops"));
    expect(res.status).toBe(409);
    expect(res.body.details).toMatchObject({ reason: "incomplete_grid", incompleteCells: 2 });
    expect(await activeIds()).toEqual(before);
    // The same route and size twice in one bracket is a duplicate.
    const dup = await request(app)
      .put(`/api/v1/ops/price-tables/${id}/prices`)
      .set("Authorization", as("ops"))
      .send({
        prices: [
          { from: zoneCodes[0], to: zoneCodes[1], size: "small", weightBracket: "w5", amountMillimes: 1 },
          { from: zoneCodes[0], to: zoneCodes[1], size: "small", weightBracket: "w5", amountMillimes: 2 },
        ],
      });
    expect(dup.status).toBe(400);
  });

  it("activates a table without weight brackets (w2 only): every weight costs the same", async () => {
    const id = (await createDraft({ name: `${run} flat` })).body.id as string;
    const flat = zoneCodes.flatMap((from) => zoneCodes.map((to) => ({ from, to, size: "small", amountMillimes: 6500 })));
    await request(app).put(`/api/v1/ops/price-tables/${id}/prices`).set("Authorization", as("ops")).send({ prices: flat });
    const res = await request(app).post(`/api/v1/ops/price-tables/${id}/activate`).set("Authorization", as("ops"));
    expect(res.status).toBe(200);
    // Leave a complete grid active for the next tests (the copy test counts 16 cells).
    const full = (await createDraft({ name: `${run} full again` })).body.id as string;
    await request(app)
      .put(`/api/v1/ops/price-tables/${full}/prices`)
      .set("Authorization", as("ops"))
      .send({ prices: grid(5000) });
    expect((await request(app).post(`/api/v1/ops/price-tables/${full}/activate`).set("Authorization", as("ops"))).status).toBe(
      200,
    );
  });

  it("copies the active table into a new draft", async () => {
    const active = (await activeIds())[0];
    const copy = await createDraft({ name: `${run} copy`, copyFrom: active });
    expect(copy.status).toBe(201);
    expect(copy.body.cellCount).toBe(16);
    expect(new Set(copy.body.prices.map((c: { weightBracket: string }) => c.weightBracket))).toEqual(new Set(brackets));
    expect((await createDraft({ name: `${run} copy`, copyFrom: randomUUID() })).status).toBe(404);
  });

  it("lists newest first with a cursor", async () => {
    const page1 = await request(app).get("/api/v1/ops/price-tables?limit=2").set("Authorization", as("ops"));
    expect(page1.status).toBe(200);
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.nextCursor).toEqual(expect.any(String));
    const page2 = await request(app)
      .get(`/api/v1/ops/price-tables?limit=2&cursor=${page1.body.nextCursor}`)
      .set("Authorization", as("ops"));
    const ids1 = page1.body.items.map((t: { id: string }) => t.id);
    const ids2 = page2.body.items.map((t: { id: string }) => t.id);
    expect(ids2.some((id: string) => ids1.includes(id))).toBe(false);
    expect(new Date(page1.body.items[1].createdAt) >= new Date(page2.body.items[0].createdAt)).toBe(true);
    expect((await request(app).get("/api/v1/ops/price-tables?cursor=garbage").set("Authorization", as("ops"))).status).toBe(400);
  });

  it("needs a second factor for ops once staff_mfa_required is on (#104)", async () => {
    const flagsModule = await import("../src/lib/flags");
    const setFlag = async (on: boolean) => {
      await q(
        "insert into runtime_config (key, value) values ('staff_mfa_required', $1::jsonb) on conflict (key) do update set value = excluded.value",
        [JSON.stringify(on)],
      );
      flagsModule.flags.reset();
    };
    try {
      await setFlag(true);
      const refused = await request(app).get("/api/v1/ops/price-tables").set("Authorization", as("ops"));
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ code: "forbidden", details: { reason: "mfa_required" } });
      const me = await request(app).get("/api/v1/me").set("Authorization", as("ops"));
      expect(me.body.staffMfa).toBe("required");

      const withMfa = `Bearer mfa-${run}-ops`;
      expect((await request(app).get("/api/v1/ops/price-tables").set("Authorization", withMfa)).status).toBe(200);
      expect((await request(app).get("/api/v1/me").set("Authorization", withMfa)).body.staffMfa).toBe("satisfied");
      expect((await request(app).get("/api/v1/me").set("Authorization", as("customer"))).body.staffMfa).toBe("not_required");
    } finally {
      await q("delete from runtime_config where key = 'staff_mfa_required'");
      flagsModule.flags.reset();
    }
    expect((await request(app).get("/api/v1/ops/price-tables").set("Authorization", as("ops"))).status).toBe(200);
  });
});
