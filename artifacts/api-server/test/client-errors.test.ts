import { Writable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

// POST /api/client-errors (#197): log-only browser error reports.
const lines = vi.hoisted(() => [] as string[]);
vi.mock("../src/lib/logger", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/logger")>();
  const { default: pino } = await import("pino");
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  const logger = pino({ serializers: { err: original.serializeError }, redact: original.redactPaths }, stream);
  return { ...original, logger };
});

const execute = vi.fn(); // rate-limit counter: `{ rows: [{ count }] }` = allowed, `{ rows: [] }` = limited
vi.mock("@workspace/db", () => ({ db: { execute }, pool: {}, rateLimitsTable: {} }));

const { default: app } = await import("../src/app");
const { scrubMessage, isOwnError, browserFamily } = await import("../src/routes/client-errors");

const valid = {
  kind: "error",
  message: "TypeError: x is undefined",
  source: "/assets/index-abc.js",
  line: 1,
  column: 2048,
  surface: "landing",
  lang: "fr",
};

beforeEach(() => {
  lines.length = 0;
  execute.mockReset();
  execute.mockResolvedValue({ rows: [{ count: 1 }] });
});

/** The client_error lines written so far. */
const reports = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === "client_error");

describe("POST /api/client-errors (#197)", () => {
  it("logs one of our own errors at ERROR and answers 204", async () => {
    const res = await request(app)
      .post("/api/client-errors")
      .set("User-Agent", "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537")
      .send(valid);
    expect(res.status).toBe(204);
    expect(reports()).toHaveLength(1);
    expect(reports()[0]).toMatchObject({
      level: 50,
      surface: "landing",
      kind: "error",
      source: "/assets/index-abc.js",
      line: 1,
      browser: "chrome/mobile",
    });
    expect(reports()[0].msg).toBe("client error (landing): TypeError: x is undefined");
    expect(lines.join("")).not.toContain("Mozilla");
  });

  it("removes emails, phone numbers and tokens from the message (no form values)", async () => {
    await request(app)
      .post("/api/client-errors")
      .send({ ...valid, message: "Invalid email sami@exemple.tn for +216 20 123 456 token eyJhbGciOiJSUzI1NiIsImtpZCI6Ij" });
    expect(reports()[0].msg).toBe("client error (landing): Invalid email [email] for [number] token [token]");
  });

  it("drops errors from other origins and the opaque 'Script error.' but still answers 204", async () => {
    for (const report of [
      { ...valid, source: "chrome-extension://abc/content.js" },
      { ...valid, source: "https://evil.example/x.js" },
      { ...valid, source: "//cdn.example/x.js" },
      { ...valid, message: "Script error.", source: "" },
    ]) {
      expect((await request(app).post("/api/client-errors").send(report)).status).toBe(204);
    }
    expect(reports()).toHaveLength(0);
  });

  it("rejects unknown fields and bad values with 400 validation_failed, logging nothing", async () => {
    for (const body of [
      { ...valid, email: "sami@exemple.tn" },
      { ...valid, surface: "admin" },
      { ...valid, message: "" },
      { ...valid, message: "x".repeat(501) },
      {},
    ]) {
      const res = await request(app).post("/api/client-errors").send(body);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: "validation_failed" });
    }
    expect(reports()).toHaveLength(0);
  });

  it("over the per-IP limit -> 429 rate_limited with Retry-After", async () => {
    execute.mockResolvedValue({ rows: [] });
    const res = await request(app).post("/api/client-errors").send(valid);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ code: "rate_limited" });
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("is outside /v1, so it needs no App Check token even when App Check is enforced", async () => {
    vi.stubEnv("APP_CHECK_ENFORCE", "true");
    try {
      expect((await request(app).post("/api/client-errors").send(valid)).status).toBe(204);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("client error helpers", () => {
  it("scrubMessage keeps short numbers (line numbers, counts) and caps the length", () => {
    expect(scrubMessage("Expected 3 items at 12:40")).toBe("Expected 3 items at 12:40");
    expect(scrubMessage("code 123456")).toBe("code [number]");
    expect(scrubMessage("a".repeat(10) + " " + "b".repeat(600)).length).toBeLessThanOrEqual(500);
  });
  it("isOwnError accepts our paths and empty sources", () => {
    expect(isOwnError({ message: "x", source: "/web-assets/app-1.js" })).toBe(true);
    expect(isOwnError({ message: "x" })).toBe(true);
    expect(isOwnError({ message: "x", source: "moz-extension://a/b.js" })).toBe(false);
  });
  it("browserFamily is coarse", () => {
    expect(browserFamily("Mozilla/5.0 (iPhone) Version/17 Mobile Safari/604")).toBe("safari/mobile");
    expect(browserFamily("Mozilla/5.0 Firefox/131")).toBe("firefox");
    expect(browserFamily(undefined)).toBe("other");
  });
});
