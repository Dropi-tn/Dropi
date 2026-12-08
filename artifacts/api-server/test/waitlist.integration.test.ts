import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";

// Runs only when DATABASE_URL points at a migrated test database (CI does this).
// Never point it at production: every test empties waitlist_signups.
const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("waitlist against PostgreSQL", () => {
  let app: typeof import("../src/app").default;
  let dbModule: typeof import("@workspace/db");

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    app = (await import("../src/app")).default;
  });

  beforeEach(async () => {
    await dbModule.pool.query("TRUNCATE waitlist_signups RESTART IDENTITY");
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

  // #121 (expand-only): the time-calculator columns are nullable, so the current
  // API (which does not know them yet) keeps working and leaves them NULL.
  it("leaves the time-calculator columns NULL for existing payloads", async () => {
    await request(app).post("/api/waitlist").send({ email: "nour@exemple.tn", tag: "waitlist" }).expect(201);

    const { rows: stored } = await dbModule.pool.query(
      "SELECT lang, send_report, report, report_sent_at FROM waitlist_signups",
    );
    expect(stored).toEqual([{ lang: null, send_report: null, report: null, report_sent_at: null }]);
  });

  it("stores a time-calculator report as jsonb", async () => {
    const report = { parcelsPerMonth: 40, minutesPerParcel: 12, hoursSaved: 8 };
    await dbModule.db.insert(dbModule.waitlistSignupsTable).values({
      email: "yassine@exemple.tn",
      tag: "time-calculator",
      lang: "ar",
      sendReport: true,
      report,
    });

    const { rows: stored } = await dbModule.pool.query(
      "SELECT lang, send_report, report, report_sent_at FROM waitlist_signups",
    );
    expect(stored).toEqual([{ lang: "ar", send_report: true, report, report_sent_at: null }]);
  });
});
