import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CONTRACT_LABEL,
  checkMigration,
  evaluate,
  findContractStatements,
  hasLockTimeoutFirst,
  stripSql,
} from "../check-migrations.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => readFileSync(path.join(here, "fixtures", "migrations", name), "utf8");
const rulesOf = (name) => findContractStatements(fixture(name)).map((f) => f.rule);

describe("stripSql", () => {
  it("blanks comments and string literals but keeps offsets and line numbers", () => {
    const sql = "-- a\nSELECT 'x''y'; /* c\nd */ SELECT 1;";
    const out = stripSql(sql);
    assert.equal(out.length, sql.length);
    assert.equal(out.split("\n").length, sql.split("\n").length);
    assert.ok(!out.includes("x''y"));
    assert.ok(!out.includes("--"));
    assert.ok(out.includes("SELECT 1;"));
  });
});

describe("findContractStatements", () => {
  it("accepts expand-only SQL (new table, nullable/defaulted column, index, ADD VALUE, DROP NOT NULL)", () => {
    assert.deepEqual(rulesOf("ok-expand.sql"), []);
  });
  it("flags DROP COLUMN and DROP TABLE", () => {
    assert.deepEqual(rulesOf("drop-column.sql"), ["DROP"]);
    assert.deepEqual(rulesOf("drop-table.sql"), ["DROP"]);
  });
  it("flags RENAME of columns and tables", () => {
    assert.deepEqual(rulesOf("rename-column.sql"), ["RENAME"]);
    assert.deepEqual(rulesOf("rename-table.sql"), ["RENAME"]);
  });
  it("flags column type changes in both spellings", () => {
    assert.deepEqual(rulesOf("alter-column-type.sql"), ["ALTER COLUMN TYPE"]);
    assert.deepEqual(rulesOf("alter-column-type-short.sql"), ["ALTER COLUMN TYPE"]);
  });
  it("flags ALTER TYPE other than ADD VALUE", () => {
    assert.deepEqual(rulesOf("alter-type-enum.sql"), ["ALTER TYPE", "RENAME", "ALTER TYPE"]);
  });
  it("flags SET NOT NULL", () => {
    assert.deepEqual(rulesOf("set-not-null.sql"), ["SET NOT NULL"]);
  });
  it("flags ADD COLUMN ... NOT NULL without a default, even in a multi-clause ALTER", () => {
    assert.deepEqual(rulesOf("add-not-null-no-default.sql"), ["ADD COLUMN NOT NULL WITHOUT DEFAULT"]);
  });
  it("flags TRUNCATE and DELETE FROM", () => {
    assert.deepEqual(rulesOf("truncate-delete.sql"), ["TRUNCATE", "DELETE"]);
  });
  it("ignores contract keywords inside comments and string literals", () => {
    assert.deepEqual(rulesOf("contract-words-in-comments-and-strings.sql"), []);
  });
  it("reports 1-based line numbers", () => {
    const [finding] = findContractStatements(fixture("drop-column.sql"));
    assert.equal(finding.line, 2);
  });
});

describe("hasLockTimeoutFirst", () => {
  it("accepts SET / SET LOCAL / SET SESSION lock_timeout as the first statement", () => {
    assert.ok(hasLockTimeoutFirst(fixture("ok-expand.sql")));
    assert.ok(hasLockTimeoutFirst(fixture("drop-table.sql")));
    assert.ok(hasLockTimeoutFirst("SET SESSION lock_timeout TO '2s';\nSELECT 1;"));
  });
  it("rejects a missing, late or commented-out lock_timeout", () => {
    assert.ok(!hasLockTimeoutFirst(fixture("no-lock-timeout.sql")));
    assert.ok(!hasLockTimeoutFirst(fixture("lock-timeout-in-comment.sql")));
    assert.ok(!hasLockTimeoutFirst(""));
  });
});

describe("evaluate (label handling)", () => {
  const file = (name) => ({ path: `lib/db/migrations/${name}`, sql: fixture(name) });

  it("passes a clean migration without any label", () => {
    const r = evaluate({ files: [file("ok-expand.sql")], labels: [] });
    assert.equal(r.ok, true);
    assert.deepEqual(r.errors, []);
  });
  it("passes when there are no migration files", () => {
    assert.equal(evaluate({ files: [], labels: [] }).ok, true);
  });
  it("fails a DROP COLUMN without the E4 label and names the file, line and rule", () => {
    const r = evaluate({ files: [file("drop-column.sql")], labels: ["type:feature"] });
    assert.equal(r.ok, false);
    const text = r.errors.join("\n");
    assert.match(text, /drop-column\.sql:2/);
    assert.match(text, /DROP/);
    assert.match(text, new RegExp(CONTRACT_LABEL));
  });
  it("passes a DROP COLUMN with the E4 label", () => {
    const r = evaluate({ files: [file("drop-column.sql")], labels: [CONTRACT_LABEL] });
    assert.equal(r.ok, true);
    assert.ok(r.notices.length > 0);
  });
  it("never lets the E4 label excuse a missing lock_timeout", () => {
    const r = evaluate({ files: [file("no-lock-timeout.sql")], labels: [CONTRACT_LABEL] });
    assert.equal(r.ok, false);
    assert.match(r.errors.join("\n"), /lock_timeout/);
  });
  it("checkMigration returns both kinds of problems", () => {
    const res = checkMigration("x.sql", "DROP TABLE a;");
    assert.equal(res.contract.length, 1);
    assert.equal(res.missingLockTimeout, true);
  });
});

// Contract statements shipped on main with the E4-contract-migration label (ADR 0002), each
// pinned to exactly the statements that PR reviewed. Anything else in these files still fails.
const LABELLED_ON_MAIN = {
  // #194: widens the shop_api_keys scope CHECK (adds webhooks:manage). Rollback-safe: old
  // code only writes a subset of the new values. Postgres can't widen a CHECK in place.
  "0022_shop_webhooks.sql": [
    {
      rule: "DROP",
      text: 'ALTER TABLE "shop_api_keys" DROP CONSTRAINT IF EXISTS "shop_api_keys_scopes_valid";--> statement-breakpoint',
    },
  ],
  // #466: the prices primary key gains weight_bracket (old key dropped, wider key added in
  // the same DO block). No data lost: every row is still unique under the wider key.
  "0031_weight_brackets.sql": [
    {
      rule: "DROP",
      text: 'ALTER TABLE "prices" DROP CONSTRAINT IF EXISTS "prices_pkey";',
    },
  ],
};

describe("existing migrations on main", () => {
  const dir = path.resolve(here, "..", "..", "lib", "db", "migrations");
  const names = readdirSync(dir).filter((n) => n.endsWith(".sql"));

  it("finds migrations to check", () => {
    assert.ok(names.length >= 3);
  });
  for (const name of names) {
    it(`${name} has no unreviewed contract statement`, () => {
      const findings = findContractStatements(readFileSync(path.join(dir, name), "utf8")).map(({ rule, text }) => ({
        rule,
        text,
      }));
      assert.deepEqual(findings, LABELLED_ON_MAIN[name] ?? []);
    });
  }
});
