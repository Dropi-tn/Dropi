import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Runs only against a migrated throwaway database (CI). Never point at production.
const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)("outbox (generic, transactional)", () => {
  let dbModule: typeof import("@workspace/db");
  let outbox: typeof import("../src/lib/outbox");
  const run = `t${Date.now()}`;

  const count = async (dedupeKey: string) => {
    const { rows } = await dbModule.pool.query("select count(*)::int n from outbox where dedupe_key = $1", [dedupeKey]);
    return rows[0].n as number;
  };

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    outbox = await import("../src/lib/outbox");
  });

  afterAll(async () => {
    await dbModule?.pool.query("delete from outbox where dedupe_key like $1", [`${run}%`]);
    await dbModule?.pool.query("delete from waitlist_signups where email like $1", [`${run}%`]);
    await dbModule?.pool.end();
  });

  it("enqueues a pending row with sane defaults", async () => {
    const key = `${run}:defaults`;
    const result = await outbox.enqueueOutbox(dbModule.db, {
      kind: "email",
      dedupeKey: key,
      payload: { template: "welcome", to: "x@example.test" },
    });
    expect(result.enqueued).toBe(true);
    const { rows } = await dbModule.pool.query(
      "select kind, status, attempts, sent_at, last_error, payload, (next_attempt_at <= now()) due from outbox where dedupe_key = $1",
      [key],
    );
    expect(rows[0]).toEqual({
      kind: "email",
      status: "pending",
      attempts: 0,
      sent_at: null,
      last_error: null,
      payload: { template: "welcome", to: "x@example.test" },
      due: true,
    });
  });

  it("supports every kind and a delayed first attempt", async () => {
    for (const kind of ["email", "sms", "webhook"] as const) {
      const r = await outbox.enqueueOutbox(dbModule.db, { kind, dedupeKey: `${run}:kind:${kind}`, payload: {} });
      expect(r.enqueued).toBe(true);
    }
    const key = `${run}:later`;
    await outbox.enqueueOutbox(dbModule.db, {
      kind: "sms",
      dedupeKey: key,
      payload: {},
      nextAttemptAt: new Date(Date.now() + 3_600_000),
    });
    const { rows } = await dbModule.pool.query(
      "select (next_attempt_at > now() + interval '30 minutes') later from outbox where dedupe_key = $1",
      [key],
    );
    expect(rows[0].later).toBe(true);
  });

  it("is atomic with the business write: committed together", async () => {
    const email = `${run}-commit@example.test`;
    const key = `${run}:commit`;
    await dbModule.db.transaction(async (tx) => {
      await tx.insert(dbModule.waitlistSignupsTable).values({ email, tag: "waitlist" });
      await outbox.enqueueOutbox(tx, { kind: "email", dedupeKey: key, payload: { email } });
    });
    const { rows } = await dbModule.pool.query("select count(*)::int n from waitlist_signups where email = $1", [email]);
    expect(rows[0].n).toBe(1);
    expect(await count(key)).toBe(1);
  });

  it("is atomic with the business write: rolled back together", async () => {
    const email = `${run}-rollback@example.test`;
    const key = `${run}:rollback`;
    await expect(
      dbModule.db.transaction(async (tx) => {
        await tx.insert(dbModule.waitlistSignupsTable).values({ email, tag: "waitlist" });
        await outbox.enqueueOutbox(tx, { kind: "email", dedupeKey: key, payload: { email } });
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    const { rows } = await dbModule.pool.query("select count(*)::int n from waitlist_signups where email = $1", [email]);
    expect(rows[0].n).toBe(0);
    expect(await count(key)).toBe(0);
  });

  it("ignores a duplicate dedupe_key and keeps the first payload", async () => {
    const key = `${run}:dup`;
    const first = await outbox.enqueueOutbox(dbModule.db, { kind: "sms", dedupeKey: key, payload: { n: 1 } });
    const second = await outbox.enqueueOutbox(dbModule.db, { kind: "sms", dedupeKey: key, payload: { n: 2 } });
    expect(first.enqueued).toBe(true);
    expect(second).toEqual({ enqueued: false });
    expect(await count(key)).toBe(1);
    const { rows } = await dbModule.pool.query("select payload from outbox where dedupe_key = $1", [key]);
    expect(rows[0].payload).toEqual({ n: 1 });
  });

  it("does not abort the surrounding transaction on a duplicate", async () => {
    const key = `${run}:dup-tx`;
    await outbox.enqueueOutbox(dbModule.db, { kind: "email", dedupeKey: key, payload: {} });
    await dbModule.db.transaction(async (tx) => {
      const r = await outbox.enqueueOutbox(tx, { kind: "email", dedupeKey: key, payload: {} });
      expect(r.enqueued).toBe(false);
      await outbox.enqueueOutbox(tx, { kind: "email", dedupeKey: `${key}:other`, payload: {} });
    });
    expect(await count(`${key}:other`)).toBe(1);
  });

  it("lets the app role insert, read, update and delete rows", async () => {
    const { rows } = await dbModule.pool.query(
      `select has_table_privilege('dropi_app','outbox','INSERT') ins,
              has_table_privilege('dropi_app','outbox','SELECT') sel,
              has_table_privilege('dropi_app','outbox','UPDATE') upd,
              has_table_privilege('dropi_app','outbox','DELETE') del,
              has_table_privilege('dropi_app','outbox','TRUNCATE') trn`,
    );
    expect(rows[0]).toEqual({ ins: true, sel: true, upd: true, del: true, trn: false });
  });
});
