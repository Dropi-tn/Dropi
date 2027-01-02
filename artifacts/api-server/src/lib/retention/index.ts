import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { courierDocsStore, type FileStore } from "../files/storage";
import { logger } from "../logger";

// Retention job (#115): deletes personal data once the period in
// docs/privacy/retention.md has passed. Rows are deleted by RETENTION_RULES; files in a
// private bucket by OBJECT_RULES (object deleted, row kept with `deleted_at`, #176).
// Only rules marked "Decided" in the register
// are here. Proposed rules (quotes, outbox, orders anonymisation, audit_events purge,
// payment_events payload) are added in follow-up PRs once the register confirms them.
//
// TODO(#115, ADR 0019 §4): deleting an object needs roles/storage.objectAdmin on the
// bucket, which the runtime service account (the identity of `retentionPurge` today)
// does not have. Until the purge runs as its own service account with that role, an
// applied run reports the courier documents rule as failed (403) and deletes nothing;
// dry runs work. See docs/runbooks/retention.md.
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

/**
 * A rule for files in a private bucket (ADR 0019): the object is deleted, then the row's
 * `deleted_at` is set. The row itself always stays, as a trace.
 */
export type ObjectRule = {
  name: string;
  table: "courier_documents";
  /** SQL condition (no user input) selecting rows whose object must go, `deleted_at` still null. */
  expired: ReturnType<typeof sql>;
  register: string;
  /** The bucket the rows' `storage_path` points into. */
  store: () => FileStore;
};

export const OBJECT_RULES: readonly ObjectRule[] = [
  {
    name: "courier-documents-90-days-after-offboarding",
    table: "courier_documents",
    // Decided on #176: kept while the courier works with Dropi, deleted 90 days after the
    // offboarding (couriers.deactivated_at, set by lib/courier/offboarding). A courier
    // made active again is out of scope until offboarded again.
    expired: sql`deleted_at is null and courier_id in (
      select id from couriers where active = false and deactivated_at < now() - interval '90 days')`,
    register: "courier documents: 90 days after the courier's offboarding (#176)",
    store: courierDocsStore,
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
  objectRules?: readonly ObjectRule[];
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

async function countExpiredObjects(rule: ObjectRule): Promise<number> {
  const result = await db.execute<{ n: string }>(
    sql`select count(*)::text as n from ${sql.identifier(rule.table)} where ${rule.expired}`,
  );
  return Number(result.rows[0]?.n ?? 0);
}

/**
 * Deletes each expired object, then marks its row. A failed delete stops the rule: the
 * rows already done stay marked, the rest are retried on the next run (a delete of an
 * object already gone counts as done, so a retry is safe).
 */
async function purgeObjects(rule: ObjectRule, batchSize: number, maxPerRule: number): Promise<number> {
  const store = rule.store();
  let total = 0;
  while (total < maxPerRule) {
    const limit = Math.min(batchSize, maxPerRule - total);
    const batch = await db.execute<{ id: string; storage_path: string }>(
      sql`select id, storage_path from ${sql.identifier(rule.table)} where ${rule.expired} order by id limit ${limit}`,
    );
    for (const row of batch.rows) {
      await store.delete(row.storage_path);
      const marked = await db.execute(
        sql`update ${sql.identifier(rule.table)} set deleted_at = now() where id = ${row.id} and deleted_at is null`,
      );
      total += marked.rowCount ?? 0;
    }
    if (batch.rows.length < limit) break;
  }
  return total;
}

/** Runs every rule. One failing rule does not stop the others; it is listed in `failed`. */
export async function runRetention(options: RunOptions = {}): Promise<RetentionReport> {
  const { apply = false, batchSize = 1000, maxPerRule = 50_000, rules = RETENTION_RULES, objectRules = OBJECT_RULES } = options;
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
  for (const rule of objectRules) {
    try {
      const expired = await countExpiredObjects(rule);
      const deleted = apply && expired > 0 ? await purgeObjects(rule, batchSize, maxPerRule) : 0;
      report.rules.push({ rule: rule.name, register: rule.register, expired, deleted });
    } catch (err) {
      // The report carries rule names and counts only, never object paths.
      logger.error({ err, rule: rule.name }, "retention: rule failed");
      report.failed.push(rule.name);
    }
  }
  logger.info({ retention: report }, report.dryRun ? "retention: dry run report" : "retention: run report");
  return report;
}
