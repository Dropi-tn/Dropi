import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { logger } from "../logger";

// Shared fixed-window rate limits in Postgres (#119). One upsert per call:
//
//   INSERT … VALUES (key, window, 1) ON CONFLICT DO UPDATE SET count = count + 1
//   WHERE count < limit RETURNING count
//
// The conflicting row is locked and the WHERE is re-checked on its latest version,
// so concurrent consumers across all instances never exceed `limit`. No row
// returned = limited. Keys are hashed: the table never holds an IP or an email.

export type ConsumeResult = { allowed: boolean; remaining: number; retryAfterSeconds: number };

const CLEANUP_PROBABILITY = 0.02;

export const hashKey = (key: string): string => createHash("sha256").update(key).digest("hex");

export async function consume(key: string, limit: number, windowMs: number, now = Date.now()): Promise<ConsumeResult> {
  if (!Number.isInteger(limit) || limit < 1) throw new Error("rate limit must be a positive integer");
  if (!Number.isInteger(windowMs) || windowMs < 1000) throw new Error("rate limit window must be at least 1 s");
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const windowEnd = windowStart + windowMs;
  const retryAfterSeconds = Math.max(1, Math.ceil((windowEnd - now) / 1000));

  const result = await db.execute<{ count: number }>(sql`
    insert into rate_limits (key, window_start, count, expires_at)
    values (${hashKey(key)}, ${new Date(windowStart).toISOString()}::timestamptz, 1, ${new Date(windowEnd).toISOString()}::timestamptz)
    on conflict (key, window_start) do update set count = rate_limits.count + 1
      where rate_limits.count < ${limit}
    returning count`);
  cleanupSometimes();

  const count = result.rows[0]?.count;
  if (count === undefined) return { allowed: false, remaining: 0, retryAfterSeconds };
  return { allowed: true, remaining: limit - Number(count), retryAfterSeconds };
}

/** Deletes expired windows in bounded batches; returns the number deleted. */
export async function cleanupExpired(batch = 1000): Promise<number> {
  const result = await db.execute(sql`
    delete from rate_limits where ctid in (
      select ctid from rate_limits where expires_at < now() limit ${batch})`);
  return result.rowCount ?? 0;
}

function cleanupSometimes(): void {
  if (Math.random() >= CLEANUP_PROBABILITY) return;
  cleanupExpired().catch((err: unknown) => logger.warn({ err }, "rate-limit: clean-up failed"));
}
