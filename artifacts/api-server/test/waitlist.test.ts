import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

// Contract tests for the public waitlist API used by the landing page.
// They pin today's behaviour: any change that breaks them is a breaking API
// change and must be escalated (plan escalation E1) before it ships.

const onConflictDoUpdate = vi.fn();
const values = vi.fn(() => ({ onConflictDoUpdate }));
const insert = vi.fn(() => ({ values }));
// Rate-limit counter (#119/#120): `{ rows: [{ count }] }` = allowed, `{ rows: [] }` = limited.
const execute = vi.fn();

vi.mock("@workspace/db", () => ({
  db: { insert, execute },
  waitlistSignupsTable: { email: "email", tag: "tag" },
}));

const { default: app } = await import("../src/app");

beforeEach(() => {
  insert.mockClear();
  values.mockClear();
  onConflictDoUpdate.mockReset();
  onConflictDoUpdate.mockResolvedValue(undefined);
  execute.mockReset();
  execute.mockResolvedValue({ rows: [{ count: 1 }] });
});

describe("POST /api/waitlist abuse protection (#120)", () => {
  it("accepts a honeypot submission with the normal 201 but stores nothing", async () => {
    const res = await request(app)
      .post("/api/waitlist")
      .send({ email: "bot@exemple.tn", tag: "waitlist", website: "http://spam.example" });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ success: true, message: "Signup saved." });
    expect(insert).not.toHaveBeenCalled();
  });

  it("an empty honeypot is a normal signup", async () => {
    const res = await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist", website: "" });
    expect(res.status).toBe(201);
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it("over the limit -> 429 rate_limited with Retry-After, nothing stored", async () => {
    execute.mockResolvedValue({ rows: [] });
    const res = await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist" });
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ error: expect.any(String), code: "rate_limited" });
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    expect(insert).not.toHaveBeenCalled();
  });

  it("checks one IP limit and one email limit per request", async () => {
    // No opportunistic clean-up of expired counters (2 % of requests) in this count.
    const random = vi.spyOn(Math, "random").mockReturnValue(0.99);
    try {
      await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist" });
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      random.mockRestore();
    }
  });

  it("a counter failure does not block signups (fails open)", async () => {
    execute.mockRejectedValue(new Error("db down"));
    const res = await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist" });
    expect(res.status).toBe(201);
  });
});

describe("POST /api/waitlist", () => {
  it("saves a waitlist signup and answers 201", async () => {
    const res = await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist" });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ success: true, message: "Signup saved." });
    expect(values).toHaveBeenCalledWith({
      email: "sami@exemple.tn",
      firstName: null,
      tag: "waitlist",
      monthlyOrders: null,
    });
  });

  it("trims and lower-cases the email before saving", async () => {
    await request(app).post("/api/waitlist").send({ email: "  Sami@Exemple.TN ", tag: "waitlist" });

    expect(values).toHaveBeenCalledWith(expect.objectContaining({ email: "sami@exemple.tn" }));
  });

  it("upserts on (email, tag) so a repeat signup updates the row", async () => {
    await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist", monthlyOrders: "20-100" });

    const [arg] = onConflictDoUpdate.mock.calls[0];
    expect(arg.target).toEqual(["email", "tag"]);
    expect(arg.set).toMatchObject({ monthlyOrders: "20-100" });
  });

  it("accepts the seller-guide tag with a first name", async () => {
    const res = await request(app)
      .post("/api/waitlist")
      .send({ email: "lina@exemple.tn", tag: "seller-guide", firstName: " Lina " });

    expect(res.status).toBe(201);
    expect(values).toHaveBeenCalledWith(expect.objectContaining({ firstName: "Lina" }));
  });

  it("refuses the seller-guide tag without a first name", async () => {
    const res = await request(app).post("/api/waitlist").send({ email: "lina@exemple.tn", tag: "seller-guide" });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "Please enter your first name.",
      code: "validation_failed",
      requestId: expect.any(String),
    });
    expect(insert).not.toHaveBeenCalled();
  });

  it.each([
    ["an invalid email", { email: "not-an-email", tag: "waitlist" }],
    ["a missing email", { tag: "waitlist" }],
    ["a missing tag", { email: "sami@exemple.tn" }],
    ["an unknown tag", { email: "sami@exemple.tn", tag: "time-calculator" }],
    ["an unknown monthlyOrders value", { email: "sami@exemple.tn", tag: "waitlist", monthlyOrders: "lots" }],
    ["a body that is an array", [{ email: "sami@exemple.tn", tag: "waitlist" }]],
  ])("refuses %s with 400", async (_label, body) => {
    const res = await request(app)
      .post("/api/waitlist")
      .send(body as object);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "Please check your signup details.",
      code: "validation_failed",
      requestId: expect.any(String),
    });
    expect(insert).not.toHaveBeenCalled();
  });

  it("answers 500 when the database write fails", async () => {
    onConflictDoUpdate.mockRejectedValueOnce(new Error("connection lost"));

    const res = await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist" });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "Signup could not be saved.", code: "internal", requestId: expect.any(String) });
  });
});

describe("GET /api/seller-guide.pdf", () => {
  it("serves the guide as a PDF download", async () => {
    const res = await request(app).get("/api/seller-guide.pdf").buffer(true);

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("application/pdf");
    expect(res.headers["content-disposition"]).toContain("guide-anti-retours.pdf");
    expect(Buffer.from(res.body).subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("POST /api/waitlist time calculator (#122)", () => {
  const report = {
    method: "post",
    parcelsPerYear: 6,
    senderTripMinutes: 40,
    waitingMinutes: 20,
    recipientMoves: true,
    recipientTripMinutes: 40,
    city: " Tunis ",
  };
  const calc = (extra: object = {}, r: object = report) =>
    request(app)
      .post("/api/waitlist")
      .send({
        email: "nour@exemple.tn",
        firstName: "Nour",
        tag: "time-calculator",
        lang: "ar",
        sendReport: true,
        report: r,
        ...extra,
      });

  it("saves the signup with the report and server-computed hours, same 201 body", async () => {
    const res = await calc({}, { ...report, hoursPerYear: 999 });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ success: true, message: "Signup saved." });
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        tag: "time-calculator",
        lang: "ar",
        sendReport: true,
        report: {
          method: "post",
          parcelsPerYear: 6,
          senderTripMinutes: 40,
          waitingMinutes: 20,
          recipientMoves: true,
          recipientTripMinutes: 40,
          city: "Tunis",
          hoursPerYear: 10,
        },
      }),
    );
  });

  it("the recipient trip counts only when the recipient travels", async () => {
    await calc({}, { ...report, recipientMoves: false });
    expect(values).toHaveBeenCalledWith(expect.objectContaining({ report: expect.objectContaining({ hoursPerYear: 6 }) }));
  });

  it.each([
    ["no report", { report: undefined }, report],
    ["unknown key", {}, { ...report, extra: "x" }],
    ["unknown method", {}, { ...report, method: "La Poste" }],
    ["too many parcels", {}, { ...report, parcelsPerYear: 201 }],
    ["minutes out of range", {}, { ...report, waitingMinutes: 301 }],
    ["decimal parcels", {}, { ...report, parcelsPerYear: 1.5 }],
    ["city too long", {}, { ...report, city: "x".repeat(81) }],
    ["oversized report", {}, { ...report, city: "x".repeat(20_000) }],
    ["bad lang", { lang: "de" }, report],
  ])("%s -> 400, nothing stored", async (_, extra, r) => {
    const res = await calc(extra, r);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "Please check your signup details.",
      code: "validation_failed",
      requestId: expect.any(String),
    });
    expect(insert).not.toHaveBeenCalled();
  });

  it("requires a first name like the seller guide", async () => {
    const res = await calc({ firstName: " " });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "Please enter your first name.",
      code: "validation_failed",
      requestId: expect.any(String),
    });
  });

  it("other tags never store calculator fields", async () => {
    await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist", lang: "fr", sendReport: true });
    const stored = (values.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(stored).not.toHaveProperty("report");
    expect(stored).not.toHaveProperty("sendReport");
  });
});
