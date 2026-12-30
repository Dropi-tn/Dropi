import { and, asc, eq, inArray, like, lte, sql } from "drizzle-orm";
import { db, emailSuppressionsTable, outboxTable, waitlistSignupsTable } from "@workspace/db";
import type { Flags } from "../flags";
import { logger } from "../logger";
import { addressSha256 } from "./address";
import type { MailDocument, MailQueue } from "./mail-queue";

// Email relay (#226, ADR 0011 §1): hands due `email` outbox rows to the Firestore
// `mail` collection.
//
// Exactly one mail document per row: the document id is `<outbox id>-<created_at ms>`
// (an id that can't repeat even if the bigserial restarts after a database restore) and
// it is written with create(), never set(). Rows are claimed with FOR UPDATE SKIP LOCKED
// and stay locked until their outcome is committed, so two concurrent runs never
// take the same row. A run that dies after writing to Firestore but before
// committing leaves the row pending; the next run gets ALREADY_EXISTS and counts it
// as handed over. `sent` means handed to the mail queue, not delivered (#228).
// Firestore errors back off through `attempts` / `next_attempt_at`. Each Firestore call
// has its own deadline and a run stops claiming new rows near its time budget, so a hung
// Firestore never pins the claimed rows until the function timeout.
// Off unless the `email` flag is on: rows then wait in the outbox. Never logs the payload.
// A recipient on the suppression list (a hard bounce, #228) is never handed over: the row
// becomes `failed` with `last_error = suppressed`. An optional email whose recipient has
// unsubscribed since it was enqueued (#229) becomes `failed` with `last_error = unsubscribed`;
// once one is handed over, its unsubscribe link and headers are removed from the payload.
//
// When it runs (ADR 0011 amendment, 2026-12-15): right after the producer's transaction
// commits (`relayEnqueuedEmails`, for the rows it just enqueued), plus the 30-minute
// `outboxSweep` job for retries and anything missed. No every-minute job: it would keep
// Neon awake (ADR 0024).

export const MAX_EMAIL_ATTEMPTS = 8;
/** Deadline of one Firestore create(). */
export const MAIL_CREATE_TIMEOUT_MS = 10_000;
/** A run stops claiming rows after this long (well inside a 60 s function timeout). */
const RUN_BUDGET_MS = 30_000;
const backoffMs = (attempts: number) => Math.min(60, 2 ** attempts) * 60 * 1000;

export type EmailRelayOptions = {
  queue: MailQueue;
  flags: Pick<Flags, "email">;
  now?: Date;
  limit?: number;
  /** Only these outbox rows (the ones a producer just enqueued). */
  ids?: number[];
  /** Only rows whose dedupe key starts with this (tests and manual runs). */
  dedupeKeyPrefix?: string;
  /** Deadline of one Firestore call (default MAIL_CREATE_TIMEOUT_MS). */
  createTimeoutMs?: number;
  /** Stop at the first timeout and leave the remaining rows for the sweep (request path). */
  stopOnTimeout?: boolean;
};

export type EmailRelayResult = {
  disabled: boolean;
  relayed: number;
  retried: number;
  failed: number;
  suppressed: number;
  unsubscribed: number;
};

function toMailDocument(payload: Record<string, unknown>): MailDocument | null {
  const { to, template, data, category, headers } = payload;
  if (typeof to !== "string" || to === "" || typeof template !== "string" || template === "") return null;
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const doc: MailDocument = { to, template: { name: template, data: data as Record<string, unknown> } };
  if (typeof category === "string") doc.categories = [category];
  if (headers !== undefined) {
    if (typeof headers !== "object" || headers === null || Array.isArray(headers)) return null;
    if (!Object.values(headers).every((v) => typeof v === "string")) return null;
    doc.headers = headers as Record<string, string>;
  }
  return doc;
}

/** The waitlist signup an optional email can unsubscribe (#229); null when it has none. */
function optionalRecipient(payload: Record<string, unknown>): number | null {
  if (payload.category !== "optional") return null;
  const id = (payload.recipient as { waitlistSignupId?: unknown } | undefined)?.waitlistSignupId;
  return typeof id === "number" && Number.isInteger(id) ? id : null;
}

/** The `mail` document id: the outbox id plus its creation time, so it can't repeat. */
export const mailDocumentId = (id: number, createdAt: Date) => `${id}-${createdAt.getTime()}`;

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

class MailTimeout extends Error {
  override name = "MailTimeout";
  code = "deadline_exceeded";
}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new MailTimeout()), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/** A Firestore error code or name, never its message (it may quote the document). */
function errorCode(err: unknown): string {
  const code = (err as { code?: unknown })?.code;
  if (typeof code === "number" || typeof code === "string") return `firestore_${code}`;
  return (err as Error)?.name ?? "unknown_error";
}

/**
 * Set with the row's final state (`sent`, or `failed` before handover): an optional email's
 * unsubscribe token (link and headers) leaves the outbox payload, so Postgres keeps only its
 * hash (#229). Handed over, the mail document keeps it until its 7-day TTL.
 */
function withoutToken(payload: { category?: unknown }) {
  return payload.category === "optional" ? { payload: sql`(${outboxTable.payload} #- '{data,unsubscribeUrl}') - 'headers'` } : {};
}

export async function runEmailRelay(options: EmailRelayOptions): Promise<EmailRelayResult> {
  const result: EmailRelayResult = { disabled: false, relayed: 0, retried: 0, failed: 0, suppressed: 0, unsubscribed: 0 };
  if (!options.flags.email) return { ...result, disabled: true };
  const now = options.now ?? new Date();
  // Due by the database clock unless a time is given (next_attempt_at has microseconds).
  const dueBy = options.now ?? sql`now()`;
  if (options.ids && options.ids.length === 0) return result;
  const prefix = options.dedupeKeyPrefix ? like(outboxTable.dedupeKey, `${escapeLike(options.dedupeKeyPrefix)}%`) : undefined;
  const only = options.ids ? inArray(outboxTable.id, options.ids) : undefined;
  const started = Date.now();
  const failedIds: number[] = [];

  await db.transaction(async (tx) => {
    const due = await tx
      .select({
        id: outboxTable.id,
        payload: outboxTable.payload,
        attempts: outboxTable.attempts,
        createdAt: outboxTable.createdAt,
      })
      .from(outboxTable)
      .where(
        and(
          eq(outboxTable.kind, "email"),
          eq(outboxTable.status, "pending"),
          lte(outboxTable.nextAttemptAt, dueBy),
          prefix,
          only,
        ),
      )
      .orderBy(asc(outboxTable.nextAttemptAt), asc(outboxTable.id))
      .limit(options.limit ?? 20)
      .for("update", { skipLocked: true });

    // Recipients on the suppression list (#228), by the hash `email_suppressions` keeps.
    const hashOf = new Map<number, string>();
    for (const row of due) {
      const to = row.payload.to;
      if (typeof to === "string") hashOf.set(row.id, addressSha256(to));
    }
    // Optional emails whose recipient is still subscribed (#229): the waitlist row exists.
    const signupIds = [...new Set(due.map((row) => optionalRecipient(row.payload)).filter((id): id is number => id !== null))];
    const subscribed = new Set(
      signupIds.length === 0
        ? []
        : (
            await tx
              .select({ id: waitlistSignupsTable.id })
              .from(waitlistSignupsTable)
              .where(inArray(waitlistSignupsTable.id, signupIds))
          ).map((r) => r.id),
    );
    const hashes = [...new Set(hashOf.values())];
    const suppressed = new Set(
      hashes.length === 0
        ? []
        : (
            await tx
              .select({ hash: emailSuppressionsTable.addressSha256 })
              .from(emailSuppressionsTable)
              .where(inArray(emailSuppressionsTable.addressSha256, hashes))
          ).map((r) => r.hash),
    );

    for (const row of due) {
      // Out of time: leave the remaining rows untouched for the next run.
      if (Date.now() - started > RUN_BUDGET_MS) break;
      const attempts = row.attempts + 1;
      const hash = hashOf.get(row.id);
      if (hash && suppressed.has(hash)) {
        await tx
          .update(outboxTable)
          .set({ status: "failed", attempts, lastError: "suppressed", ...withoutToken(row.payload) })
          .where(eq(outboxTable.id, row.id));
        result.suppressed++;
        continue;
      }
      // An optional email with no recipient to unsubscribe, or one who has unsubscribed, never goes out.
      if (row.payload.category === "optional") {
        const signupId = optionalRecipient(row.payload);
        if (signupId === null || !subscribed.has(signupId)) {
          await tx
            .update(outboxTable)
            .set({
              status: "failed",
              attempts,
              lastError: signupId === null ? "invalid_payload" : "unsubscribed",
              ...withoutToken(row.payload),
            })
            .where(eq(outboxTable.id, row.id));
          if (signupId === null) {
            result.failed++;
            failedIds.push(row.id);
          } else result.unsubscribed++;
          continue;
        }
      }
      const doc = toMailDocument(row.payload);
      if (!doc) {
        await tx
          .update(outboxTable)
          .set({ status: "failed", attempts, lastError: "invalid_payload", ...withoutToken(row.payload) })
          .where(eq(outboxTable.id, row.id));
        result.failed++;
        failedIds.push(row.id);
        continue;
      }
      try {
        await withDeadline(
          options.queue.create(mailDocumentId(row.id, row.createdAt), doc),
          options.createTimeoutMs ?? MAIL_CREATE_TIMEOUT_MS,
        );
        await tx
          .update(outboxTable)
          .set({
            status: "sent",
            attempts,
            sentAt: now,
            lastError: null,
            ...withoutToken(row.payload),
          })
          .where(eq(outboxTable.id, row.id));
        result.relayed++;
      } catch (err) {
        const lastError = errorCode(err);
        const timedOut = err instanceof MailTimeout;
        if (attempts < MAX_EMAIL_ATTEMPTS) {
          await tx
            .update(outboxTable)
            .set({ attempts, lastError, nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)) })
            .where(eq(outboxTable.id, row.id));
          result.retried++;
        } else {
          await tx
            .update(outboxTable)
            .set({ status: "failed", attempts, lastError, ...withoutToken(row.payload) })
            .where(eq(outboxTable.id, row.id));
          result.failed++;
          failedIds.push(row.id);
        }
        // From a request, one hung call is enough: the rest waits for the sweep.
        if (timedOut && options.stopOnTimeout) break;
      }
    }
  });

  if (result.relayed + result.retried + result.failed + result.suppressed + result.unsubscribed > 0) {
    logger.info({ ...result }, "email relay");
  }
  // A permanent failure is an error, so the error-log alert fires (ids only, never the payload).
  if (failedIds.length > 0) logger.error({ outboxIds: failedIds }, "email relay: emails failed permanently");
  return result;
}
