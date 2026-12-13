import { describe, expect, it } from "vitest";
import { axisCodes, diffCells, formatTnd, isDirty, missingCells, parseTnd, SIZES, toCells, toTexts, WEIGHTS } from "./grid";

const cell = (
  from: string,
  to: string,
  size: "small" | "medium" | "large",
  amountMillimes: number,
  weightBracket: "w2" | "w5" | "w10" | "w20" = "w2",
) => ({ from, to, size, weightBracket, amountMillimes });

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
    texts.set("tunis|ariana|small|w2", "");
    texts.set("ariana|tunis|medium|w2", "oops");
    expect(toCells(texts)).toEqual({ cells: [saved[1]], invalid: ["ariana|tunis|medium|w2"] });
    expect(isDirty(texts, saved)).toBe(true);
    texts.set("ariana|tunis|medium|w2", "");
    texts.set("tunis|ariana|small|w2", "7.000"); // same value, retyped
    expect(isDirty(texts, saved)).toBe(false);
  });
});

describe("weight brackets (#466)", () => {
  it("keeps each bracket of a route and size apart", () => {
    const saved = [cell("a", "b", "small", 7000), cell("a", "b", "small", 8000, "w5"), cell("a", "b", "small", 13_000, "w20")];
    expect(toCells(toTexts(saved))).toEqual({ cells: saved, invalid: [] });
    const texts = toTexts(saved);
    texts.set("a|b|small|w5", "8.500");
    expect(diffCells(saved, toCells(texts).cells)).toEqual([
      { from: "a", to: "b", size: "small", weightBracket: "w5", before: 8000, after: 8500 },
    ]);
  });

  it("orders changes by route, size, then weight from light to heavy", () => {
    const after = [cell("a", "b", "small", 1, "w20"), cell("a", "b", "small", 1, "w10"), cell("a", "b", "small", 1, "w2")];
    expect(diffCells([], after).map((c) => c.weightBracket)).toEqual(["w2", "w10", "w20"]);
  });
});

describe("missingCells (#466)", () => {
  const full = (from: string, to: string) => SIZES.flatMap((size) => WEIGHTS.map((weight) => cell(from, to, size, 1000, weight)));

  it("is empty for an empty grid and for complete routes", () => {
    expect(missingCells([])).toEqual([]);
    expect(missingCells([...full("a", "b"), ...full("b", "a")])).toEqual([]);
  });

  it("lists every size × weight a priced route lacks, in route, size and weight order", () => {
    const cells = [
      ...full("a", "b").filter((c) => !(c.size === "large" && c.weightBracket !== "w2")),
      cell("c", "a", "small", 1),
    ];
    const missing = missingCells(cells);
    expect(missing.slice(0, 3)).toEqual([
      { from: "a", to: "b", size: "large", weightBracket: "w5" },
      { from: "a", to: "b", size: "large", weightBracket: "w10" },
      { from: "a", to: "b", size: "large", weightBracket: "w20" },
    ]);
    // c -> a has 1 of its 12 cells.
    expect(missing).toHaveLength(3 + 11);
    expect(missing.every((m) => !(m.from === "c" && m.size === "small" && m.weightBracket === "w2"))).toBe(true);
  });
});

describe("diffCells", () => {
  it("lists added, removed and repriced cells in route and size order", () => {
    const before = [cell("a", "b", "small", 1000), cell("a", "b", "large", 3000), cell("b", "a", "small", 2000)];
    const after = [cell("a", "b", "large", 3500), cell("a", "b", "small", 1000), cell("a", "c", "medium", 4000)];
    expect(diffCells(before, after)).toEqual([
      { from: "a", to: "b", size: "large", weightBracket: "w2", before: 3000, after: 3500 },
      { from: "a", to: "c", size: "medium", weightBracket: "w2", before: null, after: 4000 },
      { from: "b", to: "a", size: "small", weightBracket: "w2", before: 2000, after: null },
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
