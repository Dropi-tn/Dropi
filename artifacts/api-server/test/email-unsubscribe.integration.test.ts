import { Writable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { MailDocument, MailQueue } from "../src/lib/email";

// Unsubscribe links of optional emails (#229) against the throwaway Postgres: one hashed
// token per email, the public endpoints, and the relay dropping mail to someone who
// unsubscribed. Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);

// Every log line, to check the token never appears in one.
const lines = vi.hoisted(() => [] as string[]);
vi.mock("../src/lib/logger", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/lib/logger")>();
  const { default: pino } = await import("pino");
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  const logger = pino({ serializers: { err: original.serializeError }, redact: original.redactPaths }, stream);
  return { ...original, logger };
});

function memoryQueue() {
  const docs = new Map<string, MailDocument>();
  const queue: MailQueue = {
    async create(id, doc) {
      if (docs.has(id)) return "exists";
      docs.set(id, structuredClone(doc));
      return "created";
    },
  };
  return { queue, docs };
}

describe.skipIf(!hasDb)("optional-email unsubscribe (#229)", () => {
  let dbModule: typeof import("@workspace/db");
  let email: typeof import("../src/lib/email");
  let app: typeof import("../src/app").default;
  const run = `t${Date.now()}`;
  const on = { email: true };
  const address = (name: string) => `${run}-${name}@example.test`;

  const signup = async (to: string, tag = "landing") =>
    (
      await dbModule.pool.query<{ id: number }>("insert into waitlist_signups (email, tag) values ($1, $2) returning id", [
        to,
        tag,
      ])
    ).rows[0]!.id;
  const enqueueOptional = (key: string, to: string, waitlistSignupId: number) =>
    email.enqueueEmail(dbModule.db, {
      to,
      template: "launch_news",
      data: { firstName: "Amel" },
      locale: "fr",
      dedupeKey: key,
      category: "optional",
      recipient: { waitlistSignupId },
    });
  const payload = async (key: string) =>
    (await dbModule.pool.query("select payload from outbox where dedupe_key = $1", [key])).rows[0]?.payload as {
      data: { unsubscribeUrl?: string };
      headers?: Record<string, string>;
      recipient?: { waitlistSignupId: number };
    };
  /** The token, as the recipient reads it in the email (the server keeps only its hash). */
  const tokenOf = async (key: string) => (await payload(key)).data.unsubscribeUrl!.split("/u/")[1]!;
  const signupsOf = async (to: string) =>
    Number(
      (await dbModule.pool.query("select count(*) from waitlist_signups where lower(email) = lower($1)", [to])).rows[0].count,
    );

  beforeAll(async () => {
    process.env.PUBLIC_ORIGIN = "https://dropi.test";
    dbModule = await import("@workspace/db");
    email = await import("../src/lib/email");
    app = (await import("../src/app")).default;
  });

  afterAll(async () => {
    delete process.env.PUBLIC_ORIGIN;
    await dbModule?.pool.query(
      "delete from email_unsubscribe_tokens where outbox_id in (select id from outbox where dedupe_key like $1)",
      [`${run}%`],
    );
    await dbModule?.pool.query("delete from outbox where dedupe_key like $1", [`${run}%`]);
    await dbModule?.pool.query("delete from waitlist_signups where email like $1", [`${run}%`]);
    await dbModule?.pool.end();
  });

  it("gives each optional email its own link and List-Unsubscribe headers, stored only as a hash", async () => {
    const to = address("links");
    const id = await signup(to);
    await enqueueOptional(`${run}:links:1`, to, id);
    await enqueueOptional(`${run}:links:2`, to, id);
    const [first, second] = [await payload(`${run}:links:1`), await payload(`${run}:links:2`)];
    const token = await tokenOf(`${run}:links:1`);

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.data.unsubscribeUrl).toBe(`https://dropi.test/u/${token}`);
    expect(first.headers).toEqual({
      "List-Unsubscribe": `<https://dropi.test/api/email/unsubscribe?t=${token}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(first.recipient).toEqual({ waitlistSignupId: id });
    expect(second.data.unsubscribeUrl).not.toBe(first.data.unsubscribeUrl);

    // Postgres holds the hash, never the token.
    const { rows } = await dbModule.pool.query(
      "select token_sha256 from email_unsubscribe_tokens where waitlist_signup_id = $1",
      [id],
    );
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain(token);
    const { createHash } = await import("node:crypto");
    expect(rows.map((r) => r.token_sha256)).toContain(createHash("sha256").update(token).digest("hex"));

    // A duplicate dedupe key keeps the first link and stores no second token.
    await enqueueOptional(`${run}:links:1`, to, id);
    expect(
      (await dbModule.pool.query("select count(*) from email_unsubscribe_tokens where waitlist_signup_id = $1", [id])).rows[0]
        .count,
    ).toBe("2");
  });

  it("refuses an optional email without a recipient, and leaves transactional emails alone", async () => {
    await expect(
      email.enqueueEmail(dbModule.db, {
        to: address("none"),
        template: "launch_news",
        data: {},
        locale: "fr",
        dedupeKey: `${run}:none`,
        category: "optional",
      }),
    ).rejects.toThrow(/recipient/);
    await email.enqueueEmail(dbModule.db, {
      to: address("receipt"),
      template: "receipt",
      data: {},
      locale: "fr",
      dedupeKey: `${run}:receipt`,
      category: "transactional",
    });
    const p = await payload(`${run}:receipt`);
    expect(p.data.unsubscribeUrl).toBeUndefined();
    expect(p.headers).toBeUndefined();
  });

  it("unsubscribes without signing in, from the page, every waitlist row of the address", async () => {
    const to = address("page");
    const id = await signup(to);
    // Same address from another form (main stores emails trimmed and lower-cased since #528).
    await signup(to, "calculator");
    await enqueueOptional(`${run}:page:1`, to, id);
    await enqueueOptional(`${run}:page:2`, to, id);
    const token = await tokenOf(`${run}:page:1`);
    const other = await tokenOf(`${run}:page:2`);

    const status = await request(app).post("/api/email/unsubscribe/status").send({ token });
    expect(status.status).toBe(200);
    expect(status.body).toEqual({ status: "active" });
    expect(status.headers["cache-control"]).toBe("no-store");
    // Reading the status changes nothing (a link scanner opening the page).
    expect(await signupsOf(to)).toBe(2);

    const done = await request(app).post("/api/email/unsubscribe").send({ token });
    expect(done.status).toBe(200);
    expect(done.body).toEqual({ status: "unsubscribed" });
    expect(await signupsOf(to)).toBe(0);

    // Idempotent, and the other email's link reports it too.
    expect((await request(app).post("/api/email/unsubscribe").send({ token })).body).toEqual({ status: "unsubscribed" });
    expect((await request(app).post("/api/email/unsubscribe/status").send({ token: other })).body).toEqual({
      status: "unsubscribed",
    });
    // The tokens stay, without the signup.
    const { rows } = await dbModule.pool.query(
      "select waitlist_signup_id, used_at is not null as used from email_unsubscribe_tokens t join outbox o on o.id = t.outbox_id where o.dedupe_key like $1 order by o.dedupe_key",
      [`${run}:page:%`],
    );
    expect(rows).toEqual([
      { waitlist_signup_id: null, used: true },
      { waitlist_signup_id: null, used: false },
    ]);
  });

  it("accepts the mail client's one-click POST (RFC 8058), and never logs the token", async () => {
    const to = address("oneclick");
    const id = await signup(to);
    await enqueueOptional(`${run}:oneclick`, to, id);
    const token = await tokenOf(`${run}:oneclick`);
    lines.length = 0;

    const res = await request(app).post(`/api/email/unsubscribe?t=${token}`).type("form").send("List-Unsubscribe=One-Click");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "unsubscribed" });
    expect(await signupsOf(to)).toBe(0);
    expect(lines.join("\n")).not.toContain(token);
  });

  it("can't be forged: an unknown or malformed token changes nothing", async () => {
    const to = address("forged");
    await signup(to);
    const { randomBytes } = await import("node:crypto");
    const guess = randomBytes(32).toString("base64url");

    expect((await request(app).post("/api/email/unsubscribe").send({ token: guess })).status).toBe(404);
    expect(
      (await request(app).post(`/api/email/unsubscribe?t=${guess}`).type("form").send("List-Unsubscribe=One-Click")).status,
    ).toBe(404);
    expect((await request(app).post("/api/email/unsubscribe/status").send({ token: guess })).status).toBe(404);
    expect((await request(app).post("/api/email/unsubscribe").send({ token: "short" })).status).toBe(404);
    // No token at all, or one in both places.
    expect((await request(app).post("/api/email/unsubscribe").type("form").send("List-Unsubscribe=One-Click")).status).toBe(400);
    expect((await request(app).post(`/api/email/unsubscribe?t=${guess}`).send({ token: guess })).status).toBe(400);
    expect((await request(app).post("/api/email/unsubscribe/status").send({})).status).toBe(400);
    expect(await signupsOf(to)).toBe(1);
  });

  it("sends no optional email to an address that unsubscribed, but still sends its transactional ones", async () => {
    const to = address("relay");
    const id = await signup(to);
    await enqueueOptional(`${run}:relay:a`, to, id);
    await enqueueOptional(`${run}:relay:b`, to, id);
    await email.enqueueEmail(dbModule.db, {
      to,
      template: "receipt",
      data: {},
      locale: "fr",
      dedupeKey: `${run}:relay:c`,
      category: "transactional",
    });
    // Unsubscribed from the first email's link before the others went out.
    expect(
      (
        await request(app)
          .post("/api/email/unsubscribe")
          .send({ token: await tokenOf(`${run}:relay:a`) })
      ).status,
    ).toBe(200);

    const mem = memoryQueue();
    expect(await email.runEmailRelay({ queue: mem.queue, flags: on, dedupeKeyPrefix: `${run}:relay:` })).toMatchObject({
      relayed: 1,
      unsubscribed: 2,
    });
    expect([...mem.docs.values()].map((d) => d.template.name)).toEqual(["receipt_fr"]);
    const { rows } = await dbModule.pool.query(
      "select dedupe_key, status, last_error from outbox where dedupe_key like $1 order by dedupe_key",
      [`${run}:relay:%`],
    );
    expect(rows).toEqual([
      { dedupe_key: `${run}:relay:a`, status: "failed", last_error: "unsubscribed" },
      { dedupe_key: `${run}:relay:b`, status: "failed", last_error: "unsubscribed" },
      { dedupe_key: `${run}:relay:c`, status: "sent", last_error: null },
    ]);
    // Never handed over: the token leaves the payload all the same, with the final state.
    for (const key of [`${run}:relay:a`, `${run}:relay:b`]) {
      const stored = await payload(key);
      expect(stored.data.unsubscribeUrl).toBeUndefined();
      expect(stored.headers).toBeUndefined();
    }
  });

  it("removes the token from an optional email that fails before handover (suppressed, out of attempts)", async () => {
    const suppressedTo = address("strip-suppressed");
    const exhaustedTo = address("strip-exhausted");
    await enqueueOptional(`${run}:strip:suppressed`, suppressedTo, await signup(suppressedTo));
    await enqueueOptional(`${run}:strip:exhausted`, exhaustedTo, await signup(exhaustedTo));
    const tokens = [await tokenOf(`${run}:strip:suppressed`), await tokenOf(`${run}:strip:exhausted`)];
    const hash = email.addressSha256(suppressedTo);
    await dbModule.pool.query("insert into email_suppressions (address_sha256, reason) values ($1, 'bounce')", [hash]);
    await dbModule.pool.query("update outbox set attempts = $1 where dedupe_key = $2", [
      email.MAX_EMAIL_ATTEMPTS - 1,
      `${run}:strip:exhausted`,
    ]);
    const failing: MailQueue = {
      async create() {
        throw Object.assign(new Error("unavailable"), { code: 14 });
      },
    };
    try {
      expect(await email.runEmailRelay({ queue: failing, flags: on, dedupeKeyPrefix: `${run}:strip:` })).toMatchObject({
        suppressed: 1,
        failed: 1,
      });
      const { rows } = await dbModule.pool.query(
        "select dedupe_key, status, last_error, payload::text as p from outbox where dedupe_key like $1 order by dedupe_key",
        [`${run}:strip:%`],
      );
      expect(rows.map((r) => [r.dedupe_key, r.status, r.last_error])).toEqual([
        [`${run}:strip:exhausted`, "failed", "firestore_14"],
        [`${run}:strip:suppressed`, "failed", "suppressed"],
      ]);
      for (const [i, row] of rows.entries()) {
        expect(row.p).not.toContain(tokens[1 - i]);
        expect(row.p).not.toContain("unsubscribeUrl");
        expect(row.p).not.toContain("List-Unsubscribe");
      }
    } finally {
      await dbModule.pool.query("delete from email_suppressions where address_sha256 = $1", [hash]);
    }
  });

  it("redirects a GET of the one-click URL to the page, which asks first", async () => {
    const to = address("get");
    const id = await signup(to);
    await enqueueOptional(`${run}:get`, to, id);
    const token = await tokenOf(`${run}:get`);
    const res = await request(app).get(`/api/email/unsubscribe?t=${token}`);
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe(`/u/${token}`);
    expect(await signupsOf(to)).toBe(1); // nothing changed
    for (const query of ["", "?t=short", "?t=%2F%2Fevil.test"]) {
      const bad = await request(app).get(`/api/email/unsubscribe${query}`);
      expect(bad.status).toBe(303);
      expect(bad.headers.location).toBe("/u/");
    }
  });

  it("hands an optional email over with its List-Unsubscribe headers", async () => {
    const to = address("headers");
    const id = await signup(to);
    await enqueueOptional(`${run}:headers`, to, id);
    const token = await tokenOf(`${run}:headers`);
    const mem = memoryQueue();
    expect((await email.runEmailRelay({ queue: mem.queue, flags: on, dedupeKeyPrefix: `${run}:headers` })).relayed).toBe(1);
    const [doc] = [...mem.docs.values()];
    // Handed over: the token leaves the outbox payload; Postgres keeps only its hash.
    const stored = await payload(`${run}:headers`);
    expect(stored.data).toEqual({ firstName: "Amel" });
    expect(stored.headers).toBeUndefined();
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(doc).toMatchObject({
      to,
      categories: ["optional"],
      template: { name: "launch_news_fr", data: { firstName: "Amel", unsubscribeUrl: `https://dropi.test/u/${token}` } },
      headers: {
        "List-Unsubscribe": `<https://dropi.test/api/email/unsubscribe?t=${token}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    });
  });

  describe("rate limits of the unsubscribe POST (#510 review)", () => {
    const routes = () => import("../src/routes/email");
    const guess = async () => (await import("node:crypto")).randomBytes(32).toString("base64url");
    // supertest connects from loopback, a trusted proxy, so X-Forwarded-For sets req.ip.
    const oneClick = (token: string, ip: string) =>
      request(app)
        .post(`/api/email/unsubscribe?t=${token}`)
        .set("X-Forwarded-For", ip)
        .type("form")
        .send("List-Unsubscribe=One-Click");

    it("accepts one-click POSTs for many recipients from one mail provider server", async () => {
      const { UNSUBSCRIBE_LIMIT } = await routes();
      const ip = `203.0.${Math.floor(Math.random() * 256)}.50`;
      // More than the per-IP limit of the page's status check: none is refused.
      for (let i = 0; i <= UNSUBSCRIBE_LIMIT.limit + 5; i++) expect((await oneClick(await guess(), ip)).status).toBe(404);
      const to = address("provider");
      const id = await signup(to);
      await enqueueOptional(`${run}:provider`, to, id);
      expect((await oneClick(await tokenOf(`${run}:provider`), ip)).status).toBe(200);
      expect(await signupsOf(to)).toBe(0);
    });

    it("limits repeated POSTs of one token, whatever the IP", async () => {
      const { UNSUBSCRIBE_TOKEN_LIMIT } = await routes();
      const token = await guess();
      for (let i = 0; i < UNSUBSCRIBE_TOKEN_LIMIT.limit; i++)
        expect((await oneClick(token, `203.0.113.${100 + i}`)).status).toBe(404);
      const limited = await oneClick(token, "203.0.113.200");
      expect(limited.status).toBe(429);
      expect(limited.body).toMatchObject({ code: "rate_limited" });
      expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
      // Another token from the same IP still goes through.
      expect((await oneClick(await guess(), "203.0.113.200")).status).toBe(404);
    });

    it("keeps a per-IP backstop against floods of guessed tokens", async () => {
      const { UNSUBSCRIBE_IP_BACKSTOP } = await routes();
      // A fresh IP each run: rate-limit windows outlive a run on a reused test database.
      const ip = `198.51.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}`;
      const tokens = await Promise.all(Array.from({ length: UNSUBSCRIBE_IP_BACKSTOP.limit }, guess));
      for (let i = 0; i < tokens.length; i += 50) {
        const answers = await Promise.all(tokens.slice(i, i + 50).map((t) => oneClick(t, ip)));
        expect(answers.map((r) => r.status)).toEqual(answers.map(() => 404));
      }
      expect((await oneClick(await guess(), ip)).status).toBe(429);
      // The page's status check has its own per-IP limit, untouched by the POSTs.
      expect(
        (
          await request(app)
            .post("/api/email/unsubscribe/status")
            .set("X-Forwarded-For", ip)
            .send({ token: await guess() })
        ).status,
      ).toBe(404);
    }, 60_000); // 600 requests: slow under the full suite's parallel load.
  });
});
