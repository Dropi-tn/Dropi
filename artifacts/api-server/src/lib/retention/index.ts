import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { logger } from "../logger";

// Retention job (#115): deletes personal data once the period in
// docs/privacy/retention.md has passed. Only rules marked "Decided" in the register
// are here. Proposed rules (quotes, outbox, orders anonymisation, audit_events purge,
// payment_events payload) are added in follow-up PRs once the register confirms them.
//
// Destructive by design, so `apply` defaults to false: a dry run only counts the rows
// that WOULD be deleted. Every run returns a report, and the caller logs it.

export type RetentionRule = {
  /** Stable name used in reports. */
  name: string;
  /** Table the rule purges. */
  table: "waitlist_signups" | "webhook_deliveries";
  /** SQL condition (no user input) selecting expired rows, written against the table. */
  expired: ReturnType<typeof sql>;
  /** Register row, for the report. */
  register: string;
};

export const RETENTION_RULES: readonly RetentionRule[] = [
  {
    name: "waitlist-24-months",
    table: "waitlist_signups",
    // 24 months after the last contact (updated_at), register #85.
    expired: sql`updated_at < now() - interval '24 months'`,
    register: "waitlist_signups: 24 months after last contact",
  },
  {
    name: "webhook-deliveries-30-days",
    table: "webhook_deliveries",
    expired: sql`created_at < now() - interval '30 days'`,
    register: "webhook_deliveries: 30 days (ADR 0021)",
  },
];

export type RuleReport = { rule: string; register: string; expired: number; deleted: number };
export type RetentionReport = { dryRun: boolean; startedAt: string; rules: RuleReport[]; failed: string[] };

export type RunOptions = {
  /** Actually delete. Default false (dry run). */
  apply?: boolean;
  /** Rows deleted per statement, to keep locks short. */
  batchSize?: number;
  /** Safety cap on rows deleted per rule per run. */
  maxPerRule?: number;
  rules?: readonly RetentionRule[];
};

async function countExpired(rule: RetentionRule): Promise<number> {
  const result = await db.execute<{ n: string }>(
    sql`select count(*)::text as n from ${sql.identifier(rule.table)} where ${rule.expired}`,
  );
  return Number(result.rows[0]?.n ?? 0);
}

async function deleteExpired(rule: RetentionRule, batchSize: number, maxPerRule: number): Promise<number> {
  let total = 0;
  while (total < maxPerRule) {
    const limit = Math.min(batchSize, maxPerRule - total);
    const result = await db.execute(sql`
      delete from ${sql.identifier(rule.table)} where ctid in (
        select ctid from ${sql.identifier(rule.table)} where ${rule.expired} limit ${limit})`);
    const n = result.rowCount ?? 0;
    total += n;
    if (n < limit) break;
  }
  return total;
}

/** Runs every rule. One failing rule does not stop the others; it is listed in `failed`. */
export async function runRetention(options: RunOptions = {}): Promise<RetentionReport> {
  const { apply = false, batchSize = 1000, maxPerRule = 50_000, rules = RETENTION_RULES } = options;
  const report: RetentionReport = { dryRun: !apply, startedAt: new Date().toISOString(), rules: [], failed: [] };
  for (const rule of rules) {
    try {
      const expired = await countExpired(rule);
      const deleted = apply && expired > 0 ? await deleteExpired(rule, batchSize, maxPerRule) : 0;
      report.rules.push({ rule: rule.name, register: rule.register, expired, deleted });
    } catch (err) {
      // The report never carries row data: only rule names and counts.
      logger.error({ err, rule: rule.name }, "retention: rule failed");
      report.failed.push(rule.name);
    }
  }
  logger.info({ retention: report }, report.dryRun ? "retention: dry run report" : "retention: run report");
  return report;
}
