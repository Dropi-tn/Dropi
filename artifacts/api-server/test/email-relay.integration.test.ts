import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MailDocument, MailQueue } from "../src/lib/email";

// Runs only against a migrated throwaway database (CI). Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);

/** An in-memory `mail` collection with Firestore's create-only semantics. */
function memoryQueue(failIds: Set<string> = new Set()) {
  const docs = new Map<string, MailDocument>();
  let creates = 0;
  const queue: MailQueue = {
    async create(id, doc) {
      creates++;
      if (failIds.has(id)) throw Object.assign(new Error("unavailable"), { code: 14 });
      if (docs.has(id)) return "exists";
      docs.set(id, structuredClone(doc));
      return "created";
    },
  };
  return { queue, docs, creates: () => creates };
}

describe.skipIf(!hasDb)("email enqueue and relay (#226)", () => {
  let dbModule: typeof import("@workspace/db");
  let email: typeof import("../src/lib/email");
  const run = `t${Date.now()}`;
  const on = { email: true };

  const row = async (dedupeKey: string) => {
    const { rows } = await dbModule.pool.query(
      `select id::int, status, attempts, last_error, (sent_at is not null) sent, payload,
              id || '-' || floor(extract(epoch from created_at) * 1000)::bigint as doc
       from outbox where dedupe_key = $1`,
      [dedupeKey],
    );
    return rows[0] as
      | { id: number; status: string; attempts: number; last_error: string | null; sent: boolean; payload: unknown; doc: string }
      | undefined;
  };
  const enqueue = (key: string, extra: Partial<Parameters<typeof email.enqueueEmail>[1]> = {}) =>
    email.enqueueEmail(dbModule.db, {
      to: "someone@example.test",
      template: "waitlist_confirm",
      data: { firstName: "Amel" },
      locale: "fr",
      dedupeKey: key,
      category: "transactional",
      ...extra,
    });

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    email = await import("../src/lib/email");
  });

  afterAll(async () => {
    await dbModule?.pool.query("delete from outbox where dedupe_key like $1", [`${run}%`]);
    await dbModule?.pool.end();
  });

  it("enqueues an email row with the localized template name", async () => {
    const key = `${run}:enqueue`;
    expect((await enqueue(key, { to: "  someone@example.test " })).enqueued).toBe(true);
    expect((await enqueue(key, { data: { firstName: "Other" } })).enqueued).toBe(false);
    const r = await row(key);
    expect(r?.status).toBe("pending");
    expect(r?.payload).toEqual({
      to: "someone@example.test",
      template: "waitlist_confirm_fr",
      data: { firstName: "Amel" },
      category: "transactional",
    });
  });

  it("leaves no outbox row when the business transaction rolls back", async () => {
    const key = `${run}:rollback`;
    await expect(
      dbModule.db.transaction(async (tx) => {
        await email.enqueueEmail(tx, {
          to: "someone@example.test",
          template: "waitlist_confirm",
          data: {},
          locale: "ar",
          dedupeKey: key,
          category: "transactional",
        });
        throw new Error("business change failed");
      }),
    ).rejects.toThrow("business change failed");
    expect(await row(key)).toBeUndefined();
  });

  it("rejects bad input before writing anything", async () => {
    await expect(enqueue(`${run}:bad1`, { to: "a@b.test, c@d.test" })).rejects.toThrow(/recipient/);
    await expect(enqueue(`${run}:bad2`, { template: "../x" })).rejects.toThrow(/template/);
    await expect(enqueue(`${run}:bad3`, { locale: "de" as never })).rejects.toThrow(/locale/);
    expect(await row(`${run}:bad1`)).toBeUndefined();
  });

  it("creates one mail document per row, even when run twice", async () => {
    const prefix = `${run}:twice:`;
    await enqueue(`${prefix}a`);
    await enqueue(`${prefix}b`, { locale: "en", data: { link: "https://x.test/u" } });
    const mem = memoryQueue();
    const first = await email.runEmailRelay({ queue: mem.queue, flags: on, dedupeKeyPrefix: prefix });
    const second = await email.runEmailRelay({ queue: mem.queue, flags: on, dedupeKeyPrefix: prefix });
    expect(first).toEqual({ disabled: false, relayed: 2, retried: 0, failed: 0, suppressed: 0, unsubscribed: 0 });
    expect(second).toEqual({ disabled: false, relayed: 0, retried: 0, failed: 0, suppressed: 0, unsubscribed: 0 });
    expect(mem.docs.size).toBe(2);
    expect(mem.creates()).toBe(2);
    const a = await row(`${prefix}a`);
    const b = await row(`${prefix}b`);
    expect(a).toMatchObject({ status: "sent", attempts: 1, sent: true, last_error: null });
    // The document id is `<outbox id>-<created_at ms>`: it can't repeat after a database restore.
    expect(a!.doc).toMatch(new RegExp(`^${a!.id}-\\d{13}$`));
    expect(mem.docs.get(a!.doc)).toEqual({
      to: "someone@example.test",
      template: { name: "waitlist_confirm_fr", data: { firstName: "Amel" } },
      categories: ["transactional"],
    });
    expect(mem.docs.get(b!.doc)?.template.name).toBe("waitlist_confirm_en");
  });

  it("treats an existing mail document as handed over (crash before the Postgres commit)", async () => {
    const key = `${run}:exists`;
    await enqueue(key);
    const mem = memoryQueue();
    const id = (await row(key))!.doc;
    await mem.queue.create(id, { to: "someone@example.test", template: { name: "waitlist_confirm_fr", data: {} } });
    const result = await email.runEmailRelay({ queue: mem.queue, flags: on, dedupeKeyPrefix: key });
    expect(result.relayed).toBe(1);
    expect(mem.docs.size).toBe(1);
    expect((await row(key))?.status).toBe("sent");
  });

  it("does nothing while the email flag is off", async () => {
    const key = `${run}:off`;
    await enqueue(key);
    const mem = memoryQueue();
    expect(await email.runEmailRelay({ queue: mem.queue, flags: { email: false }, dedupeKeyPrefix: key })).toEqual({
      disabled: true,
      relayed: 0,
      retried: 0,
      failed: 0,
      suppressed: 0,
      unsubscribed: 0,
    });
    expect(mem.creates()).toBe(0);
    expect((await row(key))?.status).toBe("pending");
  });

  it("backs off on Firestore errors, then fails after the last attempt", async () => {
    const key = `${run}:retry`;
    await enqueue(key);
    const id = (await row(key))!.doc;
    const mem = memoryQueue(new Set([id]));
    // A second ahead: next_attempt_at has microseconds, a JS Date only milliseconds.
    let now = new Date(Date.now() + 1000);
    const first = await email.runEmailRelay({ queue: mem.queue, flags: on, dedupeKeyPrefix: key, now });
    expect(first.retried).toBe(1);
    expect(await row(key)).toMatchObject({ status: "pending", attempts: 1, last_error: "firestore_14" });
    // Not due again before the backoff ends.
    expect((await email.runEmailRelay({ queue: mem.queue, flags: on, dedupeKeyPrefix: key, now })).retried).toBe(0);
    for (let i = 2; i <= email.MAX_EMAIL_ATTEMPTS; i++) {
      now = new Date(now.getTime() + 2 * 3_600_000);
      await email.runEmailRelay({ queue: mem.queue, flags: on, dedupeKeyPrefix: key, now });
    }
    expect(await row(key)).toMatchObject({ status: "failed", attempts: email.MAX_EMAIL_ATTEMPTS, last_error: "firestore_14" });
    expect(mem.docs.size).toBe(0);
  });

  it("fails a row whose payload cannot become a mail document", async () => {
    const outbox = await import("../src/lib/outbox");
    const key = `${run}:invalid`;
    await outbox.enqueueOutbox(dbModule.db, { kind: "email", dedupeKey: key, payload: { template: "x_fr" } });
    const mem = memoryQueue();
    expect((await email.runEmailRelay({ queue: mem.queue, flags: on, dedupeKeyPrefix: key })).failed).toBe(1);
    expect(await row(key)).toMatchObject({ status: "failed", last_error: "invalid_payload" });
    expect(mem.creates()).toBe(0);
  });

  it("relays only the given ids right after the producer's commit, and never throws", async () => {
    const prefix = `${run}:now:`;
    const mine = await enqueue(`${prefix}mine`);
    await enqueue(`${prefix}other`);
    const mem = memoryQueue();
    await email.relayEnqueuedEmails([mine, { enqueued: false }], { queue: mem.queue, flags: on });
    expect((await row(`${prefix}mine`))?.status).toBe("sent");
    expect((await row(`${prefix}other`))?.status).toBe("pending"); // left for the sweep
    // Off: nothing is relayed. A failing queue: no throw, the row stays pending.
    const off = await enqueue(`${prefix}off`);
    await email.relayEnqueuedEmails([off], { queue: mem.queue, flags: { email: false } });
    expect((await row(`${prefix}off`))?.status).toBe("pending");
    const broken: MailQueue = {
      create: () => Promise.reject(Object.assign(new Error("unavailable"), { code: 14 })),
    };
    await expect(email.relayEnqueuedEmails([off], { queue: broken, flags: on })).resolves.toBeUndefined();
    expect(await row(`${prefix}off`)).toMatchObject({ status: "pending", attempts: 1, last_error: "firestore_14" });
  });

  it("gives up on a hung Firestore call at its deadline and backs off", async () => {
    const key = `${run}:hung`;
    await enqueue(key);
    const hung: MailQueue = { create: () => new Promise(() => {}) };
    const result = await email.runEmailRelay({ queue: hung, flags: on, dedupeKeyPrefix: key, createTimeoutMs: 50 });
    expect(result.retried).toBe(1);
    expect(await row(key)).toMatchObject({ status: "pending", attempts: 1, last_error: "firestore_deadline_exceeded" });
  });

  it("from a request, stops at the first hung call and leaves the rest for the sweep", async () => {
    const prefix = `${run}:reqhang:`;
    const rows = [await enqueue(`${prefix}a`), await enqueue(`${prefix}b`), await enqueue(`${prefix}c`)];
    let calls = 0;
    const hung: MailQueue = {
      create: () => {
        calls++;
        return new Promise(() => {});
      },
    };
    const started = Date.now();
    await email.relayEnqueuedEmails(rows, { queue: hung, flags: on });
    // One call only, cut at the short request deadline (2.5 s), not 3 × 10 s.
    expect(calls).toBe(1);
    expect(Date.now() - started).toBeLessThan(email.REQUEST_CREATE_TIMEOUT_MS + 2_000);
    const states = await Promise.all(["a", "b", "c"].map((k) => row(`${prefix}${k}`)));
    expect(states.map((r) => r?.attempts)).toEqual([1, 0, 0]);
    expect(states.every((r) => r?.status === "pending")).toBe(true);
  }, 15_000);

  it("treats % and _ in the dedupe key prefix literally", async () => {
    const key = `${run}:like_x`;
    await enqueue(key);
    const mem = memoryQueue();
    // `_` would match any one character if it were not escaped.
    expect((await email.runEmailRelay({ queue: mem.queue, flags: on, dedupeKeyPrefix: `${run}:like%` })).relayed).toBe(0);
    expect((await email.runEmailRelay({ queue: mem.queue, flags: on, dedupeKeyPrefix: `${run}:lik__x` })).relayed).toBe(0);
    expect((await email.runEmailRelay({ queue: mem.queue, flags: on, dedupeKeyPrefix: `${run}:like_x` })).relayed).toBe(1);
  });

  it("never gives the same row to two concurrent runs", async () => {
    const prefix = `${run}:concurrent:`;
    for (let i = 0; i < 6; i++) await enqueue(`${prefix}${i}`);
    const mem = memoryQueue();
    const results = await Promise.all(
      [1, 2, 3].map(() => email.runEmailRelay({ queue: mem.queue, flags: on, dedupeKeyPrefix: prefix })),
    );
    expect(results.reduce((n, r) => n + r.relayed, 0)).toBe(6);
    expect(mem.creates()).toBe(6);
    expect(mem.docs.size).toBe(6);
  });
});
