import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { catalogs, signIn } from "./session";

// Staff MFA (#104): when GET /v1/me says the session needs a second factor, the ops
// console shows the authenticator-app setup instead of any staff page. The API's
// refusal itself (403 mfa_required) is covered by the api-server tests; here /v1/me
// is rewritten for this page only, so no shared flag or role is changed.

async function asStaffWithoutMfa(page: Page) {
  await page.route("**/api/v1/me", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const me = await response.json();
    await route.fulfill({ response, json: { ...me, roles: [...me.roles, { role: "ops", shopId: null }], staffMfa: "required" } });
  });
}

test("ops console: staff without a second factor must set up an authenticator app", async ({
  page,
  lang,
  pageErrors: _,
}, testInfo) => {
  const m = (id: string) => catalogs[lang][`ops.${id}`];
  await signIn(page, lang);
  await asStaffWithoutMfa(page);
  let staffCalls = 0;
  page.on("request", (req) => {
    if (req.url().includes("/api/v1/ops/")) staffCalls++;
  });

  await page.goto("/ops/price-tables");
  await expect(page.getByRole("heading", { level: 1, name: m("mfaTitle") })).toBeVisible();
  await expect(page.getByText(m("mfaEnrolIntro"))).toBeVisible();
  await expect(page.getByRole("button", { name: m("mfaEnrolStart") })).toBeVisible();
  await expect(page.getByRole("heading", { name: m("priceTablesTitle") })).toHaveCount(0);
  expect(staffCalls, "no staff endpoint is called before MFA").toBe(0);

  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  await testInfo.attach(`axe-ops-mfa-${lang}.json`, { body: JSON.stringify(results.violations, null, 2) });
  expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
});
