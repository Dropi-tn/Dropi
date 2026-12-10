import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Shared rate limits against a migrated throwaway Postgres (#119). Never production.
const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("rate limits (#119)", () => {
  let dbModule: typeof import("@workspace/db");
  let rl: typeof import("../src/lib/rate-limit");
  const run = `rl-${Date.now()}`;
  const HOUR = 3_600_000;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    rl = await import("../src/lib/rate-limit");
  });
  afterAll(async () => {
    // Only this file's keys, so other test files using rate limits are unaffected.
    const keys = ["burst", "w", "ip:203.0.113.7", "old", "mw:a", "mw:b"].map((k) =>
      rl.hashKey(k.startsWith("mw:") ? `${run}-mw:${k.slice(3)}` : `${run}:${k}`),
    );
    await dbModule.pool.query("delete from rate_limits where key = any($1)", [keys]);
    await dbModule.pool.end();
  });

  it("50 concurrent consumes of a limit of 10 allow exactly 10", async () => {
    const now = Date.now();
    const results = await Promise.all(Array.from({ length: 50 }, () => rl.consume(`${run}:burst`, 10, HOUR, now)));
    expect(results.filter((r) => r.allowed)).toHaveLength(10);
    expect(results.filter((r) => !r.allowed).every((r) => r.remaining === 0 && r.retryAfterSeconds >= 1)).toBe(true);
    const { rows } = await dbModule.pool.query("select count from rate_limits where key = $1", [rl.hashKey(`${run}:burst`)]);
    expect(rows).toEqual([{ count: 10 }]);
  });

  it("counts down remaining and starts again in the next window", async () => {
    const t0 = Math.floor(Date.now() / HOUR) * HOUR + 1000;
    expect(await rl.consume(`${run}:w`, 2, HOUR, t0)).toMatchObject({ allowed: true, remaining: 1 });
    expect(await rl.consume(`${run}:w`, 2, HOUR, t0)).toMatchObject({ allowed: true, remaining: 0 });
    const limited = await rl.consume(`${run}:w`, 2, HOUR, t0);
    expect(limited).toMatchObject({ allowed: false });
    expect(limited.retryAfterSeconds).toBe(HOUR / 1000 - 1);
    expect(await rl.consume(`${run}:w`, 2, HOUR, t0 + HOUR)).toMatchObject({ allowed: true, remaining: 1 });
  });

  it("stores only a hash of the key", async () => {
    await rl.consume(`${run}:ip:203.0.113.7`, 5, HOUR);
    const { rows } = await dbModule.pool.query("select key from rate_limits where key like '%203.0.113.7%'");
    expect(rows).toHaveLength(0);
  });

  it("expired windows are cleaned, current ones kept", async () => {
    const expired = rl.hashKey(`${run}:old`);
    await dbModule.pool.query(
      "insert into rate_limits (key, window_start, count, expires_at) values ($1, now() - interval '10 minutes', 3, now() - interval '9 minutes')",
      [expired],
    );
    await rl.consume(`${run}:w`, 100, HOUR); // a current window
    await rl.cleanupExpired();
    expect((await dbModule.pool.query("select 1 from rate_limits where key = $1", [expired])).rowCount).toBe(0);
    expect(
      (await dbModule.pool.query("select 1 from rate_limits where key = $1", [rl.hashKey(`${run}:w`)])).rowCount,
    ).toBeGreaterThan(0);
  });

  it("middleware answers 429 rate_limited with Retry-After", async () => {
    const { rateLimit } = await import("../src/middlewares/rate-limit");
    const { errorHandler } = await import("../src/middlewares/errors");
    const app = express();
    app.get(
      "/api/v1/ping",
      rateLimit({ name: `${run}-mw`, limit: 2, windowMs: HOUR, key: (req) => req.get("X-Client") }),
      (_req, res) => {
        res.json({ ok: true });
      },
    );
    app.use(errorHandler);
    const hit = (client?: string) =>
      client ? request(app).get("/api/v1/ping").set("X-Client", client) : request(app).get("/api/v1/ping");
    expect((await hit("a")).status).toBe(200);
    expect((await hit("a")).headers["ratelimit-policy"]).toBe("2;w=3600");
    const limited = await hit("a");
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe("rate_limited");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    expect((await hit("b")).status).toBe(200); // per key
    expect((await hit()).status).toBe(200); // no key -> not limited
  });
});
