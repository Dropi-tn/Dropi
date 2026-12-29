import type { Order } from "@workspace/db";
import { amountDueMillimes, pickupFeeMillimes } from "./amounts";
import { MAX_DELIVERY_ATTEMPTS } from "./transitions";

// The API shape of an order (`Order` in openapi.yaml), shared by booking (#147) and
// the order reads (#148). Ids are strings; the slot id stays exact as a string.

type Extra = {
  pickupZoneCode: string;
  deliveryZoneCode: string;
  slot: { id: number; startsAt: Date; endsAt: Date } | null;
};

export function toOrderView(order: Order, extra: Extra) {
  return {
    id: order.id,
    publicCode: order.publicCode,
    status: order.status,
    version: order.version,
    pickupZoneCode: extra.pickupZoneCode,
    deliveryZoneCode: extra.deliveryZoneCode,
    pickup: order.pickup,
    delivery: order.dropoff,
    slot: extra.slot ? { id: String(extra.slot.id), startsAt: extra.slot.startsAt, endsAt: extra.slot.endsAt } : null,
    size: order.size,
    weightBracket: order.weightBracket,
    priceMillimes: order.priceMillimes,
    codMillimes: order.codMillimes,
    payer: order.payer,
    amountDueMillimes: amountDueMillimes(order),
    pickupFeeMillimes: pickupFeeMillimes(order),
    deliveryAttempts: order.deliveryAttempts,
    maxDeliveryAttempts: MAX_DELIVERY_ATTEMPTS,
    returnFeeMillimes: order.returnFeeMillimes,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}
