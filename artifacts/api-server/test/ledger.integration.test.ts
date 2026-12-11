import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Cash ledger (#107, E2) on a migrated throwaway Postgres, connected as the app role
// (never production). The database itself must refuse unbalanced journals (at COMMIT),
// edits, late entries, closed days and inexact reversals; lib/ledger adds idempotency.
const hasDb = Boolean(process.env.DATABASE_URL);
const run = `L${Date.now().toString(36)}`;
// Closed days are permanent: use dates no other test (or later run) posts on.
const seed = Date.now() % 100_000;
const farDate = (i: number) => {
  const d = new Date(Date.UTC(2200, 0, 1) + (seed * 10 + i) * 86_400_000);
  return d.toISOString().slice(0, 10);
};

describe.skipIf(!hasDb)("cash ledger (#107)", () => {
  let dbModule: typeof import("@workspace/db");
  let ledger: typeof import("../src/lib/ledger");
  let n = 0;
  const today = "2026-12-11";
  const acct = (name: string) => `test:${run}:${name}`;
  const key = () => `${run}-${++n}`;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    dbModule.pool.query<T>(text, values);

  /** Runs raw SQL statements in one transaction; resolves to "ok" or the error code. */
  const rawTx = async (statements: Array<[string, unknown[]?]>) => {
    const client = await dbModule.pool.connect();
    try {
      await client.query("begin");
      for (const [text, values] of statements) await client.query(text, values ?? []);
      await client.query("commit");
      return "ok";
    } catch (err) {
      await client.query("rollback").catch(() => {});
      return (err as { code?: string }).code ?? "error";
    } finally {
      client.release();
    }
  };
  const accountId = async (code: string) => {
    await dbModule.db.transaction((tx) => ledger.ensureAccount(tx, code, "asset"));
    return (await q<{ id: string }>("select id from ledger_accounts where code = $1", [code])).rows[0].id;
  };
  const post = (entries: Array<[string, number]>, idemKey = key(), businessDate = today) =>
    dbModule.db.transaction((tx) =>
      ledger.postJournal(tx, {
        idemKey,
        businessDate,
        kind: "test",
        entries: entries.map(([account, amountMillimes]) => ({ account: acct(account), kind: "asset" as const, amountMillimes })),
      }),
    );
  const reasonOf = async (p: Promise<unknown>) => {
    try {
      await p;
      return "ok";
    } catch (err) {
      const e = err as { reason?: string; code?: string; cause?: { code?: string } };
      return e.reason ?? e.code ?? e.cause?.code ?? "error";
    }
  };

  beforeAll(async () => {
    dbModule = await import("@workspace/db");
    ledger = await import("../src/lib/ledger");
  });
  afterAll(async () => {
    await dbModule?.pool.end();
  });

  it("posts a balanced journal and keeps balances", async () => {
    const { journal, created } = await post([
      ["cash", 12_000],
      ["payable", -10_000],
      ["revenue", -2_000],
    ]);
    expect(created).toBe(true);
    expect(journal.kind).toBe("test");
    expect(await ledger.accountBalances(dbModule.db, [acct("cash"), acct("payable"), acct("revenue"), acct("none")])).toEqual({
      [acct("cash")]: 12_000,
      [acct("payable")]: -10_000,
      [acct("revenue")]: -2_000,
      [acct("none")]: 0,
    });
  });

  it("refuses an unbalanced or empty journal at COMMIT, even written with raw SQL", async () => {
    const a = await accountId(acct("raw-a"));
    const b = await accountId(acct("raw-b"));
    const journal = (k: string) =>
      ["insert into ledger_journals (idem_key, business_date, kind) values ($1, $2, 'raw')", [k, today]] as [string, unknown[]];
    const entry = (k: string, account: string, amount: number) =>
      [
        "insert into ledger_entries (journal_id, account_id, amount_millimes) select id, $2, $3 from ledger_journals where idem_key = $1",
        [k, account, amount],
      ] as [string, unknown[]];
    const k1 = key();
    expect(await rawTx([journal(k1), entry(k1, a, 500), entry(k1, b, -400)])).toBe("23514");
    const k2 = key();
    expect(await rawTx([journal(k2)])).toBe("23514");
    const k3 = key();
    expect(await rawTx([journal(k3), entry(k3, a, 500), entry(k3, b, -500)])).toBe("ok");
    // Nothing of the refused journals was kept.
    expect((await q("select 1 from ledger_journals where idem_key = any($1)", [[k1, k2]])).rowCount).toBe(0);
    // The module refuses before reaching the database.
    expect(
      await reasonOf(
        post([
          ["x", 1],
          ["y", -2],
        ]),
      ),
    ).toBe("unbalanced");
    expect(await reasonOf(post([]))).toBe("empty");
    expect(await reasonOf(post([["x", 0]]))).toBe("invalid_amount");
    expect(
      await reasonOf(
        post([
          ["x", 1.5],
          ["y", -1.5],
        ]),
      ),
    ).toBe("invalid_amount");
  });

  it("denies UPDATE, DELETE and TRUNCATE to the app role", async () => {
    const { journal } = await post([
      ["upd-a", 100],
      ["upd-b", -100],
    ]);
    const denied = "42501";
    expect(await rawTx([["update ledger_entries set amount_millimes = 1 where journal_id = $1", [journal.id]]])).toBe(denied);
    expect(await rawTx([["update ledger_journals set kind = 'x' where id = $1", [journal.id]]])).toBe(denied);
    expect(await rawTx([["delete from ledger_entries where journal_id = $1", [journal.id]]])).toBe(denied);
    expect(await rawTx([["delete from ledger_journals where id = $1", [journal.id]]])).toBe(denied);
    expect(await rawTx([["update ledger_accounts set kind = 'equity' where code = $1", [acct("upd-a")]]])).toBe(denied);
    expect(await rawTx([["truncate ledger_entries"]])).toBe(denied);
  });

  it("never adds entries to a journal after its transaction", async () => {
    const { journal } = await post([
      ["late-a", 100],
      ["late-b", -100],
    ]);
    const a = await accountId(acct("late-a"));
    const b = await accountId(acct("late-b"));
    const add = (amount: number, account: string) =>
      [
        "insert into ledger_entries (journal_id, account_id, amount_millimes) values ($1, $2, $3)",
        [journal.id, account, amount],
      ] as [string, unknown[]];
    // Even a balanced pair is refused: a committed journal never changes.
    expect(await rawTx([add(50, a), add(-50, b)])).toBe("42501");
  });

  it("is idempotent per key and refuses a different event under the same key", async () => {
    const k = key();
    const first = await post(
      [
        ["idem-a", 700],
        ["idem-b", -700],
      ],
      k,
    );
    const again = await post(
      [
        ["idem-b", -700],
        ["idem-a", 700],
      ],
      k,
    );
    expect(again).toEqual({ journal: first.journal, created: false });
    expect(await ledger.accountBalance(dbModule.db, acct("idem-a"))).toBe(700);
    expect(
      await reasonOf(
        post(
          [
            ["idem-a", 800],
            ["idem-b", -800],
          ],
          k,
        ),
      ),
    ).toBe("idempotency_mismatch");
  });

  it("refuses journals on a closed day, but a repeat of an earlier one still answers", async () => {
    const day = farDate(1);
    const k = key();
    await post(
      [
        ["closed-a", 300],
        ["closed-b", -300],
      ],
      k,
      day,
    );
    await dbModule.db.transaction((tx) => ledger.closeDay(tx, day, null));
    await dbModule.db.transaction((tx) => ledger.closeDay(tx, day, null)); // twice: no-op
    expect(
      await reasonOf(
        post(
          [
            ["closed-a", 1],
            ["closed-b", -1],
          ],
          key(),
          day,
        ),
      ),
    ).toBe("day_closed");
    expect(
      (
        await post(
          [
            ["closed-a", 300],
            ["closed-b", -300],
          ],
          k,
          day,
        )
      ).created,
    ).toBe(false);
    const a = await accountId(acct("closed-a"));
    const raw = key();
    expect(
      await rawTx([
        ["insert into ledger_journals (idem_key, business_date, kind) values ($1, $2, 'raw')", [raw, day]],
        [
          "insert into ledger_entries (journal_id, account_id, amount_millimes) select id, $2, 1 from ledger_journals where idem_key = $1",
          [raw, a],
        ],
      ]),
    ).toBe("23514");
    expect(await ledger.accountBalance(dbModule.db, acct("closed-a"), farDate(0))).toBe(0);
    expect(await ledger.accountBalance(dbModule.db, acct("closed-a"), day)).toBe(300);
  });

  it("corrects only by an exact reversal, at most once, never of a reversal", async () => {
    const { journal } = await post([
      ["rev-cash", 5_000],
      ["rev-payable", -5_000],
    ]);
    const reversal = await dbModule.db.transaction((tx) =>
      ledger.reverseJournal(tx, { journalId: journal.id, idemKey: key(), businessDate: today }),
    );
    expect(reversal.journal).toMatchObject({ kind: "reversal", reversalOf: journal.id });
    expect(await ledger.accountBalance(dbModule.db, acct("rev-cash"))).toBe(0);
    // A second reversal (other key) hits the unique reversal_of.
    expect(
      await reasonOf(
        dbModule.db.transaction((tx) =>
          ledger.reverseJournal(tx, { journalId: journal.id, idemKey: key(), businessDate: today }),
        ),
      ),
    ).toBe("23505");
    // Reversing a reversal is refused: post a new journal instead.
    expect(
      await reasonOf(
        dbModule.db.transaction((tx) =>
          ledger.reverseJournal(tx, { journalId: reversal.journal.id, idemKey: key(), businessDate: today }),
        ),
      ),
    ).toBe("23514");

    // An inexact "reversal" written by hand fails at COMMIT.
    const other = await post([
      ["rev2-cash", 900],
      ["rev2-payable", -900],
    ]);
    const c = await accountId(acct("rev2-cash"));
    const p = await accountId(acct("rev2-payable"));
    const k = key();
    const journalSql = [
      "insert into ledger_journals (idem_key, business_date, kind, reversal_of) values ($1, $2, 'reversal', $3)",
      [k, today, other.journal.id],
    ] as [string, unknown[]];
    const entry = (account: string, amount: number) =>
      [
        "insert into ledger_entries (journal_id, account_id, amount_millimes) select id, $2, $3 from ledger_journals where idem_key = $1",
        [k, account, amount],
      ] as [string, unknown[]];
    expect(await rawTx([journalSql, entry(c, -800), entry(p, 800)])).toBe("23514");
    expect(await rawTx([journalSql, entry(c, -900), entry(p, 900)])).toBe("ok");
  });

  it("an account keeps its kind", async () => {
    await accountId(acct("kind"));
    expect(await reasonOf(dbModule.db.transaction((tx) => ledger.ensureAccount(tx, acct("kind"), "revenue")))).toBe(
      "account_kind_mismatch",
    );
  });

  it("property: any balanced journals keep the books at zero; any unbalanced one is refused", async () => {
    const accounts = ["p0", "p1", "p2", "p3"];
    const balanced = fc
      .array(
        fc.tuple(
          fc.constantFrom(...accounts),
          fc.integer({ min: -1_000_000, max: 1_000_000 }).filter((v) => v !== 0),
        ),
        {
          minLength: 1,
          maxLength: 5,
        },
      )
      .map((entries) => {
        const total = entries.reduce((s, [, v]) => s + v, 0);
        return total === 0 ? entries : [...entries, ["p0", -total] as [string, number]];
      });
    await fc.assert(
      fc.asyncProperty(balanced, async (entries) => {
        expect(await reasonOf(post(entries))).toBe("ok");
      }),
      { numRuns: 25 },
    );
    const totals = await ledger.accountBalances(
      dbModule.db,
      accounts.map((a) => acct(a)),
    );
    expect(Object.values(totals).reduce((s, v) => s + v, 0)).toBe(0);

    const a = await accountId(acct("p0"));
    const b = await accountId(acct("p1"));
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: -1_000, max: 1_000 }).filter((d) => d !== 0),
        async (amount, drift) => {
          // drift = amount would make the second entry 0, refused by another check (amount <> 0).
          fc.pre(drift !== amount);
          const k = key();
          const result = await rawTx([
            ["insert into ledger_journals (idem_key, business_date, kind) values ($1, $2, 'raw')", [k, today]],
            [
              "insert into ledger_entries (journal_id, account_id, amount_millimes) select id, $2, $3 from ledger_journals where idem_key = $1",
              [k, a, amount],
            ],
            [
              "insert into ledger_entries (journal_id, account_id, amount_millimes) select id, $2, $3 from ledger_journals where idem_key = $1",
              [k, b, -amount + drift],
            ],
          ]);
          expect(result).toBe("23514"); // drift is never 0: the sum is never 0
        },
      ),
      { numRuns: 25 },
    );
  });

  it("a purged user's journals stay, with created_by set to null", async () => {
    const userId = (await q<{ id: string }>("insert into users (firebase_uid) values ($1) returning id", [`${run}-purged`]))
      .rows[0].id;
    const { journal } = await dbModule.db.transaction((tx) =>
      ledger.postJournal(tx, {
        idemKey: key(),
        businessDate: today,
        kind: "test",
        createdBy: userId,
        entries: [
          { account: acct("purge-a"), kind: "asset", amountMillimes: 10 },
          { account: acct("purge-b"), kind: "asset", amountMillimes: -10 },
        ],
      }),
    );
    expect(await rawTx([["delete from users where id = $1", [userId]]])).toBe("ok");
    const [row] = (await q("select created_by, kind from ledger_journals where id = $1", [journal.id])).rows;
    expect(row).toEqual({ created_by: null, kind: "test" });
  });

  it("dates journals on the Tunis calendar", () => {
    expect(ledger.tunisBusinessDate(new Date("2026-12-11T23:30:00Z"))).toBe("2026-12-12");
    expect(ledger.tunisBusinessDate(new Date("2026-12-11T22:59:00Z"))).toBe("2026-12-11");
  });
});
