import { describe, expect, it } from "vitest";
import { cashState, closeState, isRemittanceRef, parseCollected, pickupFeeState } from "./logic";

describe("cash page logic (#449)", () => {
  it("tells what is left to do for an order", () => {
    expect(cashState({ cashCollectedMillimes: null, remittedAt: null })).toBe("to_record");
    expect(cashState({ cashCollectedMillimes: 0, remittedAt: null })).toBe("recorded");
    expect(cashState({ cashCollectedMillimes: 50_000, remittedAt: "2026-03-10T10:00:00Z" })).toBe("paid");
  });

  it("reads amounts in dinars, zero included, never above the API limit", () => {
    expect(parseCollected("45")).toBe(45_000);
    expect(parseCollected(" 45,5 ")).toBe(45_500);
    expect(parseCollected("0")).toBe(0);
    expect(parseCollected("10000")).toBe(10_000_000);
    expect(parseCollected("10000.001")).toBeNull();
    expect(parseCollected("")).toBeNull();
    expect(parseCollected("-5")).toBeNull();
    expect(parseCollected("4.5555")).toBeNull();
  });

  it("accepts transfer references the API accepts", () => {
    expect(isRemittanceRef("VIR-2026/03.10_7")).toBe(true);
    expect(isRemittanceRef("")).toBe(false);
    expect(isRemittanceRef("ref with spaces")).toBe(false);
    expect(isRemittanceRef("x".repeat(65))).toBe(false);
  });

  it("tells where a courier's daily close stands (#451)", () => {
    expect(closeState(null)).toBe("open");
    expect(closeState({ confirmed: false })).toBe("declared");
    expect(closeState({ confirmed: true })).toBe("confirmed");
  });
});

describe("pickup fee state (#607)", () => {
  const order = (over: object) => ({
    payer: "sender" as const,
    pickupFeeMillimes: 7500,
    pickupFeeCollectedAt: null,
    remittedAt: null,
    ...over,
  });
  it("has none when the recipient pays or there is no fee", () => {
    expect(pickupFeeState(order({ payer: "recipient" }))).toBe("none");
    expect(pickupFeeState(order({ pickupFeeMillimes: 0 }))).toBe("none");
  });
  it("is missing until recorded, then can be reversed, and is final once the sender is paid", () => {
    expect(pickupFeeState(order({}))).toBe("missing");
    expect(pickupFeeState(order({ pickupFeeCollectedAt: "2026-12-30T08:20:00Z" }))).toBe("recorded");
    expect(pickupFeeState(order({ pickupFeeCollectedAt: "2026-12-30T08:20:00Z", remittedAt: "2026-12-30T18:00:00Z" }))).toBe(
      "final",
    );
    expect(pickupFeeState(order({ remittedAt: "2026-12-30T18:00:00Z" }))).toBe("final");
  });
});
