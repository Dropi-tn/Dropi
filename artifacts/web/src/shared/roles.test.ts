import type { Me, Role } from "@workspace/api-client-react";
import { describe, expect, it } from "vitest";
import { canOpenOpsConsole, consoleAreas, consoleNav } from "./roles";

const me = (...roles: Role[]): Pick<Me, "roles"> => ({ roles: roles.map((role) => ({ role, shopId: null })) });
const pages = (m: Pick<Me, "roles">) => consoleNav(m).map((g) => [g.id, [...g.pages]]);

describe("console roles (#141)", () => {
  it("opens the console for ops, support and admin only", () => {
    expect(canOpenOpsConsole(me("ops"))).toBe(true);
    expect(canOpenOpsConsole(me("support"))).toBe(true);
    expect(canOpenOpsConsole(me("admin"))).toBe(true);
    expect(canOpenOpsConsole(me("customer"))).toBe(false);
    expect(canOpenOpsConsole(me("courier", "shop_member"))).toBe(false);
    expect(canOpenOpsConsole(me())).toBe(false);
  });

  it("areas follow the API's roles", () => {
    expect(consoleAreas(me("ops"))).toEqual({ ops: true, support: false });
    expect(consoleAreas(me("support"))).toEqual({ ops: false, support: true });
    expect(consoleAreas(me("admin"))).toEqual({ ops: true, support: true });
  });
});

describe("consoleNav: navigation groups by job", () => {
  it("ops: today, operations and configuration, no customer care", () => {
    expect(pages(me("ops"))).toEqual([
      ["today", ["today"]],
      ["operations", ["orders", "slots", "cash", "shops", "couriers", "anomalies"]],
      ["configuration", ["priceTables"]],
    ]);
  });

  it("support: today and customer care only", () => {
    expect(pages(me("support"))).toEqual([
      ["today", ["today"]],
      ["care", ["support"]],
    ]);
  });

  it("admin, or ops and support together: every group, in the same order", () => {
    const all = [
      ["today", ["today"]],
      ["operations", ["orders", "slots", "cash", "shops", "couriers", "anomalies"]],
      ["care", ["support"]],
      ["configuration", ["priceTables"]],
    ];
    expect(pages(me("admin"))).toEqual(all);
    expect(pages(me("support", "ops"))).toEqual(all);
  });

  it("no console role: no navigation at all", () => {
    expect(consoleNav(me("customer"))).toEqual([]);
    expect(consoleNav(me("courier"))).toEqual([]);
    expect(consoleNav(me())).toEqual([]);
  });
});
