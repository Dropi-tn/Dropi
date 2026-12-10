import express from "express";
import pinoHttp from "pino-http";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { logger } from "../src/lib/logger";
import { errorHandler } from "../src/middlewares/errors";

// The app imports the database package; these paths never touch the database.
vi.mock("@workspace/db", () => ({ db: {}, pool: {}, waitlistSignupsTable: {} }));

const { default: app } = await import("../src/app");

describe("JSON error responses", () => {
  it("answers malformed JSON with 400 JSON (no HTML, no stack)", async () => {
    const res = await request(app)
      .post("/api/waitlist")
      .set("Content-Type", "application/json")
      .send("{");

    expect(res.status).toBe(400);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.body).toEqual({ error: "Invalid JSON body.", code: "invalid_json", requestId: expect.any(String) });
  });

  it("answers an oversized JSON body with 413 JSON", async () => {
    const res = await request(app)
      .post("/api/waitlist")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ email: "a@exemple.tn", tag: "waitlist", pad: "x".repeat(200_000) }));

    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: "Request body too large.", code: "payload_too_large", requestId: expect.any(String) });
  });

  it("answers unknown /api paths with 404 JSON", async () => {
    const res = await request(app).get("/api/does-not-exist");

    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.body).toEqual({ error: "Not found.", code: "not_found", requestId: expect.any(String) });
    // The same id as the X-Request-Id header and the logs (#60), so support can find them.
    expect(res.body.requestId).toBe(res.headers["x-request-id"]);
  });

  it("answers unexpected errors with 500, a request id and no stack", async () => {
    const boom = express();
    boom.use(pinoHttp({ logger }));
    boom.get("/boom", () => {
      throw new Error("secret internal detail");
    });
    boom.use(errorHandler);

    const res = await request(boom).get("/boom");

    expect(res.status).toBe(500);
    expect(res.body.error).toBe("Internal server error.");
    expect(res.body.code).toBe("internal");
    expect(typeof res.body.requestId).toBe("string");
    expect(JSON.stringify(res.body)).not.toContain("secret internal detail");
  });
});
