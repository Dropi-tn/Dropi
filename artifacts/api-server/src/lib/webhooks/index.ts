import { createHmac } from "node:crypto";
import type { Request } from "express";
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import {
  db,
  outboxTable,
  shopsTable,
  webhookDeliveriesTable,
  webhookSubscriptionsTable,
  type Order,
  type OrderStatus,
  type WebhookEventType,
  type WebhookSubscription,
} from "@workspace/db";
import { ApiHttpError, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";
import type { Flags } from "../flags";
import { logger } from "../logger";
import { enqueueOutbox } from "../outbox";
import { safeDeliver, UnsafeDestinationError, validateOutboundUrl, type DeliveryOptions } from "../outbound-http";

// Shop webhooks (#194, ADR 0021).
// - Secrets are derived from WEBHOOK_SIGNING_KEY (Secret Manager), never stored (§2).
// - Deliveries are signed the Standard Webhooks way (§3) with a payload without personal data (§4).
// - Events are enqueued in the outbox inside the status change's transaction (§5) and
//   sent by runWebhookBatch() from the scheduled relay (§6), with retries (§7) and a
//   per-attempt log without bodies (§8).

export const MAX_SUBSCRIPTIONS = 5;
export const API_VERSION = "2026-12-11";
export const ROTATION_OVERLAP_MS = 24 * 60 * 60 * 1000;
export const MAX_ATTEMPTS = 8;
export const DELIVERY_TIMEOUT_MS = 10_000;
export const DISABLE_AFTER_FAILING_MS = 3 * 24 * 60 * 60 * 1000;
export const DELIVERY_LOG_DAYS = 30;
// Delay before attempt n+1 after attempt n failed (n = 1..7): 1 min, 5 min, 30 min, 2 h, 6 h, 12 h, 24 h.
const BACKOFF_MS = [60, 300, 1_800, 7_200, 21_600, 43_200, 86_400].map((s) => s * 1000);
// A row left in `processing` this long (worker died mid-send) is retried: receivers dedupe on webhook-id.
const STALE_PROCESSING_MS = 5 * 60 * 1000;

export const backoffMs = (attempt: number) => BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length) - 1];

// --- Secrets and signatures ------------------------------------------------------

/** The master key, or null when this deployment has none yet (management answers 503). */
export function signingKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const raw = env.WEBHOOK_SIGNING_KEY?.trim();
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  return key.length >= 32 ? key : null;
}

/** `whsec_` + base64(HMAC-SHA256(master key, "<subscription id>.<version>")). */
export function deriveSecret(key: Buffer, subscriptionId: string, version: number): string {
  return `whsec_${createHmac("sha256", key).update(`${subscriptionId}.${version}`).digest("base64")}`;
}

/** Standard Webhooks `webhook-signature` value: one `v1,<sig>` per secret, space-separated. */
export function signatureHeader(secrets: string[], msgId: string, timestamp: number, body: string): string {
  return secrets
    .map((secret) => {
      const hmacKey = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
      return `v1,${createHmac("sha256", hmacKey).update(`${msgId}.${timestamp}.${body}`).digest("base64")}`;
    })
    .join(" ");
}

/** Secrets that sign a delivery now: the current one, plus the previous one during a rotation. */
export function activeSecrets(key: Buffer, sub: WebhookSubscription, now: Date): string[] {
  const secrets = [deriveSecret(key, sub.id, sub.secretVersion)];
  if (sub.secretVersion > 1 && sub.previousSecretValidUntil && sub.previousSecretValidUntil > now) {
    secrets.push(deriveSecret(key, sub.id, sub.secretVersion - 1));
  }
  return secrets;
}

// --- Management (shop API, `webhooks:manage`) ------------------------------------

export type WebhookActor = { shopId: string; keyId: string };
export type SubscriptionView = {
  id: string;
  url: string;
  events: WebhookEventType[];
  active: boolean;
  disabledReason: "gone" | "failing" | null;
  createdAt: Date;
};

export const view = (s: WebhookSubscription): SubscriptionView => ({
  id: s.id,
  url: s.url,
  events: s.events,
  active: s.active,
  disabledReason: s.disabledReason as SubscriptionView["disabledReason"],
  createdAt: s.createdAt,
});

const audit = (actor: WebhookActor, action: string, entityId: string, summary: Record<string, unknown>) => ({
  actorId: actor.keyId,
  actorRole: "shop_api_key",
  action,
  entityType: "webhook_subscription",
  entityId,
  summary: { shopId: actor.shopId, ...summary },
});

/** Throws 400 when the URL isn't https on a public host (DNS is checked again at delivery). */
export function checkUrl(url: string): void {
  try {
    validateOutboundUrl(url);
  } catch (err) {
    if (err instanceof UnsafeDestinationError) {
      throw new ApiHttpError(400, "validation_failed", "The URL must be https on a public address.", { invalid: ["url"] });
    }
    throw err;
  }
}

export async function createSubscription(
  key: Buffer,
  actor: WebhookActor,
  input: { url: string; events: WebhookEventType[] },
  req?: Pick<Request, "id">,
): Promise<{ subscription: SubscriptionView; secret: string }> {
  checkUrl(input.url);
  const row = await db.transaction(async (tx) => {
    // Lock the shop so two concurrent creations can't both pass the limit.
    await tx.select({ id: shopsTable.id }).from(shopsTable).where(eq(shopsTable.id, actor.shopId)).for("update");
    const [{ live }] = await tx
      .select({ live: sql<number>`count(*)::int` })
      .from(webhookSubscriptionsTable)
      .where(and(eq(webhookSubscriptionsTable.shopId, actor.shopId), isNull(webhookSubscriptionsTable.deletedAt)));
    if (live >= MAX_SUBSCRIPTIONS) {
      throw new ApiHttpError(409, "conflict", `A shop can have at most ${MAX_SUBSCRIPTIONS} webhook subscriptions.`, {
        reason: "too_many_subscriptions",
        limit: MAX_SUBSCRIPTIONS,
      });
    }
    const [created] = await tx
      .insert(webhookSubscriptionsTable)
      .values({ shopId: actor.shopId, url: input.url, events: input.events, createdByKey: actor.keyId })
      .returning();
    await recordAuditEvent(
      tx,
      audit(actor, "webhook.create", created.id, { host: new URL(input.url).host, events: input.events }),
      req,
    );
    return created;
  });
  return { subscription: view(row), secret: deriveSecret(key, row.id, row.secretVersion) };
}

export async function listSubscriptions(shopId: string): Promise<SubscriptionView[]> {
  const rows = await db
    .select()
    .from(webhookSubscriptionsTable)
    .where(and(eq(webhookSubscriptionsTable.shopId, shopId), isNull(webhookSubscriptionsTable.deletedAt)))
    .orderBy(asc(webhookSubscriptionsTable.createdAt));
  return rows.map(view);
}

const ownLive = (shopId: string, id: string) =>
  and(
    eq(webhookSubscriptionsTable.id, id),
    eq(webhookSubscriptionsTable.shopId, shopId),
    isNull(webhookSubscriptionsTable.deletedAt),
  );

export async function deleteSubscription(actor: WebhookActor, id: string, req?: Pick<Request, "id">): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(webhookSubscriptionsTable)
      .set({ deletedAt: new Date(), active: false })
      .where(ownLive(actor.shopId, id))
      .returning({ id: webhookSubscriptionsTable.id });
    if (!row) throw notFound();
    // Drop what is still waiting; rows already in flight finish and are logged.
    await tx
      .update(outboxTable)
      .set({ status: "failed", lastError: "subscription_deleted" })
      .where(
        and(
          eq(outboxTable.kind, "webhook"),
          eq(outboxTable.status, "pending"),
          sql`${outboxTable.payload}->>'subscriptionId' = ${id}`,
        ),
      );
    await recordAuditEvent(tx, audit(actor, "webhook.delete", id, {}), req);
  });
}

export async function rotateSecret(
  key: Buffer,
  actor: WebhookActor,
  id: string,
  req?: Pick<Request, "id">,
  now = new Date(),
): Promise<{ subscription: SubscriptionView; secret: string; previousSecretValidUntil: Date }> {
  const previousSecretValidUntil = new Date(now.getTime() + ROTATION_OVERLAP_MS);
  const row = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(webhookSubscriptionsTable)
      .set({ secretVersion: sql`${webhookSubscriptionsTable.secretVersion} + 1`, previousSecretValidUntil })
      .where(ownLive(actor.shopId, id))
      .returning();
    if (!updated) throw notFound();
    await recordAuditEvent(tx, audit(actor, "webhook.rotate_secret", id, { version: updated.secretVersion }), req);
    return updated;
  });
  return { subscription: view(row), secret: deriveSecret(key, row.id, row.secretVersion), previousSecretValidUntil };
}

export async function enableSubscription(actor: WebhookActor, id: string, req?: Pick<Request, "id">): Promise<SubscriptionView> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(webhookSubscriptionsTable)
      .set({ active: true, disabledReason: null, failingSince: null })
      .where(ownLive(actor.shopId, id))
      .returning();
    if (!row) throw notFound();
    await recordAuditEvent(tx, audit(actor, "webhook.enable", id, {}), req);
    return view(row);
  });
}

export async function listDeliveries(shopId: string, id: string, now = new Date()) {
  const [sub] = await db.select({ id: webhookSubscriptionsTable.id }).from(webhookSubscriptionsTable).where(ownLive(shopId, id));
  if (!sub) throw notFound();
  return db
    .select({
      eventId: webhookDeliveriesTable.eventId,
      attempt: webhookDeliveriesTable.attempt,
      statusCode: webhookDeliveriesTable.statusCode,
      error: webhookDeliveriesTable.error,
      durationMs: webhookDeliveriesTable.durationMs,
      createdAt: webhookDeliveriesTable.createdAt,
    })
    .from(webhookDeliveriesTable)
    .where(
      and(
        eq(webhookDeliveriesTable.subscriptionId, id),
        gte(webhookDeliveriesTable.createdAt, new Date(now.getTime() - DELIVERY_LOG_DAYS * 86_400_000)),
      ),
    )
    .orderBy(desc(webhookDeliveriesTable.createdAt), desc(webhookDeliveriesTable.id))
    .limit(100);
}

// --- Enqueue (inside applyTransition's transaction) ------------------------------

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type OrderStatusChangedEvent = {
  id: string;
  type: "order.status_changed";
  apiVersion: typeof API_VERSION;
  createdAt: string;
  data: {
    orderId: string;
    publicCode: string;
    externalRef: string | null;
    status: OrderStatus;
    previousStatus: OrderStatus;
    occurredAt: string;
  };
};

/**
 * One outbox row per active subscription of the order's shop. Nothing for orders without
 * a shop, or while the `webhooks` flag is off. Dedupe key: webhook:<subscription>:<order event>.
 * Flags are read by the caller before the transaction (a flag read may need its own connection).
 */
export async function enqueueOrderStatusChanged(
  tx: Tx,
  input: { order: Order; previousStatus: OrderStatus; orderEventId: number; occurredAt: Date },
  options: { flags: Pick<Flags, "webhooks"> },
): Promise<number> {
  if (!input.order.shopId) return 0;
  if (!options.flags.webhooks) return 0;
  const subs = await tx
    .select({ id: webhookSubscriptionsTable.id })
    .from(webhookSubscriptionsTable)
    .where(
      and(
        eq(webhookSubscriptionsTable.shopId, input.order.shopId),
        eq(webhookSubscriptionsTable.active, true),
        isNull(webhookSubscriptionsTable.deletedAt),
        sql`'order.status_changed' = any(${webhookSubscriptionsTable.events})`,
      ),
    );
  if (subs.length === 0) return 0;
  const event: OrderStatusChangedEvent = {
    id: `evt_${input.orderEventId}`,
    type: "order.status_changed",
    apiVersion: API_VERSION,
    createdAt: input.occurredAt.toISOString(),
    data: {
      orderId: input.order.id,
      publicCode: input.order.publicCode,
      externalRef: input.order.externalRef,
      status: input.order.status,
      previousStatus: input.previousStatus,
      occurredAt: input.occurredAt.toISOString(),
    },
  };
  for (const sub of subs) {
    await enqueueOutbox(tx, {
      kind: "webhook",
      dedupeKey: `webhook:${sub.id}:${input.orderEventId}`,
      payload: { subscriptionId: sub.id, event },
    });
  }
  return subs.length;
}

// --- Delivery (scheduled relay) --------------------------------------------------

export type WebhookBatchOptions = {
  key: Buffer;
  now?: Date;
  limit?: number;
  /** Test seams passed to safeDeliver (resolver, https.request). */
  deliver?: Pick<DeliveryOptions, "resolve" | "request">;
  /** Restrict to outbox rows whose dedupe key starts with this (tests). */
  dedupeKeyPrefix?: string;
};
export type WebhookBatchResult = { sent: number; retried: number; failed: number; requeued: number };

type Attempt = { statusCode: number | null; error: string | null; durationMs: number };

async function attemptDelivery(
  sub: WebhookSubscription,
  event: OrderStatusChangedEvent,
  options: WebhookBatchOptions,
  now: Date,
) {
  const body = JSON.stringify(event);
  const timestamp = Math.floor(now.getTime() / 1000);
  const started = Date.now();
  try {
    const res = await safeDeliver(sub.url, {
      ...options.deliver,
      body,
      timeoutMs: DELIVERY_TIMEOUT_MS,
      headers: {
        "content-type": "application/json",
        "webhook-id": event.id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signatureHeader(activeSecrets(options.key, sub, now), event.id, timestamp, body),
      },
    });
    return { statusCode: res.status, error: null, durationMs: Date.now() - started } satisfies Attempt;
  } catch (err) {
    const error =
      err instanceof UnsafeDestinationError ? (/timed out/i.test(err.message) ? "timeout" : "unsafe_destination") : "network";
    return { statusCode: null, error, durationMs: Date.now() - started } satisfies Attempt;
  }
}

export async function runWebhookBatch(options: WebhookBatchOptions): Promise<WebhookBatchResult> {
  const now = options.now ?? new Date();
  const result: WebhookBatchResult = { sent: 0, retried: 0, failed: 0, requeued: 0 };
  const scope = options.dedupeKeyPrefix ? sql`${outboxTable.dedupeKey} like ${`${options.dedupeKeyPrefix}%`}` : undefined;

  // 1. Rows stuck in `processing`: outcome unknown; retried (receivers dedupe on webhook-id),
  // unless that was the last attempt.
  const stuck = and(
    eq(outboxTable.kind, "webhook"),
    eq(outboxTable.status, "processing"),
    lte(outboxTable.nextAttemptAt, new Date(now.getTime() - STALE_PROCESSING_MS)),
    scope,
  );
  const stale = await db
    .update(outboxTable)
    .set({ status: "pending" })
    .where(and(stuck, lt(outboxTable.attempts, MAX_ATTEMPTS)))
    .returning({ id: outboxTable.id });
  result.requeued = stale.length;
  const exhausted = await db
    .update(outboxTable)
    .set({ status: "failed", lastError: "unknown_outcome" })
    .where(and(stuck, gte(outboxTable.attempts, MAX_ATTEMPTS)))
    .returning({ id: outboxTable.id });
  result.failed += exhausted.length;

  // 2. Claim due rows; the claim commits before any request.
  const dueBy = options.now ?? sql`now()`;
  const claimed = await db.transaction(async (tx) => {
    const due = await tx
      .select({ id: outboxTable.id })
      .from(outboxTable)
      .where(
        and(eq(outboxTable.kind, "webhook"), eq(outboxTable.status, "pending"), lte(outboxTable.nextAttemptAt, dueBy), scope),
      )
      .orderBy(asc(outboxTable.nextAttemptAt), asc(outboxTable.id))
      .limit(options.limit ?? 50)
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

  // 3. Deliver each one, log the attempt, record the outcome.
  for (const row of claimed) {
    const payload = row.payload as { subscriptionId: string; event: OrderStatusChangedEvent };
    const [sub] = await db
      .select()
      .from(webhookSubscriptionsTable)
      .where(eq(webhookSubscriptionsTable.id, payload.subscriptionId));
    if (!sub || sub.deletedAt || !sub.active) {
      await db
        .update(outboxTable)
        .set({ status: "failed", lastError: "subscription_inactive" })
        .where(eq(outboxTable.id, row.id));
      result.failed++;
      continue;
    }
    const attempt = await attemptDelivery(sub, payload.event, options, now);
    await db.insert(webhookDeliveriesTable).values({
      subscriptionId: sub.id,
      eventId: payload.event.id,
      attempt: row.attempts,
      statusCode: attempt.statusCode,
      error: attempt.error,
      durationMs: attempt.durationMs,
      outboxId: row.id,
    });
    const ok = attempt.statusCode !== null && attempt.statusCode >= 200 && attempt.statusCode < 300;
    if (ok) {
      await db.update(outboxTable).set({ status: "sent", sentAt: now, lastError: null }).where(eq(outboxTable.id, row.id));
      if (sub.failingSince) {
        await db.update(webhookSubscriptionsTable).set({ failingSince: null }).where(eq(webhookSubscriptionsTable.id, sub.id));
      }
      result.sent++;
      continue;
    }
    const lastError = attempt.error ?? `http_${attempt.statusCode}`;
    const gone = attempt.statusCode === 410;
    const failingSince = sub.failingSince ?? now;
    const disable: "gone" | "failing" | null = gone
      ? "gone"
      : now.getTime() - failingSince.getTime() >= DISABLE_AFTER_FAILING_MS
        ? "failing"
        : null;
    await db
      .update(webhookSubscriptionsTable)
      .set({ failingSince, ...(disable ? { active: false, disabledReason: disable } : {}) })
      .where(eq(webhookSubscriptionsTable.id, sub.id));
    if (disable) logger.warn({ subscriptionId: sub.id, reason: disable }, "webhook subscription disabled");
    if (!disable && row.attempts < MAX_ATTEMPTS) {
      await db
        .update(outboxTable)
        .set({ status: "pending", lastError, nextAttemptAt: new Date(now.getTime() + backoffMs(row.attempts)) })
        .where(eq(outboxTable.id, row.id));
      result.retried++;
    } else {
      await db.update(outboxTable).set({ status: "failed", lastError }).where(eq(outboxTable.id, row.id));
      result.failed++;
    }
  }
  if (claimed.length > 0 || result.requeued > 0) logger.info({ ...result }, "webhook batch");
  return result;
}
