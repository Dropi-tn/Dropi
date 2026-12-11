import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TERMS_VERSION } from "../src/lib/terms";

// The version customers accept (#150) must be the one published at /terms and in the
// source text: a new version changes all three in the same PR (docs/legal/terms.md).
const repo = path.resolve(import.meta.dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(repo, rel), "utf8");

describe("terms of service version (#150)", () => {
  it("is a publication date", () => {
    expect(TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("is the version of the published page, in every language", () => {
    const page = read("artifacts/dropi/terms.html");
    expect(page).toContain(`<meta name="dropi-terms-version" content="${TERMS_VERSION}">`);
    for (const lang of ["fr", "ar", "en"]) {
      const section = page.match(new RegExp(`<section id="${lang}"[\\s\\S]*?</section>`))?.[0] ?? "";
      expect(section, `section ${lang}`).toContain(TERMS_VERSION);
    }
  });

  it("is the version of the source text", () => {
    expect(read("docs/legal/terms.md")).toContain(`**Version \`${TERMS_VERSION}\``);
  });
});
