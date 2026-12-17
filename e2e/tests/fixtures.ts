import { test as base, expect, type Page } from "@playwright/test";

export type Lang = "fr" | "ar" | "en";

// Shared fixtures (#71):
// - `lang`: the project's language (playwright.config.ts metadata);
// - every page records uncaught errors and CSP violations (the CSP is enforced, #359)
//   and the test fails if any occurred;
// - each test gets its own client address (X-Forwarded-For; loopback is a trusted
//   proxy), so the waitlist's per-IP limit (#120) never couples tests together;
// - stubbed routes are removed at the end of each test without throwing.
let nextIp = Math.floor(Math.random() * 500);
const testIp = () => {
  const n = nextIp++ % 762;
  return `${["192.0.2", "198.51.100", "203.0.113"][Math.floor(n / 254)]}.${(n % 254) + 1}`;
};

export const test = base.extend<{ lang: Lang; pageErrors: string[] }>({
  // A route handler still waiting on `route.fetch()` when a test ends would throw
  // "Test ended" and fail the run: stop all routes, ignoring those errors, first.
  page: async ({ page }, use) => {
    await use(page);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  },
  // Playwright reads fixture dependencies from this destructuring: it must be `{}`.
  // eslint-disable-next-line no-empty-pattern
  lang: async ({}, use, testInfo) => {
    await use((testInfo.project.metadata.lang as Lang | undefined) ?? "fr");
  },
  pageErrors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.setExtraHTTPHeaders({ "X-Forwarded-For": testIp() });
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (e) => {
        const all = JSON.parse(sessionStorage.getItem("cspViolations") ?? "[]") as string[];
        all.push(`${e.violatedDirective} ${e.blockedURI || "inline"}`);
        sessionStorage.setItem("cspViolations", JSON.stringify(all));
      });
    });
    await use(errors);
    expect(errors, "uncaught page errors").toEqual([]);
  },
});

/** CSP violations seen by this tab so far. */
export async function cspViolations(page: Page): Promise<string[]> {
  return page.evaluate(() => JSON.parse(sessionStorage.getItem("cspViolations") ?? "[]") as string[]);
}

export { expect };

/**
 * Forces the `booking` flag the app reads from /api/v1/config, for this page only. The
 * server's own flag may be on (the booking journey turns it on in the database, #155),
 * so tests about the "off" state stub it off instead of relying on the default.
 */
export async function setBookingFlag(page: Page, booking: boolean) {
  await page.route("**/api/v1/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), booking } });
  });
}
