import type { Order } from "@workspace/db";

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
