import type { OrderStatus } from "@workspace/db";

// The order lifecycle (#143, epic #12) in one place: which role may move an order
// from one status to another. Pure data, so it is unit-tested exhaustively and read
// by every caller (customer cancel, ops actions #158, courier app, jobs).
//
//   booked → assigned → picked_up → in_transit → delivered
//                                       ↘ failed_attempt → in_transit (retry, at most 3 attempts in all, #468) | returned
//   booked | assigned → cancelled (before pickup);  assigned → booked (unassign)
//
// `delivered`, `returned` and `cancelled` are final. Who the actor is relative to the
// order (the customer who owns it, the courier it is assigned to) is checked by
// applyTransition(), not here.

/** The role an actor uses for a transition; `system` is a job (no user). */
export type TransitionRole = "customer" | "courier" | "ops" | "admin" | "system";

const STAFF = ["ops", "admin"] as const satisfies readonly TransitionRole[];
const FIELD = ["courier", "ops", "admin"] as const satisfies readonly TransitionRole[];

export const TRANSITIONS: Readonly<Record<OrderStatus, Partial<Record<OrderStatus, readonly TransitionRole[]>>>> = {
  booked: { assigned: STAFF, cancelled: ["customer", ...STAFF] },
  assigned: { picked_up: FIELD, booked: STAFF, cancelled: ["customer", ...STAFF] },
  picked_up: { in_transit: FIELD },
  in_transit: { delivered: FIELD, failed_attempt: FIELD },
  failed_attempt: { in_transit: FIELD, returned: FIELD },
  delivered: {},
  returned: {},
  cancelled: {},
};

export const FINAL_STATUSES: readonly OrderStatus[] = ["delivered", "returned", "cancelled"];

/**
 * Delivery attempts per order (#468, decision #461). Each `failed_attempt` counts one;
 * after the last one, `failed_attempt → in_transit` is refused (409 `attempts_exhausted`)
 * and only `returned` is left. Ops may return earlier, after any failed attempt.
 */
export const MAX_DELIVERY_ATTEMPTS = 3;

/** True when an order with this many failed attempts may go out for another one. */
export const canRetryDelivery = (deliveryAttempts: number): boolean => deliveryAttempts < MAX_DELIVERY_ATTEMPTS;

/**
 * The return fee (#468): `percent` of the delivery price, rounded UP to the next 500
 * millimes (0.5 TND, the usual price step in Tunisia). 7 TND at 50% gives 3.5 TND,
 * 13 TND gives 6.5 TND, 7.5 TND gives 4 TND. Integer arithmetic only.
 */
export function returnFeeMillimes(priceMillimes: number, percent: number): number {
  const step = 500;
  return Math.ceil((priceMillimes * percent) / (100 * step)) * step;
}

/** True when `role` may move an order from `from` to `to`. */
export function canTransition(from: OrderStatus, to: OrderStatus, role: TransitionRole): boolean {
  return TRANSITIONS[from]?.[to]?.includes(role) ?? false;
}

/** Statuses `role` may move an order to from `from` (for UIs: which buttons to show). */
export function nextStatuses(from: OrderStatus, role: TransitionRole): OrderStatus[] {
  return (Object.entries(TRANSITIONS[from] ?? {}) as [OrderStatus, readonly TransitionRole[]][])
    .filter(([, roles]) => roles.includes(role))
    .map(([to]) => to);
}
