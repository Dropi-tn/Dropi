import { describe, expect, it } from "vitest";
import { collectAtReturnMillimes } from "../src/lib/orders/amounts";

// What the courier collects from the sender at hand-back (#468 review): pure, so the
// courier app, the console and the ledger's return_fee journal agree on the amount.
const order = (over: Partial<Parameters<typeof collectAtReturnMillimes>[0]> = {}) => ({
  status: "failed_attempt" as const,
  shopId: null,
  priceMillimes: 7000,
  returnFeeMillimes: null,
  ...over,
});

describe("collectAtReturnMillimes", () => {
  it("in failed_attempt: the fee `returned` would set, at the current percent, rounded up to 0.5 TND", () => {
    expect(collectAtReturnMillimes(order(), 50)).toBe(3500);
    expect(collectAtReturnMillimes(order({ priceMillimes: 7500 }), 50)).toBe(4000);
    expect(collectAtReturnMillimes(order(), 40)).toBe(3000);
    expect(collectAtReturnMillimes(order(), 0)).toBe(0);
  });

  it("once returned: the fee that was set, whatever the setting says now", () => {
    expect(collectAtReturnMillimes(order({ status: "returned", returnFeeMillimes: 3500 }), 40)).toBe(3500);
    expect(collectAtReturnMillimes(order({ status: "returned", returnFeeMillimes: null }), 50)).toBe(0);
  });

  it("nothing for a shop (on its statement) or before a failed attempt", () => {
    expect(collectAtReturnMillimes(order({ shopId: "s1" }), 50)).toBe(0);
    for (const status of ["booked", "assigned", "picked_up", "in_transit", "delivered", "cancelled"] as const) {
      expect(collectAtReturnMillimes(order({ status }), 50)).toBe(0);
    }
  });
});
