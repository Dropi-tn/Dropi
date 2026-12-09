import request from "supertest";
import { describe, expect, it } from "vitest";
import app from "../src/app";
import { addDays, tunisToday } from "../src/routes/v1/catalog";

// GET /v1/zones and /v1/slots (#139): input validation and date helpers (no database).

describe("catalog helpers", () => {
  it("tunisToday uses Africa/Tunis (UTC+1)", () => {
    expect(tunisToday(new Date("2030-01-01T22:59:59Z"))).toBe("2030-01-01");
    expect(tunisToday(new Date("2030-01-01T23:00:00Z"))).toBe("2030-01-02");
  });

  it("addDays handles month ends and rejects impossible dates", () => {
    expect(addDays("2030-01-31", 1)).toBe("2030-02-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2030-02-30", 1)).toBeNull();
  });
});

describe("GET /api/v1/slots validation", () => {
  const today = tunisToday();
  it.each([
    ["missing zone", `/api/v1/slots?date=${today}`],
    ["bad zone", `/api/v1/slots?zone=Tunis&date=${today}`],
    ["missing date", "/api/v1/slots?zone=tunis"],
    ["bad date", "/api/v1/slots?zone=tunis&date=2030-02-30"],
    ["past date", `/api/v1/slots?zone=tunis&date=${addDays(today, -1)}`],
    ["too far ahead", `/api/v1/slots?zone=tunis&date=${addDays(today, 61)}`],
  ])("%s -> 400 validation_failed, not cached", async (_, url) => {
    const res = await request(app).get(url);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("validation_failed");
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });

  it("other methods are not public", async () => {
    expect((await request(app).post("/api/v1/zones")).status).toBe(401);
    expect((await request(app).post("/api/v1/slots")).status).toBe(401);
  });
});
