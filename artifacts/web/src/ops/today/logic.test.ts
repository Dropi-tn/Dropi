import { ltr } from "@workspace/i18n";
import type { OpsOrder, OrderStatus } from "@workspace/api-client-react";
import { describe, expect, it } from "vitest";
import {
  zoneLoads,
  cashToRecord,
  isCurrentPath,
  maskPhone,
  slotUsage,
  staffIdentity,
  collectPages,
  summarizeOrders,
  usagePercent,
  waitingForCourier,
} from "./logic";

type Row = Pick<OpsOrder, "id" | "status" | "slot" | "createdAt">;
const order = (id: string, status: OrderStatus, slotStart: string | null, createdAt = "2030-01-01T06:00:00Z"): Row => ({
  id,
  status,
  createdAt,
  slot: slotStart ? { id: `s-${id}`, startsAt: slotStart, endsAt: slotStart } : null,
});

describe("summarizeOrders", () => {
  it("counts each order once, by what ops does next", () => {
    const statuses: OrderStatus[] = [
      "booked",
      "booked",
      "assigned",
      "picked_up",
      "in_transit",
      "failed_attempt",
      "delivered",
      "returned",
      "cancelled",
    ];
    expect(summarizeOrders(statuses.map((status) => ({ status })))).toEqual({
      waiting: 2,
      assigned: 1,
      onTheRoad: 2,
      failed: 1,
      delivered: 1,
      total: 9,
    });
  });

  it("an empty day is all zeros", () => {
    expect(summarizeOrders([])).toEqual({ waiting: 0, assigned: 0, onTheRoad: 0, failed: 0, delivered: 0, total: 0 });
  });
});

describe("waitingForCourier", () => {
  it("keeps booked orders only, earliest pickup first, at most the limit", () => {
    const rows = [
      order("a", "booked", "2030-01-01T10:00:00Z"),
      order("b", "assigned", "2030-01-01T07:00:00Z"),
      order("c", "booked", "2030-01-01T08:00:00Z"),
      order("d", "booked", "2030-01-01T08:00:00Z", "2030-01-01T05:00:00Z"),
      order("e", "booked", "2030-01-01T12:00:00Z"),
    ];
    expect(waitingForCourier(rows, 3).map((o) => o.id)).toEqual(["d", "c", "a"]);
  });

  it("an order without a slot sorts by its booking time, and the input is not changed", () => {
    const rows = [order("a", "booked", "2030-01-01T09:00:00Z"), order("b", "booked", null, "2030-01-01T08:00:00Z")];
    expect(waitingForCourier(rows).map((o) => o.id)).toEqual(["b", "a"]);
    expect(rows.map((o) => o.id)).toEqual(["a", "b"]);
  });
});

describe("slotUsage", () => {
  const slots = [
    { booked: 4, capacity: 4, closed: false, full: true },
    { booked: 1, capacity: 6, closed: false, full: false },
    { booked: 2, capacity: 5, closed: true, full: false },
  ];
  it("closed slots offer no place but their bookings count", () => {
    expect(slotUsage(slots)).toEqual({ booked: 7, capacity: 10, slots: 3, full: 1, closed: 1 });
  });
  it("percent of open places booked, capped and rounded down; null without capacity", () => {
    expect(usagePercent({ booked: 5, capacity: 10 })).toBe(50);
    expect(usagePercent({ booked: 2, capacity: 3 })).toBe(66);
    expect(usagePercent({ booked: 12, capacity: 10 })).toBe(100);
    expect(usagePercent({ booked: 0, capacity: 0 })).toBeNull();
  });
});

describe("cashToRecord", () => {
  it("counts the orders whose cash is neither recorded nor paid", () => {
    const items = [
      { order: { cashCollectedMillimes: null, remittedAt: null } },
      { order: { cashCollectedMillimes: 4000, remittedAt: null } },
      { order: { cashCollectedMillimes: 4000, remittedAt: "2030-01-01T10:00:00Z" } },
      { order: { cashCollectedMillimes: null, remittedAt: null } },
    ];
    expect(cashToRecord(items)).toBe(2);
    expect(cashToRecord([])).toBe(0);
  });
});

describe("identity", () => {
  it("masks a phone like the API: country code and last 3 digits only", () => {
    expect(maskPhone("+21698765432")).toBe("+216 •• ••• 432");
    expect(maskPhone("+33612345678")).toBe("+33 •• ••• 678");
    expect(maskPhone("+1")).toBe("•••");
  });
  it("shows the name first, then the masked phone, never the full number", () => {
    expect(staffIdentity({ name: " Amira ", phoneE164: "+21698765432" })).toBe("Amira");
    expect(staffIdentity({ name: null, phoneE164: "+21698765432" })).toBe(ltr("+216 •• ••• 432"));
    expect(staffIdentity({ name: "", phoneE164: null })).toBeNull();
  });
});

describe("isCurrentPath", () => {
  it("home only for itself; others for their sub-pages too", () => {
    expect(isCurrentPath("/", "/")).toBe(true);
    expect(isCurrentPath("/orders", "/")).toBe(false);
    expect(isCurrentPath("/orders?status=booked", "/orders")).toBe(true);
    expect(isCurrentPath("/price-tables/abc", "/price-tables")).toBe(true);
    expect(isCurrentPath("/price-tablesx", "/price-tables")).toBe(false);
    expect(isCurrentPath("/support/", "/support")).toBe(true);
  });
});

describe("collectPages (review #530)", () => {
  const pages = (n: number) => async (cursor: string | undefined) => {
    const i = cursor ? Number(cursor) : 0;
    return { items: [i], nextCursor: i + 1 < n ? String(i + 1) : null };
  };
  it("follows the cursor to the end", async () => {
    expect(await collectPages(pages(3))).toEqual({ items: [0, 1, 2], truncated: false });
  });
  it("stops at the page cap and says the counts are partial", async () => {
    expect(await collectPages(pages(5), 2)).toEqual({ items: [0, 1], truncated: true });
  });
  it("one page without a cursor is complete", async () => {
    expect(await collectPages(pages(1))).toEqual({ items: [0], truncated: false });
  });
});

describe("zoneLoads (#669)", () => {
  const o = (status: OrderStatus, deliveryZoneCode: string) => ({ status, deliveryZoneCode });

  it("groups by delivery zone, busiest first, and counts missed deliveries", () => {
    expect(
      zoneLoads([
        o("booked", "tunis"),
        o("delivered", "ariana"),
        o("failed_attempt", "ariana"),
        o("in_transit", "ariana"),
        o("cancelled", "ben-arous"),
        o("assigned", "tunis"),
      ]),
    ).toEqual([
      { code: "ariana", parcels: 3, failed: 1 },
      { code: "tunis", parcels: 2, failed: 0 },
    ]);
  });

  it("breaks ties by code and keeps the busiest `limit` zones", () => {
    const orders = ["c", "b", "a", "a"].map((z) => o("booked", z));
    expect(zoneLoads(orders).map((z) => z.code)).toEqual(["a", "b", "c"]);
    expect(zoneLoads(orders, 2).map((z) => z.code)).toEqual(["a", "b"]);
  });

  it("is empty without orders", () => {
    expect(zoneLoads([])).toEqual([]);
  });
});
