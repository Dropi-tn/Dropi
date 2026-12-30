import type { Order } from "@workspace/db";
import { returnFeeMillimes } from "./transitions";

// Who pays what, and when (ADR 0025, #464). Pure functions of the order row, so every
// view (customer, tracking, courier, ops, cash) shows the same amounts.
//
// - `payer = sender`: the courier collects the delivery price from the sender at pickup.
// - `payer = recipient`: the recipient pays the delivery price at delivery.
// - The goods value (`cod_millimes`, cash on delivery) is always paid at delivery.
// The recipient sees ONE amount: goods value plus the delivery price when they pay it.
// Orders booked before the payer choice (`legacyFeeRule`, #465) collect nothing at pickup:
// the fee is deducted from the delivery cash, as before ADR 0025.

type Amounts = Pick<Order, "payer" | "priceMillimes" | "codMillimes" | "feeCollectedAt">;

/** What the courier collects from the sender at pickup. */
export const pickupFeeMillimes = (o: Pick<Order, "payer" | "priceMillimes" | "legacyFeeRule">): number =>
  o.payer === "sender" && !o.legacyFeeRule ? o.priceMillimes : 0;

/** What the recipient pays at delivery, as one amount. */
export const amountDueMillimes = (o: Amounts): number => o.codMillimes + (o.payer === "recipient" ? o.priceMillimes : 0);

/**
 * The delivery fee Dropi keeps out of the cash collected at delivery: all of it, unless
 * the sender already paid it at pickup. Older orders (no pickup collection) keep the
 * pre-ADR-0025 rule: the fee is deducted from the cash on delivery.
 */
export const feeFromDeliveryCashMillimes = (o: Pick<Order, "priceMillimes" | "feeCollectedAt">): number =>
  o.feeCollectedAt ? 0 : o.priceMillimes;

/**
 * What the courier collects from the sender when handing a returned parcel back (#468
 * review): the return fee, from an individual sender only (a shop pays it on its
 * statement). The ledger debits the courier's cash for it (`returnFeeEntries`), so the
 * courier must know the amount before the hand-back, not after `returned` is recorded:
 * - `failed_attempt`: the fee recording `returned` would set now (`percent` of the
 *   price, rounded up to 0.5 TND), computed, not stored;
 * - `returned`: the fee that was set;
 * - any other status: 0.
 */
export const collectAtReturnMillimes = (
  o: Pick<Order, "status" | "shopId" | "priceMillimes" | "returnFeeMillimes">,
  percent: number,
): number => {
  if (o.shopId) return 0;
  if (o.status === "returned") return o.returnFeeMillimes ?? 0;
  if (o.status === "failed_attempt") return returnFeeMillimes(o.priceMillimes, percent);
  return 0;
};
