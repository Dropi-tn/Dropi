import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

// The app imports the database package; health checks must not need a database.
const query = vi.fn();
vi.mock("@workspace/db", () => ({ db: {}, pool: { query }, waitlistSignupsTable: {} }));

const { default: app } = await import("../src/app");

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue({ rows: [{ "?column?": 1 }] });
});

describe("GET /api/healthz", () => {
  it("answers 200 with status ok", async () => {
    const res = await request(app).get("/api/healthz");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("does not touch the database", async () => {
    await request(app).get("/api/healthz");
    expect(query).not.toHaveBeenCalled();
  });
});

describe("GET /api/readyz", () => {
  it("answers 200 when the database answers", async () => {
    const res = await request(app).get("/api/readyz");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(query).toHaveBeenCalledWith("select 1");
  });

  it("answers 503 when the database is unreachable", async () => {
    query.mockRejectedValueOnce(new Error("connection refused"));
    const res = await request(app).get("/api/readyz");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: "Datastore unavailable.", code: "unavailable", requestId: expect.any(String) });
  });
});
