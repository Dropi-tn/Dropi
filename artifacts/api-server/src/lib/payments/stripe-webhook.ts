import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, paymentEventsTable, paymentsTable, type Payment } from "@workspace/db";
import { recordAuditEvent } from "../audit";

// Stripe webhook events (#111, ADR 0009): signature verification, replay protection
// and an amount re-check, for the webhook route (#207) to call before any effect.
//
// The check is Stripe's documented `Stripe-Signature` scheme (the same one as the
// SDK's `webhooks.constructEvent`), done with node:crypto so that it needs no Stripe
// SDK or key (the SDK arrives with #205):
//   header `t=<unix seconds>,v1=<hex>[,v1=<hex>…]`,
//   v1 = HMAC-SHA256(endpoint secret, `${t}.${raw body}`), compared in constant time,
//   and `t` at most 5 minutes from now.
// It must see the **raw** body bytes: in the Cloud Function, `req.rawBody`; locally, a
// raw parser mounted before `express.json()`.

/** Stripe's default tolerance, in seconds. */
export const STRIPE_SIGNATURE_TOLERANCE_S = 300;

export type StripeWebhookFailure =
  "missing_signature" | "malformed_signature" | "bad_signature" | "stale_timestamp" | "bad_payload";

/** A refused event. The route answers 400 (Stripe retries on errors, and logs this one); never log the body. */
export class StripeWebhookError extends Error {
  constructor(readonly reason: StripeWebhookFailure) {
    super(`Stripe webhook refused: ${reason}`);
    this.name = "StripeWebhookError";
  }
}

export interface StripeEvent {
  id: string;
  type: string;
  created: number;
  livemode: boolean;
  data: { object: Record<string, unknown> };
}

const EVENT_ID = /^evt_[A-Za-z0-9_]{1,250}$/;
const EVENT_TYPE = /^[a-z0-9_.]{1,100}$/;
const HEX_SHA256 = /^[0-9a-f]{64}$/;

function parseHeader(header: string): { timestamp: number; signatures: Buffer[] } {
  let timestamp: number | undefined;
  const signatures: Buffer[] = [];
  for (const part of header.split(",")) {
    const at = part.indexOf("=");
    if (at < 1) throw new StripeWebhookError("malformed_signature");
    const key = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (key === "t") {
      if (!/^\d{1,12}$/.test(value) || timestamp !== undefined) throw new StripeWebhookError("malformed_signature");
      timestamp = Number(value);
    } else if (key === "v1" && HEX_SHA256.test(value)) {
      signatures.push(Buffer.from(value, "hex"));
    }
    // v0 (test-only scheme) and unknown keys are ignored, as Stripe's libraries do.
  }
  if (timestamp === undefined || signatures.length === 0) throw new StripeWebhookError("malformed_signature");
  return { timestamp, signatures };
}

/**
 * Verify a webhook request and return its event. `secrets` holds the endpoint's
 * signing secrets (`whsec_…`; two during a rotation). Throws StripeWebhookError.
 */
export function verifyStripeEvent(
  rawBody: Buffer | string,
  header: string | undefined,
  secrets: readonly string[],
  nowMs: number = Date.now(),
): StripeEvent {
  if (!header) throw new StripeWebhookError("missing_signature");
  const usable = secrets.filter((s) => s.length > 0);
  if (usable.length === 0) throw new Error("No Stripe webhook secret configured");
  const { timestamp, signatures } = parseHeader(header);
  const body = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody;
  const signed = Buffer.concat([Buffer.from(`${timestamp}.`, "utf8"), body]);
  const valid = usable.some((secret) => {
    const expected = createHmac("sha256", secret).update(signed).digest();
    return signatures.some((s) => s.length === expected.length && timingSafeEqual(s, expected));
  });
  if (!valid) throw new StripeWebhookError("bad_signature");
  if (Math.abs(nowMs / 1000 - timestamp) > STRIPE_SIGNATURE_TOLERANCE_S) throw new StripeWebhookError("stale_timestamp");

  let event: unknown;
  try {
    event = JSON.parse(body.toString("utf8"));
  } catch {
    throw new StripeWebhookError("bad_payload");
  }
  const e = event as Partial<StripeEvent> | null;
  const object = e?.data?.object;
  if (
    typeof e?.id !== "string" ||
    !EVENT_ID.test(e.id) ||
    typeof e.type !== "string" ||
    !EVENT_TYPE.test(e.type) ||
    typeof e.created !== "number" ||
    typeof object !== "object" ||
    object === null ||
    Array.isArray(object)
  ) {
    throw new StripeWebhookError("bad_payload");
  }
  return { id: e.id, type: e.type, created: e.created, livemode: e.livemode === true, data: { object } };
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const int = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : undefined);

/** The PaymentIntent id an event is about (`pi_…`), from the object or its `payment_intent`. */
export function paymentIntentIdOf(event: StripeEvent): string | undefined {
  const o = event.data.object;
  const id = o.object === "payment_intent" ? str(o.id) : str(o.payment_intent);
  return id && /^pi_[A-Za-z0-9_]{1,250}$/.test(id) ? id : undefined;
}

/**
 * The amount and currency the event says was charged, when it says one: a
 * PaymentIntent's `amount` or a charge's `amount` (refunds and disputes carry
 * their own amounts and are not compared).
 */
function chargedAmount(event: StripeEvent): { amountMinor: number; currency: string } | undefined {
  const o = event.data.object;
  if (o.object !== "payment_intent" && o.object !== "charge") return undefined;
  const amountMinor = int(o.amount);
  const currency = str(o.currency);
  return amountMinor === undefined || currency === undefined ? undefined : { amountMinor, currency: currency.toUpperCase() };
}

/**
 * What is stored in `payment_events.payload`: an allow-list of the object's
 * non-personal fields. Stripe objects can carry billing names, emails and
 * addresses; those are never stored (and payloads are never logged).
 */
export function minimalPayload(event: StripeEvent) {
  const o = event.data.object;
  return {
    livemode: event.livemode,
    created: event.created,
    object: {
      object: str(o.object),
      id: str(o.id),
      status: str(o.status),
      amount: int(o.amount),
      amount_received: int(o.amount_received),
      amount_refunded: int(o.amount_refunded),
      currency: str(o.currency),
      payment_intent: str(o.payment_intent),
      failure_code: str(o.failure_code) ?? str((o.last_payment_error as Record<string, unknown> | undefined)?.code),
      created: int(o.created),
    },
  };
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type IngestResult =
  /** The event id was already stored: nothing done again (Stripe retries, replays). */
  | { outcome: "duplicate" }
  /** The charged amount or currency differs from our payment: flagged in the audit log, no effect. */
  | { outcome: "amount_mismatch"; paymentId: string }
  /** Stored and handed to `effect`. `payment` is null when no payment of ours matches. */
  | { outcome: "accepted"; paymentId: string | null };

/**
 * Store a **verified** event once and run its effect in the same transaction, so a
 * replayed or retried event id has no second effect, and an effect never happens
 * without its stored event. The payment row is locked for the effect. A charged
 * amount or currency that differs from our payment is flagged (audit
 * `payment.amount_mismatch`) and never reaches `effect`.
 */
export async function ingestStripeEvent(
  event: StripeEvent,
  effect: (tx: Tx, payment: Payment | null) => Promise<void>,
): Promise<IngestResult> {
  return db.transaction(async (tx) => {
    const [stored] = await tx
      .insert(paymentEventsTable)
      .values({ provider: "stripe", providerEventId: event.id, type: event.type, payload: minimalPayload(event) })
      .onConflictDoNothing({ target: [paymentEventsTable.provider, paymentEventsTable.providerEventId] })
      .returning({ id: paymentEventsTable.id });
    if (!stored) return { outcome: "duplicate" } as const;

    const intentId = paymentIntentIdOf(event);
    const [payment] = intentId
      ? await tx
          .select()
          .from(paymentsTable)
          .where(and(eq(paymentsTable.provider, "stripe"), eq(paymentsTable.providerRef, intentId)))
          .for("update")
      : [];
    const done = (paymentId: string | null) =>
      tx
        .update(paymentEventsTable)
        .set({ paymentId, processedAt: sql`now()` })
        .where(eq(paymentEventsTable.id, stored.id));

    const charged = payment ? chargedAmount(event) : undefined;
    if (payment && charged && (charged.amountMinor !== payment.amountMinor || charged.currency !== payment.currency)) {
      await recordAuditEvent(tx, {
        actorId: null,
        actorRole: "system",
        action: "payment.amount_mismatch",
        entityType: "payment",
        entityId: payment.id,
        summary: {
          eventId: event.id,
          eventType: event.type,
          expectedMinor: payment.amountMinor,
          expectedCurrency: payment.currency,
          chargedMinor: charged.amountMinor,
          chargedCurrency: charged.currency,
        },
      });
      await done(payment.id);
      return { outcome: "amount_mismatch", paymentId: payment.id } as const;
    }

    await effect(tx, payment ?? null);
    await done(payment?.id ?? null);
    return { outcome: "accepted", paymentId: payment?.id ?? null } as const;
  });
}
