import { applyUrl, clientHeader, apiBaseUrl } from "../client";
import { amountsFor, areaOf, fromCache, groupJobs, groupOf, nextMove, nextStep, sortJobs, toCache } from "../jobs/logic";
import { job, list } from "./fixtures";

describe("sortJobs", () => {
  it("puts unfinished jobs first, by slot start, jobs without a slot last", () => {
    const items = [
      job({ id: "done", status: "delivered", slot: null }),
      job({ id: "late", slot: { id: "a", startsAt: "2026-12-12T12:00:00Z", endsAt: "2026-12-12T14:00:00Z" } }),
      job({ id: "noslot", slot: null }),
      job({ id: "early", status: "picked_up" }),
    ];
    expect(sortJobs(items).map((j) => j.id)).toEqual(["early", "late", "noslot", "done"]);
  });
});

describe("nextStep", () => {
  it.each([
    ["assigned", "pickUp"],
    ["picked_up", "deliver"],
    ["in_transit", "deliver"],
    ["failed_attempt", "deliver"],
    ["delivered", null],
    ["returned", null],
    ["cancelled", null],
  ] as const)("%s → %s", (status, step) => expect(nextStep(status)).toBe(step));
});

describe("groupJobs", () => {
  it("groups by what comes next, in working order, finished last, each by slot start; empty groups left out", () => {
    const items = [
      job({ id: "done", status: "returned" }),
      job({ id: "late", slot: { id: "a", startsAt: "2026-12-12T12:00:00Z", endsAt: "2026-12-12T14:00:00Z" } }),
      job({ id: "early" }),
      job({ id: "failed", status: "failed_attempt" }),
    ];
    expect(groupJobs(items).map((g) => [g.group, g.data.map((j) => j.id)])).toEqual([
      ["pickUp", ["early", "late"]],
      ["attempts", ["failed"]],
      ["done", ["done"]],
    ]);
    expect(groupOf("in_transit")).toBe("deliver");
    expect(groupOf("cancelled")).toBe("done");
  });
});

describe("areaOf", () => {
  it("names the area (else the delegation) and the governorate, never the street", () => {
    expect(areaOf(job().delivery)).toBe("Ennasr, Ariana");
    expect(areaOf(job().pickup)).toBe("La Marsa, Tunis");
    expect(areaOf({ area: null, delegation: null, governorate: "Sfax" })).toBe("Sfax");
  });
});

describe("amountsFor", () => {
  it("puts the next amount first and only shows the server's amounts", () => {
    const j = job({ collectAtPickupMillimes: 7000, collectAtDeliveryMillimes: 85_000 });
    expect(amountsFor(j, false)).toEqual([
      { at: "pickup", millimes: 7000 },
      { at: "delivery", millimes: 85_000 },
    ]);
    // Past the pickup with cash on and the fee unrecorded: the delivery comes first.
    expect(amountsFor({ ...j, status: "in_transit" }, true).map((a) => a.at)).toEqual(["delivery", "pickup"]);
    expect(amountsFor({ ...j, status: "in_transit" }, false).map((a) => a.at)).toEqual(["delivery"]);
  });

  it("after the last attempt, the return fee is the one amount (#468)", () => {
    const j = job({
      status: "failed_attempt",
      collectAtPickupMillimes: 0,
      collectAtDeliveryMillimes: 92_000,
      collectAtReturnMillimes: 3500,
    });
    expect(amountsFor({ ...j, deliveryAttempts: 1 }, false)).toEqual([
      { at: "delivery", millimes: 92_000 },
      { at: "ifReturned", millimes: 3500 },
    ]);
    expect(amountsFor({ ...j, deliveryAttempts: 3 }, false)).toEqual([{ at: "return", millimes: 3500 }]);
  });
});

describe("nextMove", () => {
  it.each([
    [{ status: "assigned" }, "picked_up"],
    [{ status: "picked_up" }, "in_transit"],
    [{ status: "in_transit" }, "delivered"],
    [{ status: "failed_attempt", deliveryAttempts: 1, maxDeliveryAttempts: 3 }, "retry"],
    [{ status: "failed_attempt", deliveryAttempts: 3, maxDeliveryAttempts: 3 }, "returned"],
    [{ status: "delivered" }, null],
  ] as const)("%o → %s", (j, move) => expect(nextMove(j)).toBe(move));
});

describe("job cache serialisation", () => {
  it("round-trips the list with its fetch time", () => {
    const raw = toCache(list(), new Date("2026-12-12T09:00:00Z"));
    expect(fromCache(raw)).toEqual({ list: list(), fetchedAt: "2026-12-12T09:00:00.000Z", courierCash: false });
    expect(fromCache(toCache(list(), new Date("2026-12-12T09:00:00Z"), true))?.courierCash).toBe(true);
  });
  it.each([null, "", "not json", "{}", '{"fetchedAt":"x","list":{}}'])("refuses %j", (raw) => expect(fromCache(raw)).toBeNull());
});

describe("clientHeader (#181)", () => {
  it("sends app/version+build in the API's format", () => {
    expect(clientHeader("1.4.2", "57")).toBe("courier/1.4.2+57");
    expect(clientHeader("1.4.2", null)).toBe("courier/1.4.2");
  });
  it("sends nothing for a version the gate can't parse", () => {
    expect(clientHeader(null, "57")).toBeNull();
    expect(clientHeader("1.4", "57")).toBeNull();
  });
  it("drops a build number with characters the header doesn't allow", () => {
    expect(clientHeader("1.0.0", "a b")).toBe("courier/1.0.0");
  });
});

describe("applyUrl", () => {
  it("is the web app's courier application page on the same site (#612)", () =>
    expect(applyUrl(apiBaseUrl("https://dropi-tn.web.app/"))).toBe("https://dropi-tn.web.app/app/courier"));
});

describe("apiBaseUrl", () => {
  it("trims the trailing slash", () => expect(apiBaseUrl("https://dropi-tn.web.app/")).toBe("https://dropi-tn.web.app"));
  it("fails loudly when unset", () => expect(() => apiBaseUrl(undefined)).toThrow(/EXPO_PUBLIC_API_BASE_URL/));
  it("refuses http outside dev builds (emulators only)", () => {
    expect(() => apiBaseUrl("http://10.0.2.2:5000")).toThrow(/https/);
    expect(apiBaseUrl("http://10.0.2.2:5000", { allowHttp: true })).toBe("http://10.0.2.2:5000");
  });
});

describe("appCheckProvider (ADR 0024)", () => {
  // firebase.ts imports native modules; the helper is pure.
  jest.mock("@react-native-firebase/app", () => ({}));
  jest.mock("@react-native-firebase/app-check", () => ({}));
  jest.mock("@react-native-firebase/auth", () => ({}));
  const { appCheckProvider, fromPlay } = jest.requireActual<typeof import("../firebase")>("../firebase");
  it("debug in dev and with the emulator", () => {
    expect(appCheckProvider({ dev: true })).toEqual({ provider: "debug" });
    expect(appCheckProvider({ dev: false, authEmulator: "10.0.2.2:9099" })).toEqual({ provider: "debug" });
  });
  it("a registered debug token for pilot builds, else Play Integrity", () => {
    expect(appCheckProvider({ dev: false, appCheckDebugToken: "tok" })).toEqual({ provider: "debug", debugToken: "tok" });
    expect(appCheckProvider({ dev: false })).toEqual({ provider: "playIntegrity" });
  });
  it("only Play builds sign in with Play Integrity; dev and pilot builds use reCAPTCHA (#445)", () => {
    expect(fromPlay({ dev: false })).toBe(true);
    expect(fromPlay({ dev: true })).toBe(false);
    expect(fromPlay({ dev: false, appCheckDebugToken: "tok" })).toBe(false);
  });
});
