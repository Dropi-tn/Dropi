import { describe, expect, it } from "vitest";
import { axisCodes, diffCells, formatTnd, isDirty, parseTnd, toCells, toTexts } from "./grid";

const cell = (from: string, to: string, size: "small" | "medium" | "large", amountMillimes: number) => ({
  from,
  to,
  size,
  amountMillimes,
});

describe("TND <-> millimes", () => {
  it("formats with three decimals", () => {
    expect(formatTnd(7500)).toBe("7.500");
    expect(formatTnd(0)).toBe("0.000");
    expect(formatTnd(12_005)).toBe("12.005");
    expect(formatTnd(10_000_000)).toBe("10000.000");
  });

  it("parses dots, commas and whole dinars without float rounding", () => {
    expect(parseTnd("7.5")).toBe(7500);
    expect(parseTnd(" 7,500 ")).toBe(7500);
    expect(parseTnd("12")).toBe(12_000);
    expect(parseTnd("0.001")).toBe(1);
    expect(parseTnd("4.35")).toBe(4350); // 4.35 * 1000 is 4349.999… in floats
    expect(parseTnd("10000")).toBe(10_000_000);
  });

  it("treats empty as no price and rejects the rest", () => {
    expect(parseTnd("")).toBeNull();
    expect(parseTnd("   ")).toBeNull();
    for (const bad of ["-1", "1.2345", "abc", "1e3", "10000.001", "123456", "1.2.3", ".5"]) {
      expect(parseTnd(bad), bad).toBe("invalid");
    }
  });
});

describe("texts <-> cells", () => {
  const saved = [cell("tunis", "ariana", "small", 7000), cell("tunis", "ariana", "large", 12_500)];

  it("round-trips the saved cells", () => {
    expect(toCells(toTexts(saved))).toEqual({ cells: saved, invalid: [] });
    expect(isDirty(toTexts(saved), saved)).toBe(false);
  });

  it("drops cleared cells, reports invalid ones and detects edits", () => {
    const texts = toTexts(saved);
    texts.set("tunis|ariana|small", "");
    texts.set("ariana|tunis|medium", "oops");
    expect(toCells(texts)).toEqual({ cells: [saved[1]], invalid: ["ariana|tunis|medium"] });
    expect(isDirty(texts, saved)).toBe(true);
    texts.set("ariana|tunis|medium", "");
    texts.set("tunis|ariana|small", "7.000"); // same value, retyped
    expect(isDirty(texts, saved)).toBe(false);
  });
});

describe("diffCells", () => {
  it("lists added, removed and repriced cells in route and size order", () => {
    const before = [cell("a", "b", "small", 1000), cell("a", "b", "large", 3000), cell("b", "a", "small", 2000)];
    const after = [cell("a", "b", "large", 3500), cell("a", "b", "small", 1000), cell("a", "c", "medium", 4000)];
    expect(diffCells(before, after)).toEqual([
      { from: "a", to: "b", size: "large", before: 3000, after: 3500 },
      { from: "a", to: "c", size: "medium", before: null, after: 4000 },
      { from: "b", to: "a", size: "small", before: 2000, after: null },
    ]);
    expect(diffCells(after, after)).toEqual([]);
  });
});

describe("axisCodes", () => {
  it("keeps the active order and appends codes used only by the table", () => {
    expect(axisCodes(["tunis", "ariana"], [cell("sousse", "tunis", "small", 1), cell("bizerte", "ariana", "small", 1)])).toEqual([
      "tunis",
      "ariana",
      "bizerte",
      "sousse",
    ]);
  });
});
