import { describe, expect, it } from "vitest";
import { reportFromError, reportFromRejection } from "./error-reporter";

// #197: what the web apps send for an uncaught error. Nothing typed by the user.
const origin = "https://dropi-tn.web.app";

describe("error reports (#197)", () => {
  it("keeps only the path of our own script, without query or origin", () => {
    const report = reportFromError(
      { message: "TypeError: x is undefined", filename: `${origin}/web-assets/app-1.js?v=2`, lineno: 3, colno: 40 },
      "app",
      origin,
      "ar",
    );
    expect(report).toEqual({
      kind: "error",
      message: "TypeError: x is undefined",
      surface: "app",
      source: "/web-assets/app-1.js",
      line: 3,
      column: 40,
      lang: "ar",
    });
  });

  it("passes another origin through as-is so the server drops it", () => {
    const report = reportFromError(
      { message: "boom", filename: "chrome-extension://abc/c.js", lineno: 1, colno: 1 },
      "ops",
      origin,
      "fr",
    );
    expect(report.source).toBe("chrome-extension://abc/c.js");
  });

  it("an unhandled rejection sends the error name and message only, capped at 500", () => {
    expect(reportFromRejection(new RangeError("bad"), "app", "en")).toEqual({
      kind: "unhandledrejection",
      message: "RangeError: bad",
      surface: "app",
      lang: "en",
    });
    expect(reportFromRejection({ form: { email: "a@b.tn" } }, "app", "en").message).toBe("Unhandled rejection");
    expect(reportFromRejection("x".repeat(900), "app", "xx")).toEqual({
      kind: "unhandledrejection",
      message: "x".repeat(500),
      surface: "app",
    });
  });
});
