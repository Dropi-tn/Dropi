import { and, asc, eq, gte, inArray, like, lte, or, sql } from "drizzle-orm";
import { db, ordersTable, outboxTable, slotsTable, usersTable, type OutboxRow, type UserLang } from "@workspace/db";
import type { Flags } from "../flags";
import { logger } from "../logger";
import type { EnqueueOutboxInput } from "../outbox";
import { issueDeliveryCode, issueTrackingToken } from "../tracking";
import type { SmsProvider } from "./provider";
import {
  formatSlot,
  renderSms,
  SMS_AUDIENCES,
  SMS_EVENTS,
  smsAudiences,
  smsNeeds,
  type SmsAudience,
  type SmsEvent,
} from "./templates";

export { twilioProvider, type SmsProvider } from "./provider";
export { SMS_EVENTS, type SmsEvent } from "./templates";

// SMS sender (#164, ADR 0017). Producers enqueue one outbox row per message
// (`smsOutbox()`), in the transaction of the business change; this worker sends them.
//
// No double SMS: a row is claimed (status `processing`, committed) before the
// provider call. A row whose outcome is unknown (timeout, crash mid-send) is never
// sent again: it ends `failed` for ops to look at. Only "certainly not sent"
// outcomes are retried, with backoff, at most MAX_ATTEMPTS times.
// Budget: at most `sms_daily_cap` messages per Tunis day; off unless `sms` is on.
// Personal data (phone, text, code, link) is never logged or stored in the outbox.

export const MAX_ATTEMPTS = 5;
const STALE_PROCESSING_MS = 15 * 60 * 1000;
const backoffMs = (attempts: number) => Math.min(60, 2 ** attempts) * 60 * 1000;

export type SmsPayload = { orderId: string; event: SmsEvent; audience: SmsAudience };

/** The outbox rows for an order event: one per audience that gets an SMS. */
export function smsOutbox(orderId: string, event: SmsEvent): EnqueueOutboxInput[] {
  return smsAudiences(event).map((audience) => ({
    kind: "sms",
    dedupeKey: `order:${orderId}:${event}:${audience}`,
    payload: { orderId, event, audience } satisfies SmsPayload,
  }));
}

function parsePayload(payload: Record<string, unknown>): SmsPayload | null {
  const { orderId, event } = payload;
  // Rows enqueued before #164 have no audience: they were customer confirmations.
  const audience = payload["audience"] ?? "customer";
  if (typeof orderId !== "string" || !SMS_EVENTS.includes(event as SmsEvent)) return null;
  if (!SMS_AUDIENCES.includes(audience as SmsAudience)) return null;
  return { orderId, event: event as SmsEvent, audience: audience as SmsAudience };
}

/** Start of the current day in Tunis (UTC+1, no daylight saving). */
export function tunisDayStart(now: Date): Date {
  const shifted = new Date(now.getTime() + 60 * 60 * 1000);
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - 60 * 60 * 1000);
}

export type SmsBatchOptions = {
  provider: SmsProvider;
  flags: Pick<Flags, "sms" | "sms_daily_cap">;
  /** Origin of the tracking page, e.g. https://dropi-tn.web.app (no trailing slash). */
  linkBase: string;
  now?: Date;
  limit?: number;
  /** Only rows whose dedupe key starts with this (tests and manual runs). */
  dedupeKeyPrefix?: string;
};

export type SmsBatchResult = { disabled: boolean; capped: boolean; sent: number; retried: number; failed: number; stale: number };

export async function runSmsBatch(options: SmsBatchOptions): Promise<SmsBatchResult> {
  const now = options.now ?? new Date();
  const result: SmsBatchResult = { disabled: false, capped: false, sent: 0, retried: 0, failed: 0, stale: 0 };
  if (!options.flags.sms) return { ...result, disabled: true };
  const scope = options.dedupeKeyPrefix ? like(outboxTable.dedupeKey, `${options.dedupeKeyPrefix}%`) : undefined;

  // 1. Rows stuck in `processing` (the worker died mid-send): outcome unknown, never resent.
  const stale = await db
    .update(outboxTable)
    .set({ status: "failed", lastError: "unknown_outcome" })
    .where(
      and(
        eq(outboxTable.kind, "sms"),
        eq(outboxTable.status, "processing"),
        lte(outboxTable.nextAttemptAt, new Date(now.getTime() - STALE_PROCESSING_MS)),
        scope,
      ),
    )
    .returning({ id: outboxTable.id });
  result.stale = stale.length;

  // 2. Daily cap: messages sent today plus those in flight.
  const [{ used }] = await db
    .select({ used: sql<number>`count(*)::int` })
    .from(outboxTable)
    .where(
      and(
        eq(outboxTable.kind, "sms"),
        or(
          eq(outboxTable.status, "processing"),
          and(eq(outboxTable.status, "sent"), gte(outboxTable.sentAt, tunisDayStart(now))),
        ),
      ),
    );
  const room = Math.min(options.limit ?? 50, options.flags.sms_daily_cap - used!);
  if (room <= 0) {
    logger.warn({ cap: options.flags.sms_daily_cap }, "sms daily cap reached");
    return { ...result, capped: true };
  }

  // 3. Claim due rows; the claim commits before any provider call.
  // Due by the database clock unless a time is given: rows get `next_attempt_at`
  // from Postgres now() (microseconds), a JS Date has only milliseconds.
  const dueBy = options.now ?? sql`now()`;
  const claimed = await db.transaction(async (tx) => {
    const due = await tx
      .select({ id: outboxTable.id })
      .from(outboxTable)
      .where(and(eq(outboxTable.kind, "sms"), eq(outboxTable.status, "pending"), lte(outboxTable.nextAttemptAt, dueBy), scope))
      .orderBy(asc(outboxTable.nextAttemptAt), asc(outboxTable.id))
      .limit(room)
      .for("update", { skipLocked: true });
    if (due.length === 0) return [];
    return tx
      .update(outboxTable)
      .set({ status: "processing", attempts: sql`${outboxTable.attempts} + 1`, nextAttemptAt: now })
      .where(
        inArray(
          outboxTable.id,
          due.map((d) => d.id),
        ),
      )
      .returning();
  });

  // 4. Send each one and record the outcome.
  for (const row of claimed) {
    const outcome = await sendOne(row, options).catch((error: unknown) => {
      logger.error({ outboxId: row.id, err: (error as Error).name }, "sms send crashed");
      return { status: "failed", error: "internal_error" } as const;
    });
    if (outcome.status === "sent") {
      await db
        .update(outboxTable)
        .set({
          status: "sent",
          sentAt: now,
          lastError: null,
          payload: sql`${outboxTable.payload} || ${JSON.stringify({ providerMessageId: outcome.providerMessageId })}::jsonb`,
        })
        .where(eq(outboxTable.id, row.id));
      result.sent++;
    } else if (outcome.status === "retry" && row.attempts < MAX_ATTEMPTS) {
      await db
        .update(outboxTable)
        .set({ status: "pending", lastError: outcome.error, nextAttemptAt: new Date(now.getTime() + backoffMs(row.attempts)) })
        .where(eq(outboxTable.id, row.id));
      result.retried++;
    } else {
      await db.update(outboxTable).set({ status: "failed", lastError: outcome.error }).where(eq(outboxTable.id, row.id));
      result.failed++;
    }
  }
  if (claimed.length > 0 || result.stale > 0) logger.info({ ...result }, "sms batch");
  return result;
}

type Outcome = Awaited<ReturnType<SmsProvider["send"]>>;

async function sendOne(row: OutboxRow, options: SmsBatchOptions): Promise<Outcome> {
  const payload = parsePayload(row.payload);
  if (!payload) return { status: "failed", error: "invalid_payload" };
  const [found] = await db
    .select({ order: ordersTable, customerPhone: usersTable.phoneE164, lang: usersTable.lang, slotStart: slotsTable.startsAt })
    .from(ordersTable)
    .innerJoin(usersTable, eq(usersTable.id, ordersTable.customerId))
    .leftJoin(slotsTable, eq(slotsTable.id, ordersTable.slotId))
    .where(eq(ordersTable.id, payload.orderId));
  if (!found) return { status: "failed", error: "order_not_found" };
  // A cancelled order gets no further message (no template for it).
  if (found.order.status === "cancelled") return { status: "failed", error: "skipped_order_cancelled" };

  const to = payload.audience === "customer" ? found.customerPhone : found.order.dropoff.recipientPhoneE164;
  if (!to) return { status: "failed", error: "no_phone" };
  const needs = smsNeeds(payload.event, payload.audience);
  if (needs.slot && !found.slotStart) return { status: "failed", error: "no_slot" };
  const text = renderSms(payload.event, payload.audience, (found.lang ?? "fr") as UserLang, {
    code: found.order.publicCode,
    slot: found.slotStart ? formatSlot(found.slotStart) : undefined,
    // Issued right before sending, so only what was really sent is valid (#103).
    link: needs.link ? `${options.linkBase}/t/${await issueTrackingToken(db, payload.orderId)}` : undefined,
    otp: needs.otp ? await issueDeliveryCode(db, payload.orderId) : undefined,
  });
  if (!text) return { status: "failed", error: "no_template" };
  return options.provider.send(to, text);
}

// Twilio statuses after which nothing changes any more.
export const FINAL_DELIVERY_STATUSES = ["delivered", "undelivered", "failed", "canceled"] as const;

export type DeliveryPollResult = { checked: number; delivered: number; notDelivered: number };

/**
 * Delivery reports by polling (#164, ADR 0017): for SMS sent between 2 minutes and
 * 24 hours ago without a final status, ask the provider and store the status in the
 * row (`deliveryStatus`, `deliveryErrorCode`). Logs counts and error codes only.
 */
export async function pollDeliveryReports(options: {
  provider: SmsProvider;
  now?: Date;
  limit?: number;
  dedupeKeyPrefix?: string;
}): Promise<DeliveryPollResult> {
  const now = options.now ?? new Date();
  const result: DeliveryPollResult = { checked: 0, delivered: 0, notDelivered: 0 };
  const rows = await db
    .select({ id: outboxTable.id, payload: outboxTable.payload })
    .from(outboxTable)
    .where(
      and(
        eq(outboxTable.kind, "sms"),
        eq(outboxTable.status, "sent"),
        gte(outboxTable.sentAt, new Date(now.getTime() - 24 * 60 * 60 * 1000)),
        lte(outboxTable.sentAt, new Date(now.getTime() - 2 * 60 * 1000)),
        sql`${outboxTable.payload} ? 'providerMessageId'`,
        sql`coalesce(${outboxTable.payload}->>'deliveryStatus', '') not in (${sql.join(
          FINAL_DELIVERY_STATUSES.map((s) => sql`${s}`),
          sql`, `,
        )})`,
        options.dedupeKeyPrefix ? like(outboxTable.dedupeKey, `${options.dedupeKeyPrefix}%`) : undefined,
      ),
    )
    .orderBy(asc(outboxTable.sentAt))
    .limit(options.limit ?? 50);
  for (const row of rows) {
    const report = await options.provider.fetchDeliveryReport(String(row.payload["providerMessageId"]));
    if (!report) continue;
    result.checked++;
    await db
      .update(outboxTable)
      .set({
        payload: sql`${outboxTable.payload} || ${JSON.stringify({ deliveryStatus: report.status, deliveryErrorCode: report.errorCode })}::jsonb`,
      })
      .where(eq(outboxTable.id, row.id));
    if (report.status === "delivered") result.delivered++;
    else if (FINAL_DELIVERY_STATUSES.includes(report.status as (typeof FINAL_DELIVERY_STATUSES)[number])) {
      result.notDelivered++;
      logger.warn({ outboxId: row.id, status: report.status, errorCode: report.errorCode }, "sms not delivered");
    }
  }
  if (result.checked > 0) logger.info({ ...result }, "sms delivery reports");
  return result;
}
