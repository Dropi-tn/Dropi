import { and, asc, eq, gte, isNull, or, sql } from "drizzle-orm";
import {
  db,
  emailDeliveriesTable,
  emailSuppressionsTable,
  outboxTable,
  type EmailDeliveryState,
  type EmailErrorClass,
} from "@workspace/db";
import type { Flags } from "../flags";
import { logger } from "../logger";
import { addressSha256 } from "./address";
import type { MailDelivery, MailDeliveryReader } from "./mail-queue";
import { mailDocumentId } from "./relay";

// Email delivery status (#228, ADR 0011 §1). An outbox row that is `sent` has only been
// handed to the Firestore `mail` queue. Trigger Email then records the outcome on the
// document (`delivery.state`, `attempts`, `error`), and never retries on its own. This sync,
// run by the 30-minute `outboxSweep`:
// - reads those outcomes back into `email_deliveries` (state, attempts, error class and
//   SMTP code; never the error text, which can quote the address);
// - writes `RETRY` on the document for a transient failure (connection error, SMTP 4xx),
//   up to MAX_SMTP_ATTEMPTS sends, guarded by the document's update time so it never
//   races the extension;
// - suppresses an address the receiving server refuses for good (hard bounce), so the
//   relay never hands another email to it (`relay.ts`);
// - never retries a lease expiry: the sender died mid-send and the provider may have sent
//   it (at least once at the SMTP layer, ADR 0011).
// Bounces reported later by the provider (after it accepted the message) are not seen here.

/**
 * At most this many sends per email, the first included: up to 4 retries, one per 30-minute
 * sweep (fixed spacing, no backoff). Also capped on the retries the sync requested.
 */
export const MAX_SMTP_ATTEMPTS = 5;
/** Documents older than this are gone (7-day TTL, ADR 0011 §2): stop reading them. */
const SYNC_WINDOW_MS = 8 * 24 * 60 * 60 * 1000;
const READ_CHUNK = 100;
/** Deadline of one Firestore read or update. */
const CALL_TIMEOUT_MS = 10_000;
/**
 * Time budget of the sync, counted from the start of the whole sweep (the relay runs first,
 * up to its 30 s budget plus one 10 s create). The sync checks it before each chunk and each
 * row, and only starts a Firestore call when a full CALL_TIMEOUT_MS still fits, so the sweep
 * ends by about this time plus one Postgres transaction: inside the function's 60 s.
 */
export const SWEEP_BUDGET_MS = 50_000;
/** Above this share of failed outcomes (at least ERROR_RATE_MIN of them in a run), log an error. */
const ERROR_RATE = 0.2;
const ERROR_RATE_MIN = 5;

export type ErrorClassification = { errorClass: EmailErrorClass; smtpCode: string | null };

const LEASE_EXPIRED = /lease expired/i;
const NETWORK =
  /\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ESOCKET|ECONNECTION|EAI_AGAIN|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EPIPE|EDNS)\b|connection timeout|greeting never received|connection closed|socket hang up/i;
// RFC 3463 enhanced status code, e.g. "5.1.1".
const ENHANCED = /(?:^|[\s(:-])([245])\.(\d{1,3})\.(\d{1,3})(?=[\s).,;:]|$)/;
// RFC 5321 reply code after a colon or a space, e.g. "Message failed: 550 ...", "535-5.7.8".
const BASIC = /(?:^|[:\s])\s*([245]\d\d)(?=[\s-]|$)/;
// nodemailer's own wording when the server refused the (only) recipient. Not just any
// mention of "recipient": "Sender address rejected: not owned by recipient domain" is ours.
const ALL_RECIPIENTS_REJECTED = /all recipients were rejected/i;
/**
 * RFC 3463 codes that blame the recipient's address: bad mailbox (5.1.1), bad system
 * (5.1.2), bad address syntax (5.1.3), mailbox moved (5.1.6), null MX (5.1.10), mailbox
 * disabled (5.2.1). Not 5.1.7 or 5.1.8: those are *sender* address errors (Microsoft answers
 * "550 5.1.8 bad outbound sender" for a problem on our side).
 */
const RECIPIENT_CODES = new Set(["5.1.1", "5.1.2", "5.1.3", "5.1.6", "5.1.10", "5.2.1"]);

/**
 * Classifies the error text Trigger Email wrote (`delivery.error`, the nodemailer error as a
 * string). Network errors are checked before reply codes: "connect ECONNREFUSED 1.2.3.4:587"
 * holds a number that looks like a 5xx code.
 */
export function classifySmtpError(error: string | null): ErrorClassification {
  if (!error) return { errorClass: "unknown", smtpCode: null };
  if (LEASE_EXPIRED.test(error)) return { errorClass: "lease_expired", smtpCode: null };
  if (NETWORK.test(error)) return { errorClass: "transient", smtpCode: null };
  const enhanced = ENHANCED.exec(error);
  if (enhanced) {
    const [, cls, subject, detail] = enhanced as unknown as [string, string, string, string];
    const smtpCode = `${cls}.${subject}.${detail}`;
    if (cls === "4") return { errorClass: "transient", smtpCode };
    if (cls === "5") {
      // Only codes that blame the address suppress it. Anything else (5.1.7/5.1.8 sender
      // errors, 5.7.x policy or authentication, 5.3.x system) is not the address's fault.
      return { errorClass: RECIPIENT_CODES.has(smtpCode) ? "recipient" : "rejected", smtpCode };
    }
    return { errorClass: "unknown", smtpCode };
  }
  const basic = BASIC.exec(error);
  if (basic) {
    const smtpCode = basic[1]!;
    if (smtpCode.startsWith("4")) return { errorClass: "transient", smtpCode };
    if (smtpCode.startsWith("5")) {
      return { errorClass: ALL_RECIPIENTS_REJECTED.test(error) ? "recipient" : "rejected", smtpCode };
    }
  }
  return { errorClass: "unknown", smtpCode: null };
}

type Outcome = {
  state: EmailDeliveryState;
  final: boolean;
  errorClass: EmailErrorClass | null;
  smtpCode: string | null;
  retry: boolean;
  suppress: boolean;
};

/**
 * What to do with a document's delivery, before any Firestore write.
 * `retriesRequested`: how many times the sync already wrote RETRY. The cap holds on both
 * counts, so it stays bounded even if the extension didn't count its attempts as expected.
 */
export function decideOutcome(delivery: MailDelivery | null, retriesRequested = 0): Outcome {
  const outcome = (o: Partial<Outcome> & Pick<Outcome, "state">): Outcome => ({
    final: false,
    errorClass: null,
    smtpCode: null,
    retry: false,
    suppress: false,
    ...o,
  });
  if (delivery === null) return outcome({ state: "unknown", final: true, errorClass: "missing" });
  switch (delivery.state) {
    case "SUCCESS":
      // nodemailer throws when every recipient is refused, but a server can still accept the
      // message and list the one recipient as rejected.
      if (delivery.acceptedCount === 0 && delivery.rejectedCount > 0) {
        return outcome({ state: "failed", final: true, errorClass: "recipient", suppress: true });
      }
      return outcome({ state: "delivered", final: true });
    case "ERROR": {
      const { errorClass, smtpCode } = classifySmtpError(delivery.error);
      if (errorClass === "transient") {
        return delivery.attempts < MAX_SMTP_ATTEMPTS && retriesRequested < MAX_SMTP_ATTEMPTS - 1
          ? outcome({ state: "retrying", errorClass, smtpCode, retry: true })
          : outcome({ state: "failed", final: true, errorClass, smtpCode });
      }
      if (errorClass === "lease_expired") return outcome({ state: "unknown", final: true, errorClass });
      return outcome({ state: "failed", final: true, errorClass, smtpCode, suppress: errorClass === "recipient" });
    }
    case "RETRY":
      return outcome({ state: "retrying" });
    default:
      // null (not seen by the extension yet), PENDING or PROCESSING.
      return outcome({ state: "pending" });
  }
}

export type EmailDeliverySyncOptions = {
  reader: MailDeliveryReader;
  flags: Pick<Flags, "email">;
  now?: Date;
  limit?: number;
  /** Only rows whose dedupe key starts with this (tests and manual runs). */
  dedupeKeyPrefix?: string;
  /** When the sweep started (`clock()` value); the budget counts from there. Default: now. */
  startedAt?: number;
  /** Default SWEEP_BUDGET_MS. */
  budgetMs?: number;
  /** Deadline of one Firestore call. Default CALL_TIMEOUT_MS. */
  callTimeoutMs?: number;
  /** Milliseconds clock (tests). Default Date.now. */
  clock?: () => number;
};

export type EmailDeliverySyncResult = {
  disabled: boolean;
  checked: number;
  delivered: number;
  pending: number;
  retried: number;
  failed: number;
  unknown: number;
  suppressed: number;
};

class CallTimeout extends Error {
  override name = "CallTimeout";
}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CallTimeout()), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Reads delivery outcomes back from the `mail` queue, retries transient failures, suppresses hard bounces. */
export async function runEmailDeliverySync(options: EmailDeliverySyncOptions): Promise<EmailDeliverySyncResult> {
  const result: EmailDeliverySyncResult = {
    disabled: false,
    checked: 0,
    delivered: 0,
    pending: 0,
    retried: 0,
    failed: 0,
    unknown: 0,
    suppressed: 0,
  };
  if (!options.flags.email) return { ...result, disabled: true };
  const now = options.now ?? new Date();
  const clock = options.clock ?? Date.now;
  const started = options.startedAt ?? clock();
  const budgetMs = options.budgetMs ?? SWEEP_BUDGET_MS;
  const callTimeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
  const timeLeft = () => budgetMs - (clock() - started);
  // After one retry request times out, Firestore is slow: ask for no more retries this run.
  let retriesOff = false;

  // Handed over in the last 8 days, outcome not final yet. The recipient comes from the
  // outbox payload (Postgres), never from Firestore, and is only used to suppress it.
  // Never-checked rows first, then the least recently checked, so a backlog of emails still
  // pending (Trigger Email down) doesn't hold newer outcomes back for days.
  const rows = await db
    .select({
      id: outboxTable.id,
      createdAt: outboxTable.createdAt,
      to: sql<string | null>`${outboxTable.payload} ->> 'to'`,
      retriesRequested: emailDeliveriesTable.retriesRequested,
    })
    .from(outboxTable)
    .leftJoin(emailDeliveriesTable, eq(emailDeliveriesTable.outboxId, outboxTable.id))
    .where(
      and(
        eq(outboxTable.kind, "email"),
        eq(outboxTable.status, "sent"),
        gte(outboxTable.sentAt, new Date(now.getTime() - SYNC_WINDOW_MS)),
        or(isNull(emailDeliveriesTable.outboxId), isNull(emailDeliveriesTable.finalAt)),
        options.dedupeKeyPrefix ? sql`${outboxTable.dedupeKey} like ${`${escapeLike(options.dedupeKeyPrefix)}%`}` : undefined,
      ),
    )
    .orderBy(sql`${emailDeliveriesTable.checkedAt} asc nulls first`, asc(outboxTable.sentAt), asc(outboxTable.id))
    .limit(options.limit ?? 200);

  const failedIds: number[] = [];
  const bouncedIds: number[] = [];
  const unknownIds: number[] = [];

  for (let i = 0; i < rows.length; i += READ_CHUNK) {
    // Not started unless a whole read fits in the budget; the next sweep reads the rest.
    if (timeLeft() < callTimeoutMs) break;
    const chunk = rows.slice(i, i + READ_CHUNK);
    const docIds = chunk.map((r) => mailDocumentId(r.id, r.createdAt));
    let deliveries: Map<string, MailDelivery | null>;
    try {
      deliveries = await withDeadline(options.reader.read(docIds), callTimeoutMs);
    } catch (err) {
      // Nothing is written: the next sweep reads these rows again.
      logger.warn({ err: (err as Error)?.name ?? "unknown_error" }, "email delivery sync: read failed");
      break;
    }

    for (const [index, row] of chunk.entries()) {
      if (timeLeft() <= 0) break;
      const docId = docIds[index]!;
      // A document missing from the answer is treated as not read, not as deleted.
      if (!deliveries.has(docId)) continue;
      const delivery = deliveries.get(docId) ?? null;
      const decided = decideOutcome(delivery, row.retriesRequested ?? 0);
      let state = decided.state;
      let retriesRequested = row.retriesRequested ?? 0;

      if (decided.retry && delivery) {
        let asked = false;
        // Only asked when a whole call still fits: a RETRY written after a timeout would not
        // be counted in retries_requested.
        if (!retriesOff && timeLeft() >= callTimeoutMs) {
          try {
            asked = await withDeadline(options.reader.requestRetry(docId, delivery.version), callTimeoutMs);
          } catch (err) {
            if (err instanceof CallTimeout) retriesOff = true;
            logger.warn({ err: (err as Error)?.name ?? "unknown_error", outboxId: row.id }, "email delivery sync: retry failed");
          }
        }
        // Not asked (the document changed, the call failed, or no time left): record what was
        // read; the next run decides again.
        if (asked) {
          retriesRequested++;
          result.retried++;
        } else {
          state = "pending";
        }
      }

      const values = {
        state,
        smtpAttempts: delivery?.attempts ?? 0,
        retriesRequested,
        errorClass: decided.errorClass,
        smtpCode: decided.smtpCode,
        messageId: delivery?.messageId ?? null,
        checkedAt: now,
        finalAt: decided.final ? now : null,
      };
      await db.transaction(async (tx) => {
        await tx
          .insert(emailDeliveriesTable)
          .values({ outboxId: row.id, ...values })
          .onConflictDoUpdate({ target: emailDeliveriesTable.outboxId, set: values });
        if (decided.suppress && row.to) {
          const inserted = await tx
            .insert(emailSuppressionsTable)
            .values({ addressSha256: addressSha256(row.to), reason: "bounce", smtpCode: decided.smtpCode, outboxId: row.id })
            .onConflictDoNothing()
            .returning({ hash: emailSuppressionsTable.addressSha256 });
          if (inserted.length > 0) result.suppressed++;
        }
      });

      result.checked++;
      if (state === "delivered") result.delivered++;
      else if (state === "failed") {
        result.failed++;
        if (decided.errorClass === "recipient") bouncedIds.push(row.id);
        else failedIds.push(row.id);
      } else if (state === "unknown") {
        result.unknown++;
        unknownIds.push(row.id);
      } else if (state === "pending") result.pending++;
    }
  }

  if (result.checked > 0) logger.info({ ...result }, "email delivery sync");
  // Ids only, never addresses or error text.
  if (bouncedIds.length > 0) logger.warn({ outboxIds: bouncedIds }, "email delivery: recipients refused, addresses suppressed");
  if (unknownIds.length > 0)
    logger.warn({ outboxIds: unknownIds }, "email delivery: outcome unknown (lease expired or document gone)");
  // A failure that isn't the address's fault (authentication, policy, retries exhausted) is an
  // error, so the error alert (#61) fires.
  if (failedIds.length > 0) logger.error({ outboxIds: failedIds }, "email delivery: emails failed");
  const finals = result.delivered + result.failed + result.unknown;
  const bad = result.failed + result.unknown;
  if (finals >= ERROR_RATE_MIN && bad / finals >= ERROR_RATE) {
    logger.error(
      { delivered: result.delivered, failed: result.failed, unknown: result.unknown },
      "email delivery: error rate high",
    );
  }
  return result;
}
