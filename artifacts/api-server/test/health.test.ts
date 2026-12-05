import { describe, expect, it, vi } from "vitest";
import request from "supertest";

// The app imports the database package; health checks must not need a database.
vi.mock("@workspace/db", () => ({ db: {}, waitlistSignupsTable: {} }));

const { default: app } = await import("../src/app");

describe("GET /api/healthz", () => {
  it("answers 200 with status ok", async () => {
    const res = await request(app).get("/api/healthz");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });
});
