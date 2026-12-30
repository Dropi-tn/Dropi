import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MailDelivery, MailDeliveryReader, MailDocument, MailQueue } from "../src/lib/email";

// Email delivery status (#228) against the throwaway Postgres. Firestore and Trigger Email
// are replaced by an in-memory `mail` collection whose documents the test moves through the
// extension's states (ADR 0011). Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);

type Doc = { doc: MailDocument; state: string | null; attempts: number; error: string | null; version: number };

/** An in-memory `mail` collection, plus what Trigger Email would do to its documents. */
function memoryMail() {
  const docs = new Map<string, Doc>();
  let creates = 0;
  let retries = 0;
  const queue: MailQueue & MailDeliveryReader = {
    async create(id, doc) {
      creates++;
      if (docs.has(id)) return "exists";
      docs.set(id, { doc: structuredClone(doc), state: null, attempts: 0, error: null, version: 1 });
      return "created";
    },
    async read(ids) {
      const out = new Map<string, MailDelivery | null>();
      for (const id of ids) {
        const d = docs.get(id);
        out.set(
          id,
          d
            ? {
                state: d.state,
                attempts: d.attempts,
                error: d.error,
                messageId: d.state === "SUCCESS" ? `<${id}@provider.test>` : null,
                acceptedCount: d.state === "SUCCESS" ? 1 : 0,
                rejectedCount: 0,
                version: d.version,
              }
            : null,
        );
      }
      return out;
    },
    async requestRetry(id, version) {
      const d = docs.get(id);
      if (!d || d.version !== version) return false;
      retries++;
      d.state = "RETRY";
      d.version++;
      return true;
    },
  };
  /** One send attempt by the extension: SUCCESS, or ERROR with this error text. */
  const send = (id: string, error: string | null = null) => {
    const d = docs.get(id)!;
    d.attempts++;
    d.state = error ? "ERROR" : "SUCCESS";
    d.error = error;
    d.version++;
  };
  return { queue, docs, send, creates: () => creates, retries: () => retries };
}

describe.skipIf(!hasDb)("email delivery status, retries and suppression (#228)", () => {
  let dbModule: typeof import("@workspace/db");
  let email: typeof import("../src/lib/email");
  let logger: typeof import("../src/lib/logger").logger;
  const run = `t${Date.now()}`;
  const on = { email: true };
  const address = (name: string) => `${run}-${name}@example.test`;

  const enqueue = (key: string, to: string) =>
    email.enqueueEmail(dbModule.db, {
      to,
      template: "waitlist_confirm",
      data: { firstName: "Amel" },
      locale: "fr",
      dedupeKey: key,
      category: "transactional",
    });
  /** Enqueue and relay one email; returns its mail document id. */
  const handOver = async (mail: ReturnType<typeof memoryMail>, key: string, to: string) => {
    await enqueue(key, to);
    expect((await email.runEmailRelay({ queue: mail.queue, flags: on, dedupeKeyPrefix: key })).relayed).toBe(1);
    const { rows } = await dbModule.pool.query<{ doc: string }>(
      "select id || '-' || floor(extract(epoch from created_at) * 1000)::bigint as doc from outbox where dedupe_key = $1",
      [key],
    );
    return rows[0]!.doc;
  };
  const sync = (mail: ReturnType<typeof memoryMail>, key: string) =>
    email.runEmailDeliverySync({ reader: mail.queue, flags: on, dedupeKeyPrefix: key });
  const delivery = async (key: string) => {
    const { rows } = await dbModule.pool.query(
      `select d.state, d.smtp_attempts, d.retries_requested, d.error_class, d.smtp_code, d.message_id,
              (d.final_at is not null) as final
       from email_deliveries d join outbox o on o.id = d.outbox_id where o.dedupe_key = $1`,
      [key],
    );
    return rows[0] as
      | {
          state: string;
          smtp_attempts: number;
          retries_requested: number;
          error_class: string | null;
          smtp_code: string | null;
          message_id: string | null;
          final: boolean;
        }
      | undefined;
  };
  const suppressed = async (to: string) =>
    (
      await dbModule.pool.query("select reason, smtp_code from email_suppressions where address_sha256 = $1", [
        email.addressSha256(to),
      ])
    ).rows[0] as { reason: string; smtp_code: string | null } | undefined;

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    email = await import("../src/lib/email");
    logger = (await import("../src/lib/logger")).logger;
  });

  afterAll(async () => {
    const hashes = ["bounce", "bounce-case"].map((n) => email?.addressSha256(address(n)));
    await dbModule?.pool.query("delete from email_suppressions where address_sha256 = any($1)", [hashes]);
    await dbModule?.pool.query("delete from outbox where dedupe_key like $1", [`${run}%`]);
    await dbModule?.pool.end();
  });

  it("records a delivered email once, with the provider's message id", async () => {
    const mail = memoryMail();
    const key = `${run}:delivered`;
    const doc = await handOver(mail, key, address("delivered"));

    // Not sent yet: recorded as pending, read again next time.
    expect(await sync(mail, key)).toMatchObject({ checked: 1, pending: 1 });
    expect(await delivery(key)).toMatchObject({ state: "pending", final: false });

    mail.send(doc);
    expect(await sync(mail, key)).toMatchObject({ checked: 1, delivered: 1 });
    expect(await delivery(key)).toMatchObject({
      state: "delivered",
      final: true,
      smtp_attempts: 1,
      message_id: `<${doc}@provider.test>`,
    });
    // Final: not read again.
    expect((await sync(mail, key)).checked).toBe(0);
  });

  it("retries a transient SMTP failure, at most MAX_SMTP_ATTEMPTS sends in all, then records it failed", async () => {
    const mail = memoryMail();
    const key = `${run}:transient`;
    const doc = await handOver(mail, key, address("transient"));
    const error = vi.spyOn(logger, "error");

    for (let attempt = 1; attempt < email.MAX_SMTP_ATTEMPTS; attempt++) {
      mail.send(doc, "Error: Message failed: 451 4.7.1 Try again later");
      expect(await sync(mail, key)).toMatchObject({ retried: 1 });
      expect(mail.docs.get(doc)?.state).toBe("RETRY");
      expect(await delivery(key)).toMatchObject({ state: "retrying", retries_requested: attempt, final: false });
    }
    // The last send fails too: no more retries.
    mail.send(doc, "Error: Message failed: 451 4.7.1 Try again later");
    expect(await sync(mail, key)).toMatchObject({ retried: 0, failed: 1 });
    expect(mail.retries()).toBe(email.MAX_SMTP_ATTEMPTS - 1);
    expect(mail.docs.get(doc)?.attempts).toBe(email.MAX_SMTP_ATTEMPTS);
    expect(await delivery(key)).toMatchObject({
      state: "failed",
      final: true,
      error_class: "transient",
      smtp_code: "4.7.1",
      retries_requested: email.MAX_SMTP_ATTEMPTS - 1,
    });
    // Retries exhausted is an error, so the alert fires (ids only).
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ outboxIds: expect.any(Array) }),
      "email delivery: emails failed",
    );
    error.mockRestore();
  });

  it("suppresses a refused address, and never hands another email to it", async () => {
    const mail = memoryMail();
    const to = address("bounce");
    const key = `${run}:bounce`;
    const doc = await handOver(mail, key, to);
    const calls: unknown[] = [];
    const spies = (["info", "warn", "error"] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => calls.push(args)) as never),
    );

    // The extension's error text quotes the address.
    mail.send(doc, `Error: Can't send mail - all recipients were rejected: 550 5.1.1 <${to}>: Recipient address rejected`);
    expect(await sync(mail, key)).toMatchObject({ failed: 1, suppressed: 1, retried: 0 });
    expect(await delivery(key)).toMatchObject({ state: "failed", error_class: "recipient", smtp_code: "5.1.1", final: true });
    expect(await suppressed(to)).toEqual({ reason: "bounce", smtp_code: "5.1.1" });

    // The next email to the same address, written differently, is not handed over.
    const next = `${run}:bounce-next`;
    await enqueue(next, `  ${to.toUpperCase()} `);
    const creates = mail.creates();
    expect(await email.runEmailRelay({ queue: mail.queue, flags: on, dedupeKeyPrefix: next })).toMatchObject({
      relayed: 0,
      suppressed: 1,
    });
    expect(mail.creates()).toBe(creates);
    const { rows } = await dbModule.pool.query("select status, last_error from outbox where dedupe_key = $1", [next]);
    expect(rows[0]).toEqual({ status: "failed", last_error: "suppressed" });

    // Neither the logs nor the stored outcome hold the address or the error text.
    for (const spy of spies) spy.mockRestore();
    expect(JSON.stringify(calls).toLowerCase()).not.toContain(to.toLowerCase());
    const stored = await dbModule.pool.query(
      "select row_to_json(d)::text as j from email_deliveries d join outbox o on o.id = d.outbox_id where o.dedupe_key = $1",
      [key],
    );
    expect(stored.rows[0].j).not.toContain(to);
    expect(stored.rows[0].j).not.toContain("Recipient address rejected");
  });

  it("doesn't suppress for a failure that isn't the address's fault", async () => {
    const mail = memoryMail();
    const to = address("auth");
    const key = `${run}:auth`;
    const doc = await handOver(mail, key, to);
    mail.send(doc, "Error: Invalid login: 535-5.7.8 Username and Password not accepted");
    expect(await sync(mail, key)).toMatchObject({ failed: 1, suppressed: 0, retried: 0 });
    expect(await delivery(key)).toMatchObject({ state: "failed", error_class: "rejected", smtp_code: "5.7.8" });
    expect(await suppressed(to)).toBeUndefined();
  });

  it("never retries a lease expiry: the provider may have sent it", async () => {
    const mail = memoryMail();
    const key = `${run}:lease`;
    const doc = await handOver(mail, key, address("lease"));
    mail.send(doc, "Message processing lease expired.");
    expect(await sync(mail, key)).toMatchObject({ unknown: 1, retried: 0 });
    expect(mail.retries()).toBe(0);
    expect(await delivery(key)).toMatchObject({ state: "unknown", error_class: "lease_expired", final: true });
  });

  it("doesn't retry a document that changed since it was read", async () => {
    const mail = memoryMail();
    const key = `${run}:race`;
    const doc = await handOver(mail, key, address("race"));
    mail.send(doc, "Error: Connection timeout");
    // Someone (the extension, another run) updates the document between the read and the retry.
    const read = mail.queue.read.bind(mail.queue);
    mail.queue.read = async (ids) => {
      const out = await read(ids);
      mail.docs.get(doc)!.version++;
      return out;
    };
    expect(await sync(mail, key)).toMatchObject({ retried: 0, pending: 1 });
    expect(mail.docs.get(doc)?.state).toBe("ERROR");
    expect(await delivery(key)).toMatchObject({ state: "pending", retries_requested: 0, final: false });
  });

  it("records a vanished document as unknown", async () => {
    const mail = memoryMail();
    const key = `${run}:missing`;
    const doc = await handOver(mail, key, address("missing"));
    mail.docs.delete(doc);
    expect(await sync(mail, key)).toMatchObject({ unknown: 1 });
    expect(await delivery(key)).toMatchObject({ state: "unknown", error_class: "missing", final: true });
  });

  describe("time budget of the sweep (#509 review)", () => {
    const transient = "Error: Message failed: 451 4.7.1 Try again later";
    /** Hands over `n` emails under one prefix, each failed with a transient error. */
    const handOverFailed = async (mail: ReturnType<typeof memoryMail>, key: string, n: number) => {
      for (let i = 0; i < n; i++)
        mail.send(await handOver(mail, `${key}:${i}`, address(`${key.split(":").pop()}-${i}`)), transient);
    };
    const states = async (key: string) =>
      (
        await dbModule.pool.query<{ state: string }>(
          `select d.state from outbox o left join email_deliveries d on d.outbox_id = o.id
           where o.dedupe_key like $1 order by o.id`,
          [`${key}:%`],
        )
      ).rows.map((r) => r.state);

    it("stops before a row once the budget, counted from the start of the sweep, is spent", async () => {
      const mail = memoryMail();
      const key = `${run}:budget-rows`;
      await handOverFailed(mail, key, 3);
      // Each retry takes 30 s of a fake clock. Row 1 at 0 s, row 2 at 30 s (a whole 10 s call
      // still fits in 50 s), row 3 at 60 s: over budget, left for the next sweep.
      let t = 1_000_000;
      const requestRetry = mail.queue.requestRetry.bind(mail.queue);
      mail.queue.requestRetry = async (id, version) => {
        t += 30_000;
        return requestRetry(id, version);
      };
      const result = await email.runEmailDeliverySync({
        reader: mail.queue,
        flags: on,
        dedupeKeyPrefix: `${key}:`,
        clock: () => t,
        startedAt: t,
      });
      expect(result).toMatchObject({ checked: 2, retried: 2 });
      expect(await states(key)).toEqual(["retrying", "retrying", null]);
    });

    it("doesn't ask for a retry when a whole call no longer fits, and reads nothing once the relay used the budget", async () => {
      const mail = memoryMail();
      const key = `${run}:budget-late`;
      await handOverFailed(mail, key, 1);
      const t = 1_000_000;
      // The relay took the whole budget: nothing is read.
      expect(
        await email.runEmailDeliverySync({
          reader: mail.queue,
          flags: on,
          dedupeKeyPrefix: `${key}:`,
          clock: () => t,
          startedAt: t - 45_000,
        }),
      ).toMatchObject({ checked: 0 });
      expect(await states(key)).toEqual([null]);
      // A read fits (10 s left) but the read itself takes 5 s: the row is recorded, no retry asked.
      let now = t;
      const read = mail.queue.read.bind(mail.queue);
      mail.queue.read = async (ids) => {
        now += 5_000;
        return read(ids);
      };
      expect(
        await email.runEmailDeliverySync({
          reader: mail.queue,
          flags: on,
          dedupeKeyPrefix: `${key}:`,
          clock: () => now,
          startedAt: t - 40_000,
        }),
      ).toMatchObject({ checked: 1, retried: 0, pending: 1 });
      expect(mail.retries()).toBe(0);
      expect(await states(key)).toEqual(["pending"]);
    });

    it("asks for no more retries in the run after one retry request times out", async () => {
      const mail = memoryMail();
      const key = `${run}:budget-timeout`;
      await handOverFailed(mail, key, 3);
      let calls = 0;
      mail.queue.requestRetry = () => {
        calls++;
        return new Promise<boolean>(() => {}); // Firestore hangs.
      };
      const result = await email.runEmailDeliverySync({
        reader: mail.queue,
        flags: on,
        dedupeKeyPrefix: `${key}:`,
        callTimeoutMs: 20,
      });
      expect(calls).toBe(1);
      expect(result).toMatchObject({ checked: 3, retried: 0, pending: 3 });
      expect(await states(key)).toEqual(["pending", "pending", "pending"]);
    });

    it("reads never-checked rows first, then the least recently checked", async () => {
      const mail = memoryMail();
      const key = `${run}:order`;
      // Two old emails still pending (checked once), then a new one never checked.
      const old1 = await handOver(mail, `${key}:0`, address("order-0"));
      const old2 = await handOver(mail, `${key}:1`, address("order-1"));
      await email.runEmailDeliverySync({ reader: mail.queue, flags: on, dedupeKeyPrefix: `${key}:` });
      const fresh = await handOver(mail, `${key}:2`, address("order-2"));
      const seen: string[] = [];
      const read = mail.queue.read.bind(mail.queue);
      mail.queue.read = async (ids) => {
        seen.push(...ids);
        return read(ids);
      };
      await email.runEmailDeliverySync({ reader: mail.queue, flags: on, dedupeKeyPrefix: `${key}:`, limit: 2 });
      expect(seen).toEqual([fresh, old1]);
      expect(seen).not.toContain(old2);
    });
  });

  it("does nothing while the email flag is off", async () => {
    const mail = memoryMail();
    const key = `${run}:off`;
    await handOver(mail, key, address("off"));
    expect(await email.runEmailDeliverySync({ reader: mail.queue, flags: { email: false }, dedupeKeyPrefix: key })).toMatchObject(
      {
        disabled: true,
        checked: 0,
      },
    );
    expect(await delivery(key)).toBeUndefined();
  });
});
