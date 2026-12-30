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
    // Requests without X-Forwarded-For come from loopback: reset its counters and the
    // fixture emails' (#120), so repeated runs on one database stay under the limits.
    const { hashKey } = await import("../src/lib/rate-limit");
    const keys = [
      ...["127.0.0.1", "::ffff:127.0.0.1", "::1"].map((ip) => `waitlist-ip:${ip}`),
      ...["sami@exemple.tn", "lina@exemple.tn"].map((email) => `waitlist-email:${email}`),
    ].map(hashKey);
    await dbModule.pool.query("DELETE FROM rate_limits WHERE key = ANY($1)", [keys]);
  });

  afterAll(async () => {
    await dbModule?.pool.end();
  });

  const rows = async () =>
    (await dbModule.pool.query("SELECT email, tag, first_name, monthly_orders FROM waitlist_signups ORDER BY id")).rows;

  it("stores one row per email and tag, updating it on repeat", async () => {
    await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist" }).expect(201);
    await request(app)
      .post("/api/waitlist")
      .send({ email: "SAMI@exemple.tn", tag: "waitlist", monthlyOrders: "over-100" })
      .expect(201);

    expect(await rows()).toEqual([{ email: "sami@exemple.tn", tag: "waitlist", first_name: null, monthly_orders: "over-100" }]);
  });

  it("never replaces a first name already given, but fills an empty one (#118)", async () => {
    await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist" }).expect(201);
    await request(app).post("/api/waitlist").send({ email: "sami@exemple.tn", tag: "waitlist", firstName: "Sami" }).expect(201);
    // Anyone can submit any address: a later request with another name answers the same, changes nothing.
    await request(app)
      .post("/api/waitlist")
      .send({ email: "sami@exemple.tn", tag: "waitlist", firstName: "Mallory" })
      .expect(201);
    expect((await rows()).map((r) => r.first_name)).toEqual(["Sami"]);
  });

  it("refuses an email that isn't trimmed and lower-cased at the database too (#59)", async () => {
    for (const email of ["Sami@exemple.tn", " sami@exemple.tn"]) {
      await expect(
        dbModule.pool.query("INSERT INTO waitlist_signups (email, tag) VALUES ($1, 'waitlist')", [email]),
      ).rejects.toMatchObject({ code: "23514", constraint: "waitlist_signups_email_normalized" });
    }
    expect(await rows()).toEqual([]);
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

    const { rows: stored } = await dbModule.pool.query("SELECT lang, send_report, report, report_sent_at FROM waitlist_signups");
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

    const { rows: stored } = await dbModule.pool.query("SELECT lang, send_report, report, report_sent_at FROM waitlist_signups");
    expect(stored).toEqual([{ lang: "ar", send_report: true, report, report_sent_at: null }]);
  });

  it("stores a time-calculator signup from the API with the computed hours (#122)", async () => {
    await request(app)
      .post("/api/waitlist")
      .send({
        email: "amel@exemple.tn",
        firstName: "Amel",
        tag: "time-calculator",
        lang: "fr",
        sendReport: true,
        report: {
          method: "louage",
          parcelsPerYear: 12,
          senderTripMinutes: 30,
          waitingMinutes: 15,
          recipientMoves: false,
          city: "Sfax",
        },
      })
      .expect(201);
    const { rows: stored } = await dbModule.pool.query("SELECT tag, lang, send_report, report FROM waitlist_signups");
    expect(stored).toEqual([
      {
        tag: "time-calculator",
        lang: "fr",
        send_report: true,
        report: {
          method: "louage",
          parcelsPerYear: 12,
          senderTripMinutes: 30,
          waitingMinutes: 15,
          recipientMoves: false,
          city: "Sfax",
          hoursPerYear: 9,
        },
      },
    ]);
  });

  describe("abuse protection (#120)", () => {
    // A fresh client address per test (loopback is a trusted proxy, so X-Forwarded-For is used).
    // Documentation ranges (RFC 5737); a counter from a random start keeps them distinct within a run.
    const nets = ["192.0.2", "198.51.100", "203.0.113"];
    let next = Math.floor(Math.random() * 700);
    // CI runs this suite twice on one database within the hour: clear every address of
    // the pool first, so a reused address never starts with last run's count.
    beforeAll(async () => {
      const { hashKey } = await import("../src/lib/rate-limit");
      const all = Array.from({ length: 762 }, (_, n) => `waitlist-ip:${nets[Math.floor(n / 254)]}.${(n % 254) + 1}`);
      await dbModule.pool.query("DELETE FROM rate_limits WHERE key = ANY($1)", [all.map(hashKey)]);
    });
    const ip = () => {
      const n = next++ % 762;
      return `${nets[Math.floor(n / 254)]}.${(n % 254) + 1}`;
    };
    const signup = (from: string, email: string, extra: object = {}) =>
      request(app)
        .post("/api/waitlist")
        .set("X-Forwarded-For", from)
        .send({ email, tag: "waitlist", ...extra });

    it("the 11th request from one IP within an hour -> 429", async () => {
      const from = ip();
      const run = Date.now();
      for (let i = 1; i <= 10; i++) expect((await signup(from, `ip${i}-${run}@exemple.tn`)).status).toBe(201);
      const res = await signup(from, `ip11-${run}@exemple.tn`);
      expect(res.status).toBe(429);
      expect(res.body.code).toBe("rate_limited");
      expect((await signup(ip(), `other-${run}@exemple.tn`)).status).toBe(201); // other addresses unaffected
    });

    it("the 6th request for one email within a day -> 429", async () => {
      const email = `repeat-${Date.now()}@exemple.tn`;
      for (let i = 1; i <= 5; i++) expect((await signup(ip(), email.toUpperCase())).status).toBe(201);
      expect((await signup(ip(), email)).status).toBe(429);
    });

    it("honeypot submissions get the normal 201 but are not stored", async () => {
      const res = await signup(ip(), "bot@exemple.tn", { website: "spam" });
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ success: true, message: "Signup saved." });
      expect(await rows()).toEqual([]);
    });
  });
});
