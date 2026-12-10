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
    await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist" });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("a counter failure does not block signups (fails open)", async () => {
    execute.mockRejectedValue(new Error("db down"));
    const res = await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist" });
    expect(res.status).toBe(201);
  });
});

describe("POST /api/waitlist", () => {
  it("saves a waitlist signup and answers 201", async () => {
    const res = await request(app)
      .post("/api/waitlist")
      .send({ email: "sami@exemple.tn", tag: "waitlist" });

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
    await request(app)
      .post("/api/waitlist")
      .send({ email: "  Sami@Exemple.TN ", tag: "waitlist" });

    expect(values).toHaveBeenCalledWith(expect.objectContaining({ email: "sami@exemple.tn" }));
  });

  it("upserts on (email, tag) so a repeat signup updates the row", async () => {
    await request(app)
      .post("/api/waitlist")
      .send({ email: "sami@exemple.tn", tag: "waitlist", monthlyOrders: "20-100" });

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
    const res = await request(app)
      .post("/api/waitlist")
      .send({ email: "lina@exemple.tn", tag: "seller-guide" });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Please enter your first name." });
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
    const res = await request(app).post("/api/waitlist").send(body as object);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Please check your signup details." });
    expect(insert).not.toHaveBeenCalled();
  });

  it("answers 500 when the database write fails", async () => {
    onConflictDoUpdate.mockRejectedValueOnce(new Error("connection lost"));

    const res = await request(app)
      .post("/api/waitlist")
      .send({ email: "sami@exemple.tn", tag: "waitlist" });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "Signup could not be saved." });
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
