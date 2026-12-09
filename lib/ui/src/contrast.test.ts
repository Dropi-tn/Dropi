import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// WCAG 2.1 contrast of the text/background pairs the components use (#132).
// AA: 4.5:1 for normal text, 3:1 for large/bold UI text and focus indicators.
const css = readFileSync(new URL("./theme.css", import.meta.url), "utf8");
const token = (name: string) => {
  const m = css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})`, "i"));
  if (!m) throw new Error(`token ${name} missing`);
  return m[1];
};
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const WHITE = "#ffffff";

describe("contrast (WCAG AA)", () => {
  it.each([
    ["ink on paper (body text)", "ink", "paper", 4.5],
    ["ink on white (inputs)", "ink", WHITE, 4.5],
    ["muted on paper (hints)", "muted", "paper", 4.5],
    ["muted on paper-deep (notices)", "muted", "paper-deep", 4.5],
    ["green on paper (links, status)", "green", "paper", 4.5],
    ["paper on green (primary button)", "paper", "green", 4.5],
    ["paper on green-dark (hover)", "paper", "green-dark", 4.5],
    ["coral on coral-tint (errors)", "coral", "coral-tint", 4.5],
    ["coral focus ring on paper", "coral", "paper", 3],
    ["lime on green (brand mark)", "lime", "green", 3],
  ])("%s", (_, fg, bg, min) => {
    const c = (t: string) => (t.startsWith("#") ? t : token(t));
    expect(ratio(c(fg), c(bg))).toBeGreaterThanOrEqual(min);
  });
});
