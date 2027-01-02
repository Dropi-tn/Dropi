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

/** One line of the "what happens next" card (#544). Amounts are server amounts, never computed here. */
export type NextLine = { id: MessageId; amountMillimes?: number; withSlot?: true };
export type NextStep = { title: MessageId; titleValues?: { n: number; max: number }; lines: NextLine[] };

type NextInput = {
  status: OrderStatus;
  slot: unknown;
  pickupFeeMillimes: number;
  amountDueMillimes: number;
  returnFeeMillimes: number | null;
  deliveryAttempts: number;
  maxDeliveryAttempts: number;
};

/** What happens next and what the sender has to do, for each status (#544). */
export function nextStep(o: NextInput): NextStep {
  switch (o.status) {
    case "booked":
    case "assigned": {
      const lines: NextLine[] = [];
      if (o.slot) lines.push({ id: "next.pickup.slot", withSlot: true });
      if (o.pickupFeeMillimes > 0) lines.push({ id: "next.pickup.pay", amountMillimes: o.pickupFeeMillimes });
      lines.push({ id: "next.pickup.share" });
      return { title: o.status === "booked" ? "next.booked.title" : "next.assigned.title", lines };
    }
    case "picked_up":
    case "in_transit":
      return {
        title: "next.onTheWay.title",
        lines: [
          o.amountDueMillimes > 0
            ? { id: "next.recipientPays", amountMillimes: o.amountDueMillimes }
            : { id: "next.recipientPaysNothing" },
        ],
      };
    case "failed_attempt":
      return {
        title: "next.failed.title",
        titleValues: { n: o.deliveryAttempts, max: o.maxDeliveryAttempts },
        lines: [
          { id: o.deliveryAttempts < o.maxDeliveryAttempts ? "next.failed.retry" : "next.failed.last" },
          { id: "next.failed.fee" },
        ],
      };
    case "returned":
      return {
        title: "next.returned.title",
        lines: o.returnFeeMillimes ? [{ id: "next.returned.pay", amountMillimes: o.returnFeeMillimes }] : [],
      };
    case "delivered":
      return { title: "next.delivered.title", lines: [] };
    case "cancelled":
      return { title: "next.cancelled.title", lines: [{ id: "next.cancelled.body" }] };
  }
}
