import type { CourierJob, CourierJobList } from "@workspace/api-client-react";

export const job = (over: Partial<CourierJob> = {}): CourierJob => ({
  id: "o1",
  publicCode: "DRP-7K2Q",
  status: "assigned",
  version: 1,
  pickup: {
    governorate: "Tunis",
    delegation: "La Marsa",
    area: null,
    landmark: "Near the mosque",
    street: null,
    lat: null,
    lng: null,
    recipientName: "Amel",
    recipientPhoneE164: "+21620123456",
  },
  delivery: {
    governorate: "Ariana",
    delegation: null,
    area: "Ennasr",
    landmark: "Pharmacy corner",
    street: "Rue 10",
    lat: null,
    lng: null,
    recipientName: "Karim",
    recipientPhoneE164: "+21698765432",
  },
  slot: { id: "s1", startsAt: "2026-12-12T08:00:00Z", endsAt: "2026-12-12T10:00:00Z" },
  size: "small",
  weightBracket: "w2",
  codMillimes: 0,
  payer: "sender",
  collectAtPickupMillimes: 7000,
  collectAtDeliveryMillimes: 0,
  pickupFeeCollectedAt: null,
  needsDeliveryCode: false,
  deliveryAttempts: 0,
  maxDeliveryAttempts: 3,
  collectAtReturnMillimes: 0,
  ...over,
});

export const list = (items: CourierJob[] = [job()]): CourierJobList => ({
  shift: { id: "sh1", startedAt: "2026-12-12T07:30:00Z", endedAt: null },
  items,
});
