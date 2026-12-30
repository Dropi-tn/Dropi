import { describe, expect, it } from "vitest";
import { consoleAreas, canOpenOpsConsole } from "../../shared/roles";
import { readSupportHandoff, readSupportSearch, supportHandoff } from "./logic";

describe("readSupportSearch (#186)", () => {
  it("sends codes (they have letters) upper-cased", () => {
    expect(readSupportSearch("  drp-7k3m9q ")).toEqual({ code: "DRP-7K3M9Q" });
  });
  it("sends numbers as phones, without spaces or dots", () => {
    expect(readSupportSearch("98 765 432")).toEqual({ phone: "98765432" });
    expect(readSupportSearch("+216 98.765.432")).toEqual({ phone: "+21698765432" });
  });
  it("sends nothing for empty or nonsense input", () => {
    for (const raw of ["", "   ", "hello world", "12", "drp 7k3"]) expect(readSupportSearch(raw), raw).toBeNull();
  });
});

describe("console areas by role", () => {
  const me = (...roles: string[]) => ({ roles: roles.map((role) => ({ role }) as never) });
  it("lets support into the console, on the support page only", () => {
    expect(canOpenOpsConsole(me("support"))).toBe(true);
    expect(consoleAreas(me("support"))).toEqual({ ops: false, support: true });
    expect(consoleAreas(me("ops"))).toEqual({ ops: true, support: false });
    expect(consoleAreas(me("admin"))).toEqual({ ops: true, support: true });
    expect(canOpenOpsConsole(me("customer", "courier"))).toBe(false);
  });
});

describe("support handoff (Today search box)", () => {
  it("round-trips the text through history state, trimmed", () => {
    expect(readSupportHandoff(supportHandoff("  DRP-7K3M9Q "))).toBe("DRP-7K3M9Q");
  });
  it("ignores anything else", () => {
    expect(readSupportHandoff(null)).toBeNull();
    expect(readSupportHandoff("DRP-7K3M9Q")).toBeNull();
    expect(readSupportHandoff({ supportQuery: 42 })).toBeNull();
    expect(readSupportHandoff({ supportQuery: "   " })).toBeNull();
    expect(readSupportHandoff({ supportQuery: "x".repeat(65) })).toBeNull();
  });
});
