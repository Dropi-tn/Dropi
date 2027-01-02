import AxeBuilder from "@axe-core/playwright";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test, type Lang } from "./fixtures";
import { message } from "./session";

// Accessibility (#72): axe (WCAG 2.1 A/AA rules) on the public screens in each language.
// Serious and critical violations fail, except known ones listed in BASELINE with their
// tracking issue (empty at the start: there were none on 2026-12-10). Moderate and minor
// findings are attached to the report, not failed.
const BASELINE: Record<string, string> = {};

async function expectNoSeriousViolations(page: Page, testInfo: TestInfo, label: string) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const summary = results.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    nodes: v.nodes.length,
    targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")),
  }));
  await testInfo.attach(`axe-${label}.json`, { body: JSON.stringify(summary, null, 2), contentType: "application/json" });
  const blocking = summary.filter((v) => (v.impact === "serious" || v.impact === "critical") && !(v.id in BASELINE));
  expect(blocking, `serious/critical axe violations on ${label} (see the attached axe-${label}.json)`).toEqual([]);
}

async function chooseLanguage(page: Page, lang: Lang) {
  await page.goto("/");
  await page.locator(`[data-lang="${lang}"]`).first().click();
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
}

test("landing page: no serious or critical axe violations", async ({ page, lang, pageErrors: _ }, testInfo) => {
  await chooseLanguage(page, lang);
  await expectNoSeriousViolations(page, testInfo, `landing-${lang}`);
});

// WCAG 2.2 target size (SC 2.5.8, #392): every control at least 24×24 px, or spaced so.
// Lighthouse checks it too (#45); this catches it on the narrowest phones we support.
for (const width of [320, 360]) {
  test(`landing page: tap targets of at least 24 px at ${width} px (#392)`, async ({ page, lang, pageErrors: _ }) => {
    await page.setViewportSize({ width, height: 740 });
    await chooseLanguage(page, lang);
    const results = await new AxeBuilder({ page }).withRules(["target-size"]).analyze();
    expect(results.violations.flatMap((v) => v.nodes.map((n) => n.target.join(" ")))).toEqual([]);
  });
}

test("terms of service page: no serious or critical axe violations (#150)", async ({ page, lang, pageErrors: _ }, testInfo) => {
  await page.goto(`/terms#${lang}`);
  await expect(page.locator(`section#${lang} h2`)).toBeVisible();
  await expectNoSeriousViolations(page, testInfo, `terms-${lang}`);
});

test("privacy notice page: no serious or critical axe violations (#84)", async ({ page, lang, pageErrors: _ }, testInfo) => {
  await page.goto(`/privacy#${lang}`);
  await expect(page.locator(`section#${lang} h2`)).toBeVisible();
  await expectNoSeriousViolations(page, testInfo, `privacy-${lang}`);
});

test("customer app sign-in: no serious or critical axe violations", async ({ page, lang, pageErrors: _ }, testInfo) => {
  await chooseLanguage(page, lang); // the app opens in the language chosen on the landing page
  await page.goto("/app/sign-in");
  await expect(page.locator("#phone")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  // The privacy notice is one tap away where the app collects personal data (#84).
  await expect(page.locator(`a[href="/privacy#${lang}"]`)).toBeVisible();
  await expectNoSeriousViolations(page, testInfo, `app-sign-in-${lang}`);
});

test("phone verification after an email sign-up links to the privacy notice (#84)", async ({
  page,
  lang,
  pageErrors: _,
}, testInfo) => {
  const t = (id: string) => message(lang, `app.${id}`);
  await chooseLanguage(page, lang);
  await page.goto("/app/sign-in");
  await page.getByRole("tab", { name: t("tabEmail") }).click();
  await page.getByRole("button", { name: t("toSignUp") }).click();
  await page.locator("#email").fill(`privacy-${lang}-${Date.now()}-${testInfo.workerIndex}@example.com`);
  await page.locator("#password").fill("e2e-password-123");
  await page.getByRole("button", { name: t("emailSignUp"), exact: true }).click();
  await expect(page).toHaveURL(/\/app\/verify-phone$/); // a new email account has no number yet (ADR 0016)
  await expect(page.locator('svg[data-vignette="sms"][aria-hidden="true"]')).toBeAttached(); // the title's scene (#681)
  await expect(page.getByRole("link", { name: t("privacyLink") })).toHaveAttribute("href", `/privacy#${lang}`);
  await expectNoSeriousViolations(page, testInfo, `app-verify-phone-${lang}`);
});
