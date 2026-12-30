import type { OrderStatus } from "@workspace/api-client-react";
import type { MessageId } from "../messages";

// Order statuses as the customer sees them (#152): label and chip tone.

/** Screens refresh every 30 s while visible; never in a hidden tab (TanStack pauses it). */
export const POLL_MS = 30_000;

/** Nothing changes after these: no polling. */
export const FINAL_STATUSES: readonly OrderStatus[] = ["delivered", "returned", "cancelled"];

export type StatusTone = "progress" | "done" | "problem" | "closed";

const STATUS: Record<OrderStatus, { id: MessageId; tone: StatusTone }> = {
  booked: { id: "orderStatusBooked", tone: "progress" },
  assigned: { id: "orderStatusAssigned", tone: "progress" },
  picked_up: { id: "orderStatusPickedUp", tone: "progress" },
  in_transit: { id: "orderStatusInTransit", tone: "progress" },
  delivered: { id: "orderStatusDelivered", tone: "done" },
  failed_attempt: { id: "orderStatusFailedAttempt", tone: "problem" },
  returned: { id: "orderStatusReturned", tone: "closed" },
  cancelled: { id: "orderStatusCancelled", tone: "closed" },
};

export const statusMessage = (status: OrderStatus): MessageId => STATUS[status].id;
export const statusTone = (status: OrderStatus): StatusTone => STATUS[status].tone;
export const isFinal = (status: OrderStatus): boolean => FINAL_STATUSES.includes(status);

/** Orders still moving (not final), in the given order (the API lists newest first), at most `limit`. */
export function activeOrders<O extends { status: OrderStatus }>(orders: readonly O[], limit = 3): O[] {
  return orders.filter((o) => !isFinal(o.status)).slice(0, Math.max(0, limit));
}
