import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";

// Runs only when DATABASE_URL points at a migrated test database (CI does this).
// Never point it at production: every test empties waitlist_signups. It also runs as the restricted
// app role `dropi_app` (no TRUNCATE), hence DELETE rather than TRUNCATE (#64).
const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("waitlist against PostgreSQL", () => {
  let app: typeof import("../src/app").default;
  let dbModule: typeof import("@workspace/db");

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
  });

  beforeEach(async () => {
    await dbModule.pool.query("DELETE FROM waitlist_signups");
  });

  afterAll(async () => {
    await dbModule?.pool.end();
  });

  const rows = async () =>
    (
      await dbModule.pool.query(
        "SELECT email, tag, first_name, monthly_orders FROM waitlist_signups ORDER BY id",
      )
    ).rows;

  it("stores one row per email and tag, updating it on repeat", async () => {
    await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist" }).expect(201);
    await request(app)
      .post("/api/waitlist")
      .send({ email: "SAMI@exemple.tn", tag: "waitlist", monthlyOrders: "over-100" })
      .expect(201);

    expect(await rows()).toEqual([
      { email: "sami@exemple.tn", tag: "waitlist", first_name: null, monthly_orders: "over-100" },
    ]);
  });

  it("keeps separate rows for the same email under different tags", async () => {
    await request(app).post("/api/waitlist").send({ email: "lina@exemple.tn", tag: "waitlist" }).expect(201);
    await request(app)
      .post("/api/waitlist")
      .send({ email: "lina@exemple.tn", tag: "seller-guide", firstName: "Lina" })
      .expect(201);

    expect((await rows()).map((r) => r.tag)).toEqual(["waitlist", "seller-guide"]);
  });
});
