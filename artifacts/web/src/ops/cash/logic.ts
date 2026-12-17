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
