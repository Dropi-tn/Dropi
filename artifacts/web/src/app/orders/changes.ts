import type { Order, Slot } from "@workspace/api-client-react";
import type { MessageId } from "../messages";
import { isFinal } from "./status";

// What the customer may still change on an order (#154), and why not. A hint for the
// screen only: the API checks the same rules again (#153, lib/orders/customer-changes.ts).

export type OrderChanges = {
  cancel: boolean;
  reschedule: boolean;
  /** Last moment to change the order; null for an order without a slot (no cutoff). */
  deadline: Date | null;
  /** Why an action is disabled; null when both are possible. */
  reason: MessageId | null;
};

/** Null once the order is final: there is nothing left to change or explain. */
export function orderChanges(
  order: Pick<Order, "status" | "slot">,
  cutoffMinutes: number,
  now: number,
  /** The server already answered `cutoff_passed` for this slot, whatever this device's clock says. */
  refusedByServer = false,
): OrderChanges | null {
  if (isFinal(order.status)) return null;
  const deadline = order.slot ? new Date(new Date(order.slot.startsAt).getTime() - cutoffMinutes * 60_000) : null;
  if (order.status !== "booked" && order.status !== "assigned") {
    return { cancel: false, reschedule: false, deadline, reason: "orderChange.pickedUp" };
  }
  if (deadline && (refusedByServer || now > deadline.getTime())) {
    return { cancel: false, reschedule: false, deadline, reason: "orderChange.tooLate" };
  }
  if (order.status === "assigned") return { cancel: true, reschedule: false, deadline, reason: "orderChange.assigned" };
  return { cancel: true, reschedule: true, deadline, reason: null };
}

/** Why a slot can't be the new one (besides being full); null when it can. */
export function slotRefusal(
  slot: Pick<Slot, "id" | "startsAt">,
  currentSlotId: string | undefined,
  cutoffMinutes: number,
  now: number,
): MessageId | null {
  if (slot.id === currentSlotId) return "orderChange.slotIsCurrent";
  // The API wants a slot that starts after the cutoff too (`slot_too_soon`).
  return new Date(slot.startsAt).getTime() <= now + cutoffMinutes * 60_000 ? "orderChange.slotTooSoon" : null;
}
