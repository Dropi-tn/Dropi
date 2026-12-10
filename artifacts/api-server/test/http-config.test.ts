import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { allowedOrigins, TRUSTED_PROXIES } from "../src/lib/http-config";

vi.mock("@workspace/db", () => ({ db: {}, pool: { query: vi.fn() }, waitlistSignupsTable: {} }));
const { default: app } = await import("../src/app");

// A probe app with the production trust setting; supertest connects via loopback,
// which plays the role of the Google front end's link-local socket.
const probe = express();
probe.set("trust proxy", TRUSTED_PROXIES);
probe.get("/ip", (req, res) => {
  res.json({ ip: req.ip });
});
const ipFor = async (xff?: string) =>
  (await (xff ? request(probe).get("/ip").set("X-Forwarded-For", xff) : request(probe).get("/ip"))).body.ip;

describe("trust proxy (chains measured on production)", () => {
  it("Firebase Hosting chain: client before the Google proxy", async () => {
    expect(await ipFor("197.244.215.16,142.250.32.161")).toBe("197.244.215.16");
    expect(await ipFor("197.244.215.16, 66.249.93.32")).toBe("197.244.215.16");
  });
  it("direct URL: the appended client wins over a spoofed value", async () => {
    expect(await ipFor("197.244.215.16")).toBe("197.244.215.16");
    expect(await ipFor("6.6.6.6,197.244.215.16")).toBe("197.244.215.16");
  });
  it("does not trust Google Cloud customer ranges", async () => {
    expect(await ipFor("6.6.6.6,34.120.1.1")).toBe("34.120.1.1");
  });
});

describe("CORS allow-list", () => {
  it("defaults to the project's Hosting origins plus local dev", () => {
    expect(allowedOrigins({ GCLOUD_PROJECT: "dropi-tn" })).toEqual([
      "https://dropi-tn.web.app",
      "https://dropi-tn.firebaseapp.com",
      "http://localhost:5173",
      "http://127.0.0.1:5000",
    ]);
    expect(allowedOrigins({ CORS_ALLOWED_ORIGINS: "https://a.tn, https://b.tn" })).toEqual(["https://a.tn", "https://b.tn"]);
  });
  it("sends no allow-origin header to a foreign origin", async () => {
    const res = await request(app).get("/api/healthz").set("Origin", "https://evil.example");
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
  it("allows a listed origin", async () => {
    const res = await request(app).get("/api/healthz").set("Origin", "http://localhost:5173");
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
  });
});

describe("body limit", () => {
  it("rejects a JSON body over 32 kB with 413", async () => {
    const res = await request(app)
      .post("/api/waitlist")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ email: "a@exemple.tn", tag: "waitlist", pad: "x".repeat(40_000) }));
    expect(res.status).toBe(413);
  });
});
