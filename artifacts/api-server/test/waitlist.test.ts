import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

// Contract tests for the public waitlist API used by the landing page.
// They pin today's behaviour: any change that breaks them is a breaking API
// change and must be escalated (plan escalation E1) before it ships.

const onConflictDoUpdate = vi.fn();
const values = vi.fn(() => ({ onConflictDoUpdate }));
const insert = vi.fn(() => ({ values }));

vi.mock("@workspace/db", () => ({
  db: { insert },
  waitlistSignupsTable: { email: "email", tag: "tag" },
}));

const { default: app } = await import("../src/app");

beforeEach(() => {
  insert.mockClear();
  values.mockClear();
  onConflictDoUpdate.mockReset();
  onConflictDoUpdate.mockResolvedValue(undefined);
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
