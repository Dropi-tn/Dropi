import { createHash, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { and, asc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import {
  couriersTable,
  db,
  orderEventsTable,
  ordersTable,
  slotsTable,
  trackingTokensTable,
  zonesTable,
  type Order,
  type OrderStatus,
} from "@workspace/db";
import { ApiHttpError } from "../api-error";
import { recordAuditEvent } from "../audit";
import { logger } from "../logger";
import { amountDueMillimes } from "../orders/amounts";
import { maskName } from "../privacy/mask";
import { MAX_DELIVERY_ATTEMPTS } from "../orders/transitions";

// Recipient tracking links and delivery codes (#103, tables from #102).
//
// Plain tokens and codes are never stored: the SMS sender (#164) calls
// issueTrackingToken() / issueDeliveryCode() right before sending and puts the
// returned value only in the message. The database keeps a SHA-256 of the token
// (128 random bits, so a digest is enough) and a salted scrypt hash of the short code.

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

/** 128 bits of randomness per token (#103). */
export const TRACKING_TOKEN_BYTES = 16;
/** A link keeps working this long after the order's final status. */
export const TRACKING_TTL_DAYS = 7;
/** Wrong delivery codes allowed per order before the code is locked (the next try answers 429). */
export const DELIVERY_CODE_MAX_ATTEMPTS = 5;
export const DELIVERY_CODE_DIGITS = 6;

type Executor = Pick<typeof db, "insert" | "update" | "select">;

/** A new random link token (base64url, 22 characters). */
export function newTrackingToken(): string {
  return randomBytes(TRACKING_TOKEN_BYTES).toString("base64url");
}

export function hashTrackingToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Store a new token for the order and return it (to put in the SMS, nowhere else). */
export async function issueTrackingToken(executor: Executor, orderId: string): Promise<string> {
  const token = newTrackingToken();
  await executor.insert(trackingTokensTable).values({ tokenHash: hashTrackingToken(token), orderId });
  return token;
}

/** Start the expiry clock of the order's live tokens (called when it reaches a final status). */
export async function expireTrackingTokens(executor: Executor, orderId: string, now = new Date()): Promise<void> {
  const expiresAt = new Date(now.getTime() + TRACKING_TTL_DAYS * 24 * 60 * 60 * 1000);
  await executor
    .update(trackingTokensTable)
    .set({ expiresAt })
    .where(and(eq(trackingTokensTable.orderId, orderId), isNull(trackingTokensTable.expiresAt)));
}

/** The order behind a token, or null when the token is malformed, unknown or expired. */
export async function findTrackedOrder(token: string, now = new Date()): Promise<Order | null> {
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
  const rows = await db
    .select({ order: ordersTable })
    .from(trackingTokensTable)
    .innerJoin(ordersTable, eq(ordersTable.id, trackingTokensTable.orderId))
    .where(
      and(
        eq(trackingTokensTable.tokenHash, hashTrackingToken(token)),
        or(isNull(trackingTokensTable.expiresAt), gt(trackingTokensTable.expiresAt, now)),
      ),
    )
    .limit(1);
  return rows[0]?.order ?? null;
}

/**
 * What a recipient sees (#103, #161): no phones, addresses, actors or reasons. Names
 * only as the courier's first name while they carry the parcel, and the recipient's
 * initials (to recognise their own parcel), never a full name.
 */
export type TrackedParcel = {
  publicCode: string;
  status: OrderStatus;
  courierFirstName: string | null;
  recipientInitials: string;
  pickupZoneCode: string;
  deliveryZoneCode: string;
  slot: { id: string; startsAt: string; endsAt: string } | null;
  deliveryAttempts: number;
  maxDeliveryAttempts: number;
  timeline: { status: OrderStatus; at: string }[];
  amountDueMillimes: number;
  updatedAt: string;
};

/** Statuses in which a courier is on the job: the recipient may see their first name. */
const COURIER_SHOWN: readonly OrderStatus[] = ["assigned", "picked_up", "in_transit", "failed_attempt"];

/** "Amine Ben Salah" → "Amine". */
export const firstNameOf = (name: string): string | null => name.trim().split(/\s+/)[0] || null;

/** The public view of the parcel behind a token; 404 when there is none. */
export async function trackParcel(token: string, now = new Date()): Promise<TrackedParcel> {
  const order = await findTrackedOrder(token, now);
  if (!order) throw new ApiHttpError(404, "not_found", "Not found.");
  const courierShown = order.courierId !== null && COURIER_SHOWN.includes(order.status);
  const [zones, slots, events, couriers] = await Promise.all([
    db
      .select({ id: zonesTable.id, code: zonesTable.code })
      .from(zonesTable)
      .where(inArray(zonesTable.id, [order.pickupZoneId, order.dropoffZoneId])),
    order.slotId === null
      ? Promise.resolve([])
      : db
          .select({ id: slotsTable.id, startsAt: slotsTable.startsAt, endsAt: slotsTable.endsAt })
          .from(slotsTable)
          .where(eq(slotsTable.id, order.slotId)),
    db
      .select({ status: orderEventsTable.toStatus, at: orderEventsTable.at })
      .from(orderEventsTable)
      .where(eq(orderEventsTable.orderId, order.id))
      .orderBy(asc(orderEventsTable.seq)),
    courierShown
      ? db.select({ name: couriersTable.name }).from(couriersTable).where(eq(couriersTable.id, order.courierId!))
      : Promise.resolve([]),
  ]);
  const code = (id: string) => zones.find((z) => z.id === id)?.code ?? "";
  const slot = slots[0];
  return {
    publicCode: order.publicCode,
    status: order.status,
    courierFirstName: couriers[0] ? firstNameOf(couriers[0].name) : null,
    recipientInitials: maskName(order.dropoff.recipientName),
    pickupZoneCode: code(order.pickupZoneId),
    deliveryZoneCode: code(order.dropoffZoneId),
    slot: slot ? { id: String(slot.id), startsAt: slot.startsAt.toISOString(), endsAt: slot.endsAt.toISOString() } : null,
    deliveryAttempts: order.deliveryAttempts,
    maxDeliveryAttempts: MAX_DELIVERY_ATTEMPTS,
    timeline: events.map((e) => ({ status: e.status as OrderStatus, at: e.at.toISOString() })),
    // One amount for the recipient, never split into delivery and goods (ADR 0025).
    amountDueMillimes: amountDueMillimes(order),
    updatedAt: order.updatedAt.toISOString(),
  };
}

/** A new random numeric delivery code, e.g. "042917". */
export function newDeliveryCode(): string {
  return String(randomInt(0, 10 ** DELIVERY_CODE_DIGITS)).padStart(DELIVERY_CODE_DIGITS, "0");
}

/** "scrypt:<salt>:<hash>" (base64url); a fresh salt per code. */
export async function hashDeliveryCode(code: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(code, salt, 32);
  return `scrypt:${salt.toString("base64url")}:${hash.toString("base64url")}`;
}

export async function verifyDeliveryCodeHash(code: string, stored: string): Promise<boolean> {
  const [scheme, salt, hash] = stored.split(":");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const actual = await scrypt(code, Buffer.from(salt, "base64url"), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Set a new delivery code for the order (resets attempts and lock) and return it for the SMS. */
export async function issueDeliveryCode(executor: Executor, orderId: string): Promise<string> {
  const code = newDeliveryCode();
  await executor
    .update(ordersTable)
    .set({ deliveryCodeHash: await hashDeliveryCode(code), deliveryCodeAttempts: 0, deliveryCodeLockedAt: null })
    .where(eq(ordersTable.id, orderId));
  return code;
}

export type DeliveryCodeResult = { ok: true } | { ok: false; attemptsLeft: number };

/**
 * Check a code typed at the door. Wrong codes are counted on the order; the
 * DELIVERY_CODE_MAX_ATTEMPTS-th wrong one locks it (audited, ERROR log for the ops
 * alert), and any try on a locked code answers 429 `rate_limited`
 * (`details.reason = delivery_code_locked`) until ops issues a new code.
 */
export async function checkDeliveryCode(
  orderId: string,
  code: string,
  actor: { userId: string | null; role: string },
  now = new Date(),
): Promise<DeliveryCodeResult> {
  const candidate = /^\d{6}$/.test(code) ? code : null;
  const result = await db.transaction(async (tx) => {
    const [order] = await tx
      .select({
        hash: ordersTable.deliveryCodeHash,
        attempts: ordersTable.deliveryCodeAttempts,
        lockedAt: ordersTable.deliveryCodeLockedAt,
      })
      .from(ordersTable)
      .where(eq(ordersTable.id, orderId))
      .for("update");
    if (!order || !order.hash) return { kind: "missing" as const };
    if (order.lockedAt) return { kind: "locked" as const };
    if (candidate !== null && (await verifyDeliveryCodeHash(candidate, order.hash))) {
      await tx.update(ordersTable).set({ deliveryCodeAttempts: 0 }).where(eq(ordersTable.id, orderId));
      return { kind: "ok" as const };
    }
    const attempts = order.attempts + 1;
    const lock = attempts >= DELIVERY_CODE_MAX_ATTEMPTS;
    await tx
      .update(ordersTable)
      .set({ deliveryCodeAttempts: attempts, ...(lock ? { deliveryCodeLockedAt: now } : {}) })
      .where(eq(ordersTable.id, orderId));
    if (lock) {
      await recordAuditEvent(tx, {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "order.delivery_code_locked",
        entityType: "order",
        entityId: orderId,
        summary: { attempts },
      });
    }
    return { kind: "wrong" as const, attemptsLeft: Math.max(0, DELIVERY_CODE_MAX_ATTEMPTS - attempts), lock };
  });

  switch (result.kind) {
    case "ok":
      return { ok: true };
    case "missing":
      throw new ApiHttpError(404, "not_found", "Not found.");
    case "locked":
      throw new ApiHttpError(429, "rate_limited", "Too many wrong codes. Ask support for a new code.", {
        reason: "delivery_code_locked",
      });
    case "wrong":
      // Ops alert: the log-based alert policy (#61) fires on ERROR. Never log the code.
      if (result.lock) logger.error({ orderId, event: "delivery_code_locked" }, "delivery code locked after wrong attempts");
      return { ok: false, attemptsLeft: result.attemptsLeft };
  }
}
