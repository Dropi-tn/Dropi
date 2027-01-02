import { afterEach, describe, expect, it, vi } from "vitest";
import { courierNav } from "./page-transition";

// The fallbacks of the page transition (#652): every case where it must just navigate.
const g = globalThis as unknown as Record<string, unknown>;
const setUp = ({ api = true, reduced = false, path = "/app/orders" } = {}) => {
  const startViewTransition = vi.fn();
  g.document = { startViewTransition: api ? startViewTransition : undefined, documentElement: { dir: "ltr" } };
  g.window = { location: { pathname: path, search: "" }, matchMedia: () => ({ matches: reduced }) };
  return startViewTransition;
};

afterEach(() => {
  delete g.document;
  delete g.window;
});

describe("courier page transition (#652)", () => {
  const nav = courierNav("/app", 500);

  it("just navigates without the View Transitions API, or with reduced motion", () => {
    for (const env of [{ api: false }, { reduced: true }]) {
      const start = setUp(env);
      const navigate = vi.fn();
      nav(navigate, "/account", undefined);
      expect(navigate).toHaveBeenCalledWith("/account", undefined);
      expect(start).not.toHaveBeenCalled();
    }
  });

  it("leaves redirects and the current page alone", () => {
    const start = setUp();
    const navigate = vi.fn();
    nav(navigate, "/sign-in", { replace: true });
    nav(navigate, "/orders", undefined); // already there
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(start).not.toHaveBeenCalled();
  });
});
