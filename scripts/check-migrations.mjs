#!/usr/bin/env node
// Migration safety lint (ADR 0002, expand then contract; no dependencies).
//
// For every migration added or changed in a pull request (lib/db/migrations/*.sql):
//   1. contract statements (DROP, RENAME, ALTER ... TYPE, SET NOT NULL, ...) are only allowed
//      when the PR carries the `E4-contract-migration` label;
//   2. the first statement must be `SET [LOCAL|SESSION] lock_timeout ...` (never excused by a label).
//
// CLI (used by .github/workflows/migration-lint.yml):
//   node scripts/check-migrations.mjs --base <git-ref> [--labels "a,b"]
//   node scripts/check-migrations.mjs --files lib/db/migrations/0003_x.sql [--labels "a,b"]
// Tests: scripts/test/check-migrations.test.mjs (node --test).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const CONTRACT_LABEL = "E4-contract-migration";
export const MIGRATIONS_DIR = "lib/db/migrations";

const IDENT = String.raw`(?:"[^"]+"|[\w.]+)`;

/** Blank out comments and quoted strings (keeps offsets and line numbers). */
export function stripSql(sql) {
  const blank = (s) => s.replace(/[^\n]/g, " ");
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/--[^\n]*/g, blank)
    .replace(/'(?:[^']|'')*'/g, blank);
}

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

// Simple one-regex rules. The negative lookaheads keep expand-only forms legal:
// DROP NOT NULL (relaxes a constraint) and ALTER TYPE ... ADD VALUE (additive enum change).
const RULES = [
  { rule: "DROP", re: /\bDROP\s+(?!NOT\s+NULL\b)\w+/gi },
  { rule: "RENAME", re: /\bRENAME\b/gi },
  { rule: "ALTER TYPE", re: new RegExp(String.raw`\bALTER\s+TYPE\s+${IDENT}\s+(?!ADD\s+VALUE\b)\w+`, "gi") },
  {
    rule: "ALTER COLUMN TYPE",
    re: new RegExp(String.raw`\bALTER\s+(?:COLUMN\s+)?${IDENT}\s+(?:SET\s+DATA\s+)?TYPE\b`, "gi"),
  },
  { rule: "SET NOT NULL", re: /\bSET\s+NOT\s+NULL\b/gi },
  { rule: "TRUNCATE", re: /(?<=(?:^|;)\s*)TRUNCATE\b/gi },
  { rule: "DELETE", re: /\bDELETE\s+FROM\b/gi },
];

/** Split on commas that are not inside parentheses; returns [{text, offset}]. */
function splitTopLevel(text, base) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) {
      parts.push({ text: text.slice(start, i), offset: base + start });
      start = i + 1;
    }
  }
  parts.push({ text: text.slice(start), offset: base + start });
  return parts;
}

function addNotNullWithoutDefault(stripped) {
  const findings = [];
  const stmtRe = /[^;]+/g;
  let m;
  while ((m = stmtRe.exec(stripped))) {
    if (!/^\s*ALTER\s+TABLE\b/i.test(m[0])) continue;
    for (const clause of splitTopLevel(m[0], m.index)) {
      const addAt = clause.text.search(/\bADD\s+(?!CONSTRAINT\b|PRIMARY\b|UNIQUE\b|FOREIGN\b|CHECK\b)/i);
      if (addAt < 0) continue;
      const body = clause.text.slice(addAt);
      if (/\bNOT\s+NULL\b/i.test(body) && !/\b(?:DEFAULT|GENERATED|(?:big|small)?serial)\b/i.test(body)) {
        findings.push({ rule: "ADD COLUMN NOT NULL WITHOUT DEFAULT", index: clause.offset + addAt });
      }
    }
  }
  return findings;
}

/** Contract (non-expand) statements in a migration: [{rule, line, text}], in file order. */
export function findContractStatements(sql) {
  const stripped = stripSql(sql);
  const found = [];
  for (const { rule, re } of RULES) {
    for (const m of stripped.matchAll(re)) found.push({ rule, index: m.index });
  }
  found.push(...addNotNullWithoutDefault(stripped));
  found.sort((a, b) => a.index - b.index);
  const lines = sql.split("\n");
  return found.map(({ rule, index }) => {
    const line = lineOf(stripped, index);
    return { rule, line, text: lines[line - 1].trim() };
  });
}

/** True when the first statement is SET [LOCAL|SESSION] lock_timeout. */
export function hasLockTimeoutFirst(sql) {
  const first = stripSql(sql).split(";")[0] ?? "";
  return /^\s*SET\s+(?:LOCAL\s+|SESSION\s+)?lock_timeout\s*(?:=|TO\b)/i.test(first);
}

export function checkMigration(file, sql) {
  return {
    file,
    contract: findContractStatements(sql),
    missingLockTimeout: !hasLockTimeoutFirst(sql),
  };
}

/** files: [{path, sql}], labels: string[] -> {ok, errors, notices}. */
export function evaluate({ files, labels }) {
  const errors = [];
  const notices = [];
  const labelled = labels.includes(CONTRACT_LABEL);
  for (const { path: file, sql } of files) {
    const res = checkMigration(file, sql);
    if (res.missingLockTimeout) {
      errors.push(
        `${file}:1: the first statement must be SET lock_timeout (for example: SET lock_timeout = '5s';). The ${CONTRACT_LABEL} label does not excuse this.`,
      );
    }
    for (const f of res.contract) {
      const msg = `${file}:${f.line}: contract statement (${f.rule}): ${f.text}`;
      if (labelled) notices.push(`${msg} (allowed by label ${CONTRACT_LABEL})`);
      else
        errors.push(
          `${msg}\n  Expand-then-contract (ADR 0002): ship this in a later release and add the "${CONTRACT_LABEL}" label to the PR.`,
        );
    }
  }
  return { ok: errors.length === 0, errors, notices };
}

function changedMigrations(base) {
  const out = execFileSync(
    "git",
    ["diff", "--name-only", "--diff-filter=AMR", `${base}...HEAD`, "--", `${MIGRATIONS_DIR}/*.sql`],
    { encoding: "utf8" },
  );
  return out.split("\n").filter(Boolean);
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const labels = (arg("--labels") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const paths = arg("--files") ? argv.slice(argv.indexOf("--files") + 1).filter((a) => !a.startsWith("--")) : null;
  const base = arg("--base");
  if (!paths && !base) {
    console.error("usage: check-migrations.mjs (--base <ref> | --files <paths...>) [--labels a,b]");
    return 2;
  }
  const names = paths ?? changedMigrations(base);
  const files = names.map((p) => ({ path: p, sql: readFileSync(p, "utf8") }));
  console.log(`Checking ${files.length} new or changed migration(s); labels: ${labels.join(", ") || "(none)"}`);
  const { ok, errors, notices } = evaluate({ files, labels });
  for (const n of notices) console.log(`::notice::${n}`);
  for (const e of errors) console.error(`::error::${e}`);
  return ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(main(process.argv.slice(2)));
}
