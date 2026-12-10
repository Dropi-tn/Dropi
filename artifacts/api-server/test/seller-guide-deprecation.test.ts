import { Writable } from "node:stream";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Seller guide deprecation (#126): every PDF download and seller-guide signup writes
// one countable log line (event/feature/via) without personal data. Responses are
// unchanged (pinned by waitlist.test.ts).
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

vi.mock("@workspace/db", () => ({
  db: {
    insert: () => ({ values: () => ({ onConflictDoUpdate: () => Promise.resolve() }) }),
    // Rate-limit counters (#119): always under the limit.
    execute: () => Promise.resolve({ rows: [{ count: 1 }] }),
  },
  pool: {},
  waitlistSignupsTable: {},
  rateLimitsTable: {},
}));

const { default: app } = await import("../src/app");

const deprecatedUses = () =>
  lines
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => l.event === "deprecated_use" && l.feature === "seller_guide");

describe("seller guide deprecation logging (#126)", () => {
  beforeEach(() => {
    lines.length = 0;
  });

  it("logs each PDF download as via=pdf", async () => {
    const res = await request(app).get("/api/seller-guide.pdf");
    expect(res.status).toBe(200);
    expect(deprecatedUses()).toEqual([expect.objectContaining({ via: "pdf", level: 30 })]);
  });

  it("logs a seller-guide signup as via=signup, without the email or first name", async () => {
    const res = await request(app)
      .post("/api/waitlist")
      .send({ email: "amira@example.tn", firstName: "Amira", tag: "seller-guide" });
    expect(res.status).toBe(201);
    expect(deprecatedUses()).toEqual([expect.objectContaining({ via: "signup" })]);
    expect(lines.join("\n")).not.toMatch(/amira/i);
  });

  it("does not log other signups as deprecated use", async () => {
    expect((await request(app).post("/api/waitlist").send({ email: "sami@example.tn", tag: "waitlist" })).status).toBe(201);
    expect(deprecatedUses()).toEqual([]);
  });
});
