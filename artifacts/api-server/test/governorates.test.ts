import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TUNISIA_GOVERNORATES } from "@workspace/db";

// `zones.governorates` only accepts these names (#490), and the apps store the names from
// the web list, so both must be the same list, spelled the same (accents included).
describe("governorate names (#490)", () => {
  it("lib/db and the web address form list the same 24 names", () => {
    const web = readFileSync(path.resolve(import.meta.dirname, "../../web/src/app/addresses/governorates.ts"), "utf8");
    const names = [...web.matchAll(/^\s*\["\w+", "([^"]+)"\],$/gm)].map((m) => m[1]);
    expect(names).toHaveLength(24);
    expect([...TUNISIA_GOVERNORATES]).toEqual(names);
  });
});
