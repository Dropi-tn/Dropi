import type { Anomaly } from "@workspace/api-client-react";
import { describe, expect, it } from "vitest";
import { addDays, groupByType, periodDays, periodError, periodFromSearch } from "./logic";

const TODAY = "2026-12-30";
const item = (over: Partial<Anomaly>): Anomaly => ({
  type: "cash_shortfall",
  courierId: null,
  courierName: null,
  orderId: null,
  orderCode: null,
  count: null,
  amountMillimes: null,
  at: "2026-12-29T10:00:00Z",
  ...over,
});

describe("anomaly report period (#597)", () => {
  it("defaults to the last 7 days, today included", () => {
    expect(periodFromSearch("", TODAY)).toEqual({ from: "2026-12-24", to: TODAY });
    expect(periodFromSearch("?from=2026-12-01&to=2026-12-10", TODAY)).toEqual({ from: "2026-12-01", to: "2026-12-10" });
  });

  it("counts days across months and years", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(periodDays("2026-12-01", "2026-12-31")).toBe(31);
    expect(periodDays(TODAY, TODAY)).toBe(1);
  });

  it("refuses what the API would refuse, before any request", () => {
    expect(periodError({ from: "2026-12-24", to: TODAY }, TODAY)).toBeNull();
    expect(periodError({ from: "2026-11-30", to: TODAY }, TODAY)).toBeNull(); // 31 days
    expect(periodError({ from: "2026-11-29", to: TODAY }, TODAY)).toBe("tooLong");
    expect(periodError({ from: "2026-12-20", to: "2026-12-10" }, TODAY)).toBe("order");
    expect(periodError({ from: "2026-12-24", to: "2026-12-31" }, TODAY)).toBe("future");
    expect(periodError({ from: "", to: TODAY }, TODAY)).toBe("invalid");
    expect(periodError({ from: "2026-13-01", to: TODAY }, TODAY)).toBe("invalid");
  });

  it("groups by kind, most serious first, leaving out empty kinds", () => {
    const groups = groupByType([
      item({ type: "repeated_failed_attempts", orderCode: "DRP-A" }),
      item({ type: "cash_shortfall", orderCode: "DRP-B" }),
      item({ type: "repeated_failed_attempts", orderCode: "DRP-C" }),
    ]);
    expect(groups.map((g) => [g.type, g.items.map((i) => i.orderCode)])).toEqual([
      ["cash_shortfall", ["DRP-B"]],
      ["repeated_failed_attempts", ["DRP-A", "DRP-C"]],
    ]);
  });
});
