import { Writable } from "node:stream";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Through the real app (pino-http builds `req.log`), not a standalone logger (#91):
// pino-http falls back to the standard `err` serializer unless app.ts passes its own.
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
  // Same serializers and redact list as production, written to memory instead of stdout.
  const logger = pino(
    { serializers: { err: original.serializeError, error: original.serializeError }, redact: original.redactPaths },
    stream,
  );
  return { ...original, logger };
});

// What node-postgres throws on a unique violation: the row value is in `detail`.
const uniqueViolation = Object.assign(new Error("duplicate key value violates unique constraint"), {
  code: "23505",
  detail: "Key (email)=(alice@example.tn) already exists.",
  where: "COPY waitlist_signups, line 1: alice@example.tn",
  parameters: ["alice@example.tn"],
  constraint: "waitlist_signups_email_key",
});

vi.mock("@workspace/db", () => ({
  db: {
    insert: () => ({
      values: () => ({ onConflictDoUpdate: () => Promise.reject(uniqueViolation) }),
    }),
  },
  pool: {},
  waitlistSignupsTable: {},
}));

const { default: app } = await import("../src/app");

describe("personal data stays out of req.log (#91)", () => {
  beforeEach(() => {
    lines.length = 0;
  });

  it("a database error logged by the waitlist route contains no email", async () => {
    const res = await request(app).post("/api/waitlist").send({ email: "alice@example.tn", tag: "waitlist" });

    expect(res.status).toBe(500);
    const out = lines.join("");
    expect(out).toContain("Failed to save waitlist signup");
    expect(out).not.toContain("alice@example.tn");
    expect(out).not.toContain('"detail"');
    expect(out).not.toContain('"parameters"');
    expect(out).not.toContain('"where"');
    // Useful, non-personal diagnostics are kept.
    expect(out).toContain("23505");
    expect(out).toContain("waitlist_signups_email_key");
  });
});
