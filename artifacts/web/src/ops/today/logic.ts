import type { Me, OpsOrder, OpsSlot, OrderCash } from "@workspace/api-client-react";
import { ltr } from "@workspace/i18n";
import { cashState } from "../cash/logic";

// Pure helpers of the console's "Today" page and layout, unit-tested in logic.test.ts.
// Counts only: amounts are always the API's (never summed here).

/** The order counts of a pickup day, by what ops has to do next. */
export type OrderSummary = {
  /** Booked, no courier yet. */
  waiting: number;
  /** A courier is assigned, the parcel is not picked up yet. */
  assigned: number;
  /** Picked up or in transit. */
  onTheRoad: number;
  /** A delivery attempt failed: retry or return. */
  failed: number;
  delivered: number;
  total: number;
};

export function summarizeOrders(orders: readonly Pick<OpsOrder, "status">[]): OrderSummary {
  const s: OrderSummary = { waiting: 0, assigned: 0, onTheRoad: 0, failed: 0, delivered: 0, total: orders.length };
  for (const { status } of orders) {
    if (status === "booked") s.waiting++;
    else if (status === "assigned") s.assigned++;
    else if (status === "picked_up" || status === "in_transit") s.onTheRoad++;
    else if (status === "failed_attempt") s.failed++;
    else if (status === "delivered") s.delivered++;
  }
  return s;
}

/** One delivery zone of the day on the city board (#669). */
export type ZoneLoad = { code: string; parcels: number; failed: number };

/**
 * The day's parcels by delivery zone, the busiest first (then by code), at most `limit` zones.
 * Cancelled orders don't count; a failed attempt counts as a parcel and as a missed delivery.
 */
export function zoneLoads(orders: readonly Pick<OpsOrder, "status" | "deliveryZoneCode">[], limit = 8): ZoneLoad[] {
  const byZone = new Map<string, ZoneLoad>();
  for (const { status, deliveryZoneCode: code } of orders) {
    if (status === "cancelled") continue;
    const zone = byZone.get(code) ?? { code, parcels: 0, failed: 0 };
    zone.parcels++;
    if (status === "failed_attempt") zone.failed++;
    byZone.set(code, zone);
  }
  return [...byZone.values()]
    .sort((a, b) => b.parcels - a.parcels || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
    .slice(0, limit);
}

const startOf = (o: Pick<OpsOrder, "slot" | "createdAt">) => o.slot?.startsAt ?? o.createdAt;

/** Booked orders still without a courier, the earliest pickup first (then the oldest booking). */
export function waitingForCourier<T extends Pick<OpsOrder, "status" | "slot" | "createdAt" | "id">>(
  orders: readonly T[],
  limit = 5,
): T[] {
  return orders
    .filter((o) => o.status === "booked")
    .sort((a, b) => startOf(a).localeCompare(startOf(b)) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .slice(0, limit);
}

/** How full a day's pickup slots are. Closed slots offer no place, but their bookings count. */
export type SlotUsage = { booked: number; capacity: number; slots: number; full: number; closed: number };

export function slotUsage(slots: readonly Pick<OpsSlot, "booked" | "capacity" | "closed" | "full">[]): SlotUsage {
  const u: SlotUsage = { booked: 0, capacity: 0, slots: slots.length, full: 0, closed: 0 };
  for (const s of slots) {
    u.booked += s.booked;
    if (s.closed) u.closed++;
    else {
      u.capacity += s.capacity;
      if (s.full) u.full++;
    }
  }
  return u;
}

/** Share of the open places already booked, 0-100 (rounded down), null without capacity. */
export const usagePercent = (u: Pick<SlotUsage, "booked" | "capacity">): number | null =>
  u.capacity > 0 ? Math.min(100, Math.floor((u.booked * 100) / u.capacity)) : null;

/** Cash-on-delivery orders of the day whose handed-over cash is not recorded yet. */
export const cashToRecord = (items: readonly { order: Pick<OrderCash, "cashCollectedMillimes" | "remittedAt"> }[]): number =>
  items.filter((i) => cashState(i.order) === "to_record").length;

/** A phone number shown like the API masks contacts: country code and the last 3 digits. */
export function maskPhone(e164: string): string {
  const digits = e164.replace(/\D/g, "");
  if (digits.length < 6) return "•••";
  const country = e164.startsWith("+216") ? "+216" : `+${digits.slice(0, Math.max(1, digits.length - 9))}`;
  return `${country} •• ••• ${digits.slice(-3)}`;
}

/** Who is signed in, for the console's sidebar: the name, else the masked phone, else null. */
export function staffIdentity(me: Pick<Me, "name" | "phoneE164">): string | null {
  const name = me.name?.trim();
  if (name) return name;
  // Digits only: isolated left-to-right so the groups keep their order in Arabic (review #530).
  return me.phoneE164 ? ltr(maskPhone(me.phoneE164)) : null;
}

/** Whether a nav item is the current page: "/" exactly, others also for their sub-pages. */
export function isCurrentPath(location: string, href: string): boolean {
  const path = location.split(/[?#]/)[0]!.replace(/\/+$/, "") || "/";
  if (href === "/") return path === "/";
  return path === href || path.startsWith(`${href}/`);
}

export const ORDERS_PAGE = 100; // the API's maximum page size
export const MAX_ORDER_PAGES = 10; // counts cover at most 1 000 orders a day (far above the pilot)

/**
 * Follows a cursor-paginated list for at most `maxPages` pages. `truncated` says the list
 * went on, so the page can say its counts are partial instead of silently undercounting.
 */
export async function collectPages<T>(
  fetchPage: (cursor: string | undefined) => Promise<{ items: T[]; nextCursor?: string | null }>,
  maxPages = MAX_ORDER_PAGES,
): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = await fetchPage(cursor);
    items.push(...result.items);
    if (!result.nextCursor) return { items, truncated: false };
    cursor = result.nextCursor;
  }
  return { items, truncated: true };
}
