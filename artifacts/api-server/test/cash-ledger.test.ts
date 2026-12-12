import { describe, expect, it } from "vitest";
import { codEntries } from "../src/lib/cash/ledger";

// The journal of a cash collection (#180): balanced, no zero lines, the right accounts.
const sum = (entries: { amountMillimes: number }[]) => entries.reduce((t, e) => t + e.amountMillimes, 0);
const base = { courierId: "c1", shopId: null, customerId: "u1", priceMillimes: 7000 };

describe("codEntries", () => {
  it("puts the cash with the courier, the fee in revenue and the rest owed to the sender", () => {
    const entries = codEntries(base, 50_000);
    expect(entries).toEqual([
      { account: "cash:courier:c1", kind: "asset", amountMillimes: 50_000 },
      { account: "revenue:delivery", kind: "revenue", amountMillimes: -7000 },
      { account: "payable:sender:u1", kind: "liability", amountMillimes: -43_000 },
    ]);
    expect(sum(entries)).toBe(0);
  });

  it("owes a shop order to the shop's account, the one payouts read (#192)", () => {
    expect(codEntries({ ...base, shopId: "s1" }, 50_000)[2]).toEqual({
      account: "payable:shop:s1",
      kind: "liability",
      amountMillimes: -43_000,
    });
  });

  it("makes the sender owe Dropi when less than the fee was collected", () => {
    const entries = codEntries(base, 5000);
    expect(entries[2]).toMatchObject({ account: "payable:sender:u1", amountMillimes: 2000 });
    expect(sum(entries)).toBe(0);
  });

  it("leaves out zero lines: exactly the fee, nothing collected, nothing at all", () => {
    expect(codEntries(base, 7000).map((e) => e.account)).toEqual(["cash:courier:c1", "revenue:delivery"]);
    expect(codEntries(base, 0).map((e) => [e.account, e.amountMillimes])).toEqual([
      ["revenue:delivery", -7000],
      ["payable:sender:u1", 7000],
    ]);
    expect(codEntries({ ...base, priceMillimes: 0 }, 0)).toEqual([]);
  });

  it("keeps cash with Dropi when no courier is set", () => {
    expect(codEntries({ ...base, courierId: null }, 50_000)[0]).toMatchObject({ account: "cash:dropi" });
  });
});
