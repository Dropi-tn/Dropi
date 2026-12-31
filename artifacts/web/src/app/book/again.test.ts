import { describe, expect, it } from "vitest";
import { againState, readAgain } from "./again";

describe("send again (#622)", () => {
  const id = "cccccccc-0000-4000-8000-000000000001";
  it("carries the order id only", () => {
    expect(againState(id)).toEqual({ bookAgain: id });
    expect(readAgain(againState(id))).toBe(id);
  });
  it("ignores any other history state", () => {
    for (const state of [null, undefined, "x", {}, { bookFrom: "size" }, { bookAgain: 3 }, { bookAgain: "../me" }])
      expect(readAgain(state)).toBeNull();
  });
});
