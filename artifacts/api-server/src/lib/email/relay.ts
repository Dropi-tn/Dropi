import { and, asc, eq, like, lte, sql } from "drizzle-orm";
import { db, outboxTable } from "@workspace/db";
import type { Flags } from "../flags";
import { logger } from "../logger";
import type { MailDocument, MailQueue } from "./mail-queue";

// Email relay (#226, ADR 0011 §1): hands due `email` outbox rows to the Firestore
// `mail` collection.
//
// Exactly one mail document per row: the document id is the outbox id and it is
// written with create(), never set(). Rows are claimed with FOR UPDATE SKIP LOCKED
// and stay locked until their outcome is committed, so two concurrent runs never
// take the same row. A run that dies after writing to Firestore but before
// committing leaves the row pending; the next run gets ALREADY_EXISTS and counts it
// as handed over. `sent` means handed to the mail queue, not delivered (#228).
// Firestore errors back off through `attempts` / `next_attempt_at`.
// Off unless the `email` flag is on: rows then wait in the outbox. Never logs the payload.

export const MAX_EMAIL_ATTEMPTS = 8;
const backoffMs = (attempts: number) => Math.min(60, 2 ** attempts) * 60 * 1000;

export type EmailRelayOptions = {
  queue: MailQueue;
  flags: Pick<Flags, "email">;
  now?: Date;
  limit?: number;
  /** Only rows whose dedupe key starts with this (tests and manual runs). */
  dedupeKeyPrefix?: string;
};

export type EmailRelayResult = { disabled: boolean; relayed: number; retried: number; failed: number };

function toMailDocument(payload: Record<string, unknown>): MailDocument | null {
  const { to, template, data, category } = payload;
  if (typeof to !== "string" || to === "" || typeof template !== "string" || template === "") return null;
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const doc: MailDocument = { to, template: { name: template, data: data as Record<string, unknown> } };
  if (typeof category === "string") doc.categories = [category];
  return doc;
}

/** A Firestore error code or name, never its message (it may quote the document). */
function errorCode(err: unknown): string {
  const code = (err as { code?: unknown })?.code;
  if (typeof code === "number" || typeof code === "string") return `firestore_${code}`;
  return (err as Error)?.name ?? "unknown_error";
}

export async function runEmailRelay(options: EmailRelayOptions): Promise<EmailRelayResult> {
  const result: EmailRelayResult = { disabled: false, relayed: 0, retried: 0, failed: 0 };
  if (!options.flags.email) return { ...result, disabled: true };
  const now = options.now ?? new Date();
  // Due by the database clock unless a time is given (next_attempt_at has microseconds).
  const dueBy = options.now ?? sql`now()`;
  const scope = options.dedupeKeyPrefix ? like(outboxTable.dedupeKey, `${options.dedupeKeyPrefix}%`) : undefined;

  await db.transaction(async (tx) => {
    const due = await tx
      .select({ id: outboxTable.id, payload: outboxTable.payload, attempts: outboxTable.attempts })
      .from(outboxTable)
      .where(and(eq(outboxTable.kind, "email"), eq(outboxTable.status, "pending"), lte(outboxTable.nextAttemptAt, dueBy), scope))
      .orderBy(asc(outboxTable.nextAttemptAt), asc(outboxTable.id))
      .limit(options.limit ?? 50)
      .for("update", { skipLocked: true });

    for (const row of due) {
      const attempts = row.attempts + 1;
      const doc = toMailDocument(row.payload);
      if (!doc) {
        await tx
          .update(outboxTable)
          .set({ status: "failed", attempts, lastError: "invalid_payload" })
          .where(eq(outboxTable.id, row.id));
        result.failed++;
        continue;
      }
      try {
        await options.queue.create(String(row.id), doc);
        await tx
          .update(outboxTable)
          .set({ status: "sent", attempts, sentAt: now, lastError: null })
          .where(eq(outboxTable.id, row.id));
        result.relayed++;
      } catch (err) {
        const lastError = errorCode(err);
        if (attempts < MAX_EMAIL_ATTEMPTS) {
          await tx
            .update(outboxTable)
            .set({ attempts, lastError, nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)) })
            .where(eq(outboxTable.id, row.id));
          result.retried++;
        } else {
          await tx.update(outboxTable).set({ status: "failed", attempts, lastError }).where(eq(outboxTable.id, row.id));
          result.failed++;
        }
      }
    }
  });

  if (result.relayed + result.retried + result.failed > 0) logger.info({ ...result }, "email relay");
  return result;
}
