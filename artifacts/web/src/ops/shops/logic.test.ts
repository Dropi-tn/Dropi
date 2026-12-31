import type { OpsShop } from "@workspace/api-client-react";
import { describe, expect, it } from "vitest";
import { byOwed, isPayoutReference, isStatementKind, parsePayout, statementPeriod, statementPeriodError } from "./logic";

const TODAY = "2026-12-30";
const shop = (name: string, owedMillimes: number): OpsShop => ({ id: name, name, active: true, owedMillimes });

describe("shop payouts (#605)", () => {
  it("puts the shops owed money first, most owed first, then by name", () => {
    expect(byOwed([shop("Zed", 0), shop("Amel", 0), shop("Bio", 5000), shop("Kaf", 90000)]).map((s) => s.name)).toEqual([
      "Kaf",
      "Bio",
      "Amel",
      "Zed",
    ]);
  });

  it("defaults the statement to this month, and refuses what the API would", () => {
    expect(statementPeriod("", TODAY)).toEqual({ from: "2026-12-01", to: TODAY });
    expect(statementPeriod("?from=2026-01-01&to=2026-06-30", TODAY)).toEqual({ from: "2026-01-01", to: "2026-06-30" });
    expect(statementPeriodError({ from: "2025-12-29", to: TODAY }, TODAY)).toBeNull(); // 366 days after
    expect(statementPeriodError({ from: "2025-12-28", to: TODAY }, TODAY)).toBe("tooLong");
    expect(statementPeriodError({ from: "2026-12-20", to: "2026-12-01" }, TODAY)).toBe("order");
    expect(statementPeriodError({ from: "2026-12-01", to: "2026-12-31" }, TODAY)).toBe("future");
    expect(statementPeriodError({ from: "2026-02-30", to: TODAY }, TODAY)).toBe("invalid");
  });

  it("reads a payout in dinars, never 0 or above the API's limit", () => {
    expect(parsePayout("250")).toBe(250_000);
    expect(parsePayout(" 1 250,5 ")).toBe(1_250_500);
    expect(parsePayout("0.001")).toBe(1);
    expect(parsePayout("1000000")).toBe(1_000_000_000);
    expect(parsePayout("1000000.001")).toBeNull();
    expect(parsePayout("0")).toBeNull();
    expect(parsePayout("12.3456")).toBeNull();
    expect(parsePayout("-5")).toBeNull();
    expect(parsePayout("")).toBeNull();
  });

  it("accepts the references the API accepts, and knows the statement kinds", () => {
    expect(isPayoutReference("VIR-2026/12.30_A")).toBe(true);
    expect(isPayoutReference("Ahmed Ben Salah")).toBe(false);
    expect(isPayoutReference("")).toBe(false);
    expect(isStatementKind("shop_payout")).toBe(true);
    expect(isStatementKind("mystery")).toBe(false);
  });
});
