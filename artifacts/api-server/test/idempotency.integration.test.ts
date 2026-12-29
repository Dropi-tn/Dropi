import { randomUUID } from "node:crypto";
import express, { Router } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Idempotency-Key middleware against a migrated throwaway Postgres (#145). Never production.
const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("Idempotency-Key (#145)", () => {
  let dbModule: typeof import("@workspace/db");
  let app: express.Express;
  let userId: string;
  let otherUserId: string;
  let sideEffects = 0;
  const prefix = `idem-${Date.now()}-`;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    const { idempotent } = await import("../src/middlewares/idempotency");
    const { errorHandler } = await import("../src/middlewares/errors");
    const insert = async (n: string) =>
      (await dbModule.pool.query<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [prefix + n]))
        .rows[0].id;
    userId = await insert("a");
    otherUserId = await insert("b");

    const routes = Router()
      .post("/orders", idempotent({ required: true }), async (req, res) => {
        sideEffects++;
        await new Promise((r) => setTimeout(r, 150)); // long enough for concurrent retries to overlap
        res.status(201).json({ id: `order-${sideEffects}`, note: req.body.note });
      })
      .post("/optional", idempotent(), (_req, res) => {
        sideEffects++;
        res.json({ ok: true });
      })
      .post("/flaky", idempotent({ required: true }), (_req, _res) => {
        sideEffects++;
        throw new Error("boom");
      });
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const id = req.get("X-Test-User") === "b" ? otherUserId : userId;
      req.auth = { token: {} as never, principal: { userId: id } as never };
      next();
    });
    app.use("/api/v1", routes);
    app.use(errorHandler);
  });

  afterAll(async () => {
    await dbModule.pool.query("delete from users where firebase_uid like $1", [`${prefix}%`]); // cascades to the keys
    await dbModule.pool.end();
  });

  const post = (path: string, key: string | null, body: object, user = "a") => {
    const r = request(app).post(`/api/v1${path}`).set("X-Test-User", user).send(body);
    return key ? r.set("Idempotency-Key", key) : r;
  };
  const rows = async (key: string) => (await dbModule.pool.query("select * from idempotency_keys where key = $1", [key])).rows;

  it("replays the identical response and keeps one row", async () => {
    const key = randomUUID();
    const before = sideEffects;
    const first = await post("/orders", key, { note: "x", size: "s" });
    const again = await post("/orders", key, { size: "s", note: "x" }); // key order does not matter
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.body).toEqual(first.body);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(sideEffects - before).toBe(1);
    expect(await rows(key)).toHaveLength(1);
    expect((await rows(key))[0]).toMatchObject({ status: "completed", response_code: 201 });
  });

  it("10 concurrent identical requests -> 1 side effect", async () => {
    const key = randomUUID();
    const before = sideEffects;
    const results = await Promise.all(Array.from({ length: 10 }, () => post("/orders", key, { note: "c" })));
    expect(sideEffects - before).toBe(1);
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201).length).toBeGreaterThanOrEqual(1);
    expect(statuses.every((s) => s === 201 || s === 409)).toBe(true);
    for (const r of results.filter((r) => r.status === 409)) expect(r.body.code).toBe("idempotency_in_progress");
    const after = await post("/orders", key, { note: "c" }); // once done, every retry gets the stored response
    expect(after.status).toBe(201);
    expect(sideEffects - before).toBe(1);
  });

  it("same key with a different body -> 422 idempotency_mismatch", async () => {
    const key = randomUUID();
    await post("/orders", key, { note: "one" });
    const res = await post("/orders", key, { note: "two" });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe("idempotency_mismatch");
  });

  it("keys are per user: another user's key is independent", async () => {
    const key = randomUUID();
    const before = sideEffects;
    await post("/orders", key, { note: "u" }, "a");
    const res = await post("/orders", key, { note: "u" }, "b");
    expect(res.status).toBe(201);
    expect(res.headers["idempotent-replayed"]).toBeUndefined();
    expect(sideEffects - before).toBe(2);
  });

  it("required: missing key -> 400; malformed key -> 400; optional route works without a key", async () => {
    expect((await post("/orders", null, {})).body).toMatchObject({ code: "validation_failed" });
    expect((await post("/orders", "not-a-uuid", {})).status).toBe(400);
    expect((await post("/optional", null, {})).status).toBe(200);
  });

  it("a 5xx releases the key so the client can retry", async () => {
    const key = randomUUID();
    expect((await post("/flaky", key, {})).status).toBe(500);
    // The key is released after the response is sent (res "finish"): wait for it, don't guess (#459).
    await vi.waitFor(async () => expect(await rows(key)).toHaveLength(0), { timeout: 5_000, interval: 25 });
    expect((await post("/flaky", key, {})).status).toBe(500); // retried, not 409
  });

  it("expired (48 h) and abandoned in-progress keys are taken over", async () => {
    const expired = randomUUID();
    await post("/orders", expired, { note: "old" });
    await dbModule.pool.query("update idempotency_keys set created_at = now() - interval '49 hours' where key = $1", [expired]);
    const before = sideEffects;
    const res = await post("/orders", expired, { note: "new body is fine after expiry" });
    expect(res.status).toBe(201);
    expect(sideEffects - before).toBe(1);

    const stuck = randomUUID();
    await dbModule.pool.query(
      "insert into idempotency_keys (user_id, key, request_hash, status, created_at) values ($1, $2, 'h', 'in_progress', now() - interval '3 minutes')",
      [userId, stuck],
    );
    expect((await post("/orders", stuck, { note: "s" })).status).toBe(201);
  });
});
