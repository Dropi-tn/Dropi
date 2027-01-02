import { describe, expect, it, vi } from "vitest";
import { clientConfig, createFlagReader, defaultFlags, parseRuntimeConfig } from "../src/lib/flags";

// Feature flags (ADR 0012, #75): pure parser, cache TTL and fail-closed reader.

describe("parseRuntimeConfig", () => {
  it("defaults: every flag off, no pilot city", () => {
    expect(parseRuntimeConfig([]).flags).toEqual({
      booking: false,
      online_payment: false,
      shop_cod: false,
      auto_dispatch: false,
      live_map: false,
      courier_app: false,
      courier_applications: false,
      email: false,
      sms: false,
      sms_daily_cap: 200,
      webhooks: false,
      shop_payouts: false,
      retention_apply: false,
      return_fee_percent: 50,
      pilot_cities: [],
      support_phone: null,
      support_whatsapp: false,
      staff_mfa_required: false,
      pilot_cash: false,
      courier_cash: false,
      max_cod_millimes: 500_000,
      pickup_windows: [
        { start: "09:00", end: "12:00" },
        { start: "12:00", end: "15:00" },
        { start: "15:00", end: "18:00" },
      ],
      pickup_days: [1, 2, 3, 4, 5, 6],
      pickup_slot_capacity: 20,
      change_cutoff_minutes: 120,
      client_min_version: {},
      client_latest_version: {},
    });
  });

  it("parses valid values, ignores unknown keys and keeps defaults for invalid values", () => {
    const { flags, warnings } = parseRuntimeConfig([
      { key: "booking", value: true },
      { key: "pilot_cities", value: ["tunis", "ariana", "tunis"] },
      { key: "live_map", value: "yes" },
      { key: "made_up", value: true },
    ]);
    expect(flags.booking).toBe(true);
    expect(flags.pilot_cities).toEqual(["tunis", "ariana"]);
    expect(flags.live_map).toBe(false);
    expect(warnings).toEqual([
      { key: "live_map", reason: "invalid_value" },
      { key: "made_up", reason: "unknown_key" },
    ]);
  });

  it.each([[["Tunis"]], [["a b"]], ["tunis"], [[1]]])("PILOT_CITIES rejects %j (stays closed)", (value) => {
    expect(parseRuntimeConfig([{ key: "pilot_cities", value }]).flags.pilot_cities).toEqual([]);
  });

  it.each([
    [
      [
        { start: "09:00", end: "12:00" },
        { start: "11:00", end: "14:00" },
      ],
    ], // overlap
    [
      [
        { start: "09:00", end: "12:00" },
        { start: "09:00", end: "12:00" },
      ],
    ], // repeat
    [
      [
        { start: "12:00", end: "15:00" },
        { start: "08:00", end: "13:00" },
      ],
    ], // overlap, out of order
  ])("pickup_windows rejects overlapping or repeated windows %j (keeps the default)", (value) => {
    expect(parseRuntimeConfig([{ key: "pickup_windows", value }]).flags.pickup_windows).toEqual(defaultFlags().pickup_windows);
  });

  it("pickup_windows accepts back-to-back windows in any order", () => {
    const value = [
      { start: "12:00", end: "15:00" },
      { start: "09:00", end: "12:00" },
    ];
    expect(parseRuntimeConfig([{ key: "pickup_windows", value }]).flags.pickup_windows).toEqual(value);
  });

  it.each([
    ["+21671000000", "+21671000000"],
    ["+33612345678", null],
    ["71000000", null],
    [null, null],
  ])("support_phone %j -> %j (Tunisian E.164 only)", (value, expected) => {
    expect(parseRuntimeConfig([{ key: "support_phone", value }]).flags.support_phone).toBe(expected);
  });

  it("clientConfig exposes only client-visible keys, under API names", () => {
    const flags = { ...defaultFlags(), booking: true, auto_dispatch: true, email: true, pilot_cities: ["tunis"] };
    expect(clientConfig(flags)).toEqual({
      booking: true,
      onlinePayment: false,
      shopCod: false,
      liveMap: false,
      courierApp: false,
      courierApplications: false,
      courierCash: false,
      pilotCities: ["tunis"],
      supportPhone: null,
      supportWhatsapp: false,
      minVersion: {},
      latestVersion: {},
      maxCodMillimes: 500_000,
      changeCutoffMinutes: 120,
    });
  });
});

describe("createFlagReader", () => {
  it("caches for the TTL, then refreshes", async () => {
    let t = 0;
    let rows = [{ key: "booking", value: false }];
    const load = vi.fn(async () => rows);
    const reader = createFlagReader({ load, now: () => t, ttlMs: 60_000 });
    expect((await reader.get()).booking).toBe(false);
    rows = [{ key: "booking", value: true }];
    t = 59_999;
    expect((await reader.get()).booking).toBe(false);
    t = 60_000;
    expect((await reader.get()).booking).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("fails closed: defaults when the first read fails, last good snapshot afterwards", async () => {
    let t = 0;
    let fail = true;
    const reader = createFlagReader({
      load: async () => {
        if (fail) throw new Error("db down");
        return [{ key: "booking", value: true }];
      },
      now: () => t,
      ttlMs: 1000,
    });
    expect(await reader.get()).toEqual(defaultFlags());
    fail = false;
    t = 1000;
    expect((await reader.get()).booking).toBe(true);
    fail = true;
    t = 2000;
    expect((await reader.get()).booking).toBe(true); // keeps the last good value
  });

  it("shares one query between concurrent callers", async () => {
    const load = vi.fn(async () => [{ key: "booking", value: true }]);
    const reader = createFlagReader({ load, now: () => 0 });
    await Promise.all([reader.get(), reader.get(), reader.get()]);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
