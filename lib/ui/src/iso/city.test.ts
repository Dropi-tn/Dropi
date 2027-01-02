import { describe, expect, it } from "vitest";
import { cityBoard, STACK_MAX, stackHeight } from "./city";
import type { Shape } from "./shapes";

const walk = (s: Shape): Shape[] => [s, ...(s.children ?? []).flatMap(walk)];

describe("ops Today city board (#669)", () => {
  const zones = [
    { parcels: 9, failed: 2 },
    { parcels: 3, failed: 0 },
    { parcels: 1, failed: 1 },
  ];

  it("is a hidden svg, without words or raw colours", () => {
    const svg = cityBoard(zones, "w-full");
    expect(svg.tag).toBe("svg");
    expect(svg.attrs["aria-hidden"]).toBe("true");
    const all = walk(svg);
    expect(all.some((s) => s.tag === "text")).toBe(false);
    expect(all.flatMap((s) => [s.attrs.fill, s.attrs.stroke]).filter((v) => typeof v === "string" && v.startsWith("#"))).toEqual(
      [],
    );
  });

  it("draws one block per zone and a flag only where a delivery failed", () => {
    const all = walk(cityBoard(zones));
    const blocks = all.filter((s) => "data-zone" in s.attrs);
    expect(blocks.map((b) => b.attrs["data-zone"]).sort()).toEqual([0, 1, 2]);
    const flagged = blocks.filter((b) => walk(b).some((s) => "data-flag" in s.attrs)).map((b) => b.attrs["data-zone"]);
    expect(flagged.sort()).toEqual([0, 2]);
  });

  it("stacks one parcel per order, between one and the cap", () => {
    expect(stackHeight(0)).toBe(1);
    expect(stackHeight(3)).toBe(3);
    expect(stackHeight(40)).toBe(STACK_MAX);
  });

  it("still draws a board without zones (no NaN in the viewBox)", () => {
    expect(String(cityBoard([]).attrs.viewBox)).not.toContain("NaN");
  });
});
