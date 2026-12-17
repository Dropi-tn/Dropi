import { clientHeader, apiBaseUrl } from "../client";
import { fromCache, nextStep, sortJobs, toCache } from "../jobs/logic";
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
