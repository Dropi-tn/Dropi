import { Writable } from "node:stream";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Cloud Logging severity, stack traces and request ids (#60), through the real app
// with the production logger options, written to memory.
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
  return { ...original, logger: pino({ level: "info", ...original.loggerOptions }, stream) };
});

// The waitlist insert fails with a pg-like error carrying the email in `detail`.
vi.mock("@workspace/db", () => ({
  db: {
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () =>
          Promise.reject(Object.assign(new Error("connection terminated"), { detail: "Key (email)=(rania@example.tn)" })),
      }),
    }),
    execute: () => Promise.resolve({ rows: [{ count: 1 }] }),
  },
  pool: {},
  waitlistSignupsTable: {},
  rateLimitsTable: {},
}));

const { default: app } = await import("../src/app");
const { formatters, SEVERITY } = await import("../src/lib/logger");
const parsed = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>);

describe("log formatter (#60)", () => {
  it("maps every pino level to a Cloud Logging severity and keeps the numeric level", () => {
    expect(SEVERITY).toEqual({
      trace: "DEBUG",
      debug: "DEBUG",
      info: "INFO",
      warn: "WARNING",
      error: "ERROR",
      fatal: "CRITICAL",
    });
    expect(formatters.level("warn", 40)).toEqual({ severity: "WARNING", level: 40 });
    expect(formatters.level("custom", 35)).toEqual({ severity: "DEFAULT", level: 35 });
  });

  it("copies an error's stack into stack_trace, leaves other lines alone", () => {
    const err = { message: "boom", stack: "Error: boom\n    at x (y.ts:1:1)" };
    expect(formatters.log({ err })).toEqual({ err, stack_trace: err.stack });
    expect(formatters.log({ a: 1 })).toEqual({ a: 1 });
  });
});

describe("request logs (#60)", () => {
  beforeEach(() => {
    lines.length = 0;
  });

  it("every response carries a generated X-Request-Id, also in the log line", async () => {
    const a = await request(app).get("/api/healthz");
    const b = await request(app).get("/api/healthz");
    expect(a.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(b.headers["x-request-id"]).not.toBe(a.headers["x-request-id"]);
    const completed = parsed().find((l) => (l.req as { id?: string } | undefined)?.id === a.headers["x-request-id"]);
    expect(completed).toMatchObject({ severity: "INFO", message: "request completed" });
  });

  it("reuses a well-formed incoming X-Request-Id and replaces a malformed one", async () => {
    expect((await request(app).get("/api/healthz").set("X-Request-Id", "client-req-12345")).headers["x-request-id"]).toBe(
      "client-req-12345",
    );
    const bad = await request(app).get("/api/healthz").set("X-Request-Id", "<script>");
    expect(bad.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect((await request(app).get("/api/nope")).headers["x-request-id"]).toBeDefined(); // 404s too
  });

  it("a 500 logs severity ERROR with a stack, the request id, and no email, body or query", async () => {
    const res = await request(app)
      .post("/api/waitlist?ref=rania@example.tn")
      .send({ email: "rania@example.tn", tag: "waitlist" });
    expect(res.status).toBe(500);
    const error = parsed().find((l) => l.severity === "ERROR");
    expect(error).toBeDefined();
    expect(error!.stack_trace).toMatch(/^Error: connection terminated\n\s+at /);
    expect((error!.req as { id: string }).id).toBe(res.headers["x-request-id"]);
    const out = lines.join("\n");
    expect(out).not.toContain("rania");
    expect(out).not.toContain("ref=");
  });
});
