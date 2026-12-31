import { describe, expect, it } from "vitest";
import type { Shape } from "./shapes";
import { vignette, VIGNETTES } from "./vignettes";

const walk = (s: Shape): Shape[] => [s, ...(s.children ?? []).flatMap(walk)];

describe("page vignettes (#654)", () => {
  it.each(VIGNETTES)("%s is a hidden svg with a real viewBox and no words", (name) => {
    const svg = vignette(name, "h-20");
    expect(svg.tag).toBe("svg");
    expect(svg.attrs["aria-hidden"]).toBe("true");
    const [, , w, h] = String(svg.attrs.viewBox).split(" ").map(Number);
    expect(w).toBeGreaterThan(40);
    expect(h).toBeGreaterThan(30);
    const all = walk(svg);
    expect(all.some((s) => s.tag === "text")).toBe(false);
    // Colours only from the theme (no raw hex in drawings).
    const colours = all.flatMap((s) => [s.attrs.fill, s.attrs.stroke]).filter((v) => typeof v === "string" && v.startsWith("#"));
    expect(colours).toEqual([]);
  });
});
