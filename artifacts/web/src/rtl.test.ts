import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// RTL rule (#134, ADR 0013): layouts must work right-to-left for Arabic, so the
// web app uses logical directions only (start/end, inline/block), never
// left/right. This test is the lint rule until ESLint exists (#68).
const PHYSICAL_CLASS =
  /(?<![\w-])-?(?:ml|mr|pl|pr|left|right|border-l|border-r|rounded-l|rounded-r|rounded-tl|rounded-tr|rounded-bl|rounded-br|scroll-ml|scroll-mr|scroll-pl|scroll-pr)-[\w./[\]-]+|(?<![\w-])(?:text-left|text-right|float-left|float-right|clear-left|clear-right)(?![\w-])/g;
const PHYSICAL_CSS =
  /\b(?:margin|padding|border)-(?:left|right)\b|(?<![\w-])(?:left|right)\s*:|text-align\s*:\s*(?:left|right)|float\s*:\s*(?:left|right)/g;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : /\.(tsx?|css)$/.test(name) && !name.endsWith(".test.ts") ? [full] : [];
  });
}

describe("no physical CSS directions (RTL)", () => {
  const src = path.dirname(new URL(import.meta.url).pathname);
  it.each(files(src).map((f) => [path.relative(src, f), f]))("%s", (_, file) => {
    // Comments may talk about "left-to-right"; only code counts.
    const text = readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    const hits = [...(file.endsWith(".css") ? text.matchAll(PHYSICAL_CSS) : text.matchAll(PHYSICAL_CLASS))].map((m) => m[0]);
    expect(hits, "use ms-/me-/ps-/pe-/start-/end-/text-start/text-end instead").toEqual([]);
  });

  it("the patterns catch what they should", () => {
    expect("ml-2 pr-4 left-0 text-right rounded-l-lg".match(PHYSICAL_CLASS)).toHaveLength(5);
    expect("ms-2 pe-4 start-0 text-end rounded-s-lg tracking-tight underline-offset-4".match(PHYSICAL_CLASS)).toBeNull();
    expect("a{margin-left:1px;text-align:right}".match(PHYSICAL_CSS)).toHaveLength(2);
  });
});
