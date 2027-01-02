import { describe, expect, it } from "vitest";
import {
  allSizesNotServedMessage,
  amountsFor,
  createKeyRing,
  defaultPickup,
  parseDinars,
  quoteStale,
  reachableStep,
  stepOf,
  tunisDays,
} from "./logic";

describe("booking helpers (#151)", () => {
  it("reads the step from /app/book/<step> (#502)", () => {
    expect(stepOf("payer")).toBe("payer");
    expect(stepOf(undefined)).toBeNull(); // /app/book
    expect(stepOf("pay")).toBeNull();
    expect(stepOf("constructor")).toBeNull();
  });

  it("lands a step link on the first incomplete step (#502)", () => {
    const none = { addresses: false, size: false, slot: false, payer: false };
    const all = { addresses: true, size: true, slot: true, payer: true };
    // A reload empties the draft: every later step goes back to the first one.
    expect(reachableStep("confirm", none)).toBe("addresses");
    expect(reachableStep("size", none)).toBe("addresses");
    expect(reachableStep(null, all)).toBe("addresses");
    expect(reachableStep("addresses", none)).toBe("addresses");
    // Back to an earlier step is always allowed; ahead only as far as the draft goes.
    expect(reachableStep("confirm", all)).toBe("confirm");
    expect(reachableStep("size", all)).toBe("size");
    expect(reachableStep("confirm", { ...all, slot: false })).toBe("slot");
    expect(reachableStep("slot", { ...all, slot: false })).toBe("slot");
    expect(reachableStep("payer", { ...all, size: false })).toBe("size");
  });

  it("reuses the idempotency key for the same body, and only for it", () => {
    let n = 0;
    const keyFor = createKeyRing(() => `k${++n}`);
    const body = { quoteId: "q1", slotId: "s1" };
    expect(keyFor(body)).toBe("k1");
    expect(keyFor({ ...body })).toBe("k1"); // a double tap or a retry
    expect(keyFor({ quoteId: "q2", slotId: "s1" })).toBe("k2"); // a new quote: a new key
    expect(keyFor(body)).toBe("k3"); // back to the old body: never the old key's stored answer
  });

  it("parses dinars into millimes", () => {
    expect(parseDinars("85")).toBe(85_000);
    expect(parseDinars("85,5")).toBe(85_500);
    expect(parseDinars("85.250")).toBe(85_250);
    expect(parseDinars(" 1 200 ")).toBe(1_200_000);
    for (const bad of ["", "0", "0,000", "-5", "1,2345", "abc", "1e3", "12.3.4"]) expect(parseDinars(bad), bad).toBeNull();
  });

  it("gives one amount per person (ADR 0025)", () => {
    expect(amountsFor("sender", 8000, 0)).toEqual({ sender: 8000, recipient: 0 });
    expect(amountsFor("sender", 8000, 85_000)).toEqual({ sender: 8000, recipient: 85_000 });
    expect(amountsFor("recipient", 8000, 0)).toEqual({ sender: 0, recipient: 8000 });
    expect(amountsFor("recipient", 8000, 85_000)).toEqual({ sender: 0, recipient: 93_000 });
  });

  it("lists the next days in Tunis time", () => {
    // 23:30 UTC on Dec 11 is already Dec 12 in Tunis (UTC+1).
    expect(tunisDays(new Date("2026-12-11T23:30:00Z"), 3)).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"]);
    expect(tunisDays(new Date("2026-12-11T10:00:00Z"), 2)).toEqual(["2026-12-11", "2026-12-12"]);
  });

  it("treats a quote as stale a minute before it expires", () => {
    const now = Date.parse("2026-12-11T10:00:00Z");
    expect(quoteStale("2026-12-11T10:30:00Z", now)).toBe(false);
    expect(quoteStale("2026-12-11T10:00:30Z", now)).toBe(true);
  });

  it("names the weight when every size is out of area above 2 kg (#467)", () => {
    expect(allSizesNotServedMessage("w2")).toBe("book.notServed");
    for (const bracket of ["w5", "w10", "w20"]) expect(allSizesNotServedMessage(bracket)).toBe("book.weight.notServed");
  });

  it("starts the booking from the sender's own address, the oldest one Dropi serves (#562)", () => {
    const a = (id: string, zoneCode: string | null) => ({ id, zoneCode });
    expect(defaultPickup([a("shop", "sud"), a("home", "nord")])).toBe("home");
    expect(defaultPickup([a("shop", "sud"), a("far", null)])).toBe("shop");
    expect(defaultPickup([a("far", null)])).toBeNull();
    expect(defaultPickup([])).toBeNull();
  });
});
