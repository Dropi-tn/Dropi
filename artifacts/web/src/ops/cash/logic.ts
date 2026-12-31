import type { CashClose, OrderCash } from "@workspace/api-client-react";
import { parseTnd } from "../grid";

// The console's cash page (#449), on the pilot cash API (#169).

export type CashState = "to_record" | "recorded" | "paid";

/** Where an order is: cash still to record, recorded, or paid to the sender (final). */
export function cashState(order: Pick<OrderCash, "cashCollectedMillimes" | "remittedAt">): CashState {
  if (order.remittedAt) return "paid";
  return order.cashCollectedMillimes === null ? "to_record" : "recorded";
}

/** The API's limit for one collection (10 000 TND). */
export const MAX_COLLECTED_MILLIMES = 10_000_000;

/** An amount typed in dinars ("45", "45,5", "45.500") -> millimes; null if empty or not valid. 0 is allowed. */
export function parseCollected(text: string): number | null {
  const value = parseTnd(text);
  return typeof value === "number" && value <= MAX_COLLECTED_MILLIMES ? value : null;
}

/** A bank transfer or receipt reference, as the API accepts it. */
export const isRemittanceRef = (text: string) => /^[A-Za-z0-9._/-]{1,64}$/.test(text.trim());

/** Reason codes offered for a correction (the API takes any short code). */
export const CORRECTION_REASONS = ["courier_miscounted", "recipient_paid_less", "recipient_paid_more", "entry_error"] as const;

export type CloseState = "open" | "declared" | "confirmed";

/** A courier's daily close (#451): nothing declared yet, declared (waiting for a second count), or confirmed (final). */
export function closeState(close: Pick<CashClose, "confirmed"> | null): CloseState {
  if (!close) return "open";
  return close.confirmed ? "confirmed" : "declared";
}

/** Why a pickup fee is reversed (#607): codes for the audit log, never free text. */
export const PICKUP_FEE_REVERSAL_REASONS = ["recorded_by_mistake", "sender_did_not_pay", "other"] as const;
export type PickupFeeReversalReason = (typeof PICKUP_FEE_REVERSAL_REASONS)[number];

/** The API's 409 reasons for a pickup fee (#464), as console messages. */
export const PICKUP_FEE_ERRORS = {
  recipient_pays: "cash.fee.error.recipient_pays",
  fee_at_delivery: "cash.fee.error.fee_at_delivery",
  not_picked_up: "cash.fee.error.not_picked_up",
  cash_already_recorded: "cash.fee.error.cash_already_recorded",
  no_pickup_fee: "cash.fee.error.no_pickup_fee",
  already_remitted: "cash.fee.error.already_remitted",
} as const;
export const isPickupFeeError = (reason: string | null): reason is keyof typeof PICKUP_FEE_ERRORS =>
  reason !== null && reason in PICKUP_FEE_ERRORS;

/** The pickup fee state of a card (#607): only orders where the sender pays have one. */
export function pickupFeeState(
  order: Pick<OrderCash, "payer" | "pickupFeeMillimes" | "pickupFeeCollectedAt" | "remittedAt">,
): "none" | "missing" | "recorded" | "final" {
  if (order.payer !== "sender" || order.pickupFeeMillimes <= 0) return "none";
  if (order.pickupFeeCollectedAt === null) return order.remittedAt === null ? "missing" : "final";
  return order.remittedAt === null ? "recorded" : "final";
}
