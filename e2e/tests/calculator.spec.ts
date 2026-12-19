import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import copy from "../../artifacts/dropi/src/copy";
import { cspViolations, expect, test, type Lang } from "./fixtures";

// Time calculator on the landing page (#125, spec #123): live result, clamping, the
// signup that really POSTs to /api/waitlist (emulator -> throwaway Postgres), errors
// with retry, and focus handling. Numbers: 6 parcels × (40 + 20 + 40) min ÷ 60 = 10.0 h.

const t = (lang: Lang, key: string, values: Record<string, string | number> = {}) =>
  copy[lang][key].replace(/\{(\w+)\}/g, (_, k: string) => String(values[k]));
const hours = (lang: Lang, h: string) => (lang === "fr" ? h.replace(".", ",") : h);

async function openCalculator(page: Page, lang: Lang) {
  await page.goto("/");
  await page.locator(`[data-lang="${lang}"]`).first().click();
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  const opener = page.locator("#time-calculator [data-open-calculator]").first();
  await opener.click();
  await expect(page.locator("#calculator-dialog")).toBeVisible();
  return opener;
}

test("calculator: live result, recipient toggle, clamping, zero result, focus", async ({ page, lang, pageErrors: _ }) => {
  const opener = await openCalculator(page, lang);
  await expect(page.locator("#calculator-dialog-title")).toBeFocused();
  await expect(page.locator("#calculator-hours")).toHaveText(hours(lang, "10.0"));
  await expect(page.locator("#calculator-result-heading")).toHaveText(
    t(lang, "calculatorResultTemplate", { hours: hours(lang, "10.0") }),
  );

  // The privacy notice is linked next to the signup, in the chosen language (#84).
  const privacy = page.locator("#calculator-dialog a[data-privacy-link]");
  await expect(privacy).toBeVisible();
  await expect(privacy).toHaveText(t(lang, "privacyLink"));
  await expect(privacy).toHaveAttribute("href", `/privacy#${lang}`);

  // + on parcels: 7 × 100 ÷ 60 = 11.7
  await page.locator('[data-step-target="parcels-per-year"][data-step="1"]').click();
  await expect(page.locator("#calculator-hours")).toHaveText(hours(lang, "11.7"));

  // The recipient does not travel: 7 × 60 ÷ 60 = 7.0, and the field hides.
  await page.locator('input[name="recipientMoves"][value="no"]').check({ force: true });
  await expect(page.locator("#calculator-hours")).toHaveText(hours(lang, "7.0"));
  await expect(page.locator("#recipient-trip-field")).toBeHidden();
  await expect(page.locator("#recipient-formula")).toHaveText(t(lang, "noRecipientFormula"));

  // Out of range: clamped on blur with a notice, which goes at the next edit.
  await page.locator("#parcels-per-year").fill("999");
  await page.locator("#waiting-minutes").focus();
  await expect(page.locator("#parcels-per-year")).toHaveValue("200");
  await expect(page.locator("#parcels-per-year-notice")).toHaveText(t(lang, "clampNotice", { value: 200, min: 0, max: 200 }));
  await expect(page.locator('[data-step-target="parcels-per-year"][data-step="1"]')).toBeDisabled();
  await page.locator('[data-step-target="parcels-per-year"][data-step="-1"]').click();
  await expect(page.locator("#parcels-per-year-notice")).toBeHidden();

  // Zero parcels: the reassuring message instead of "0 hours".
  await page.locator("#parcels-per-year").fill("0");
  await page.locator("#waiting-minutes").focus();
  await expect(page.locator("#calculator-result-heading")).toHaveText(t(lang, "zeroResult"));

  // The formula is behind a toggle (usability test, #123).
  await expect(page.locator("#annual-formula")).toBeHidden();
  await page.getByText(t(lang, "formulaToggle")).click();
  await expect(page.locator("#annual-formula")).toBeVisible();

  const axe = await new AxeBuilder({ page }).include("#calculator-dialog").analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);

  // Escape closes; focus goes back to the button that opened it; answers are kept.
  await page.keyboard.press("Escape");
  await expect(page.locator("#calculator-dialog")).toBeHidden();
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(page.locator("#parcels-per-year")).toHaveValue("0");
  expect(await cspViolations(page)).toEqual([]);
});

test("calculator: signup validates, really POSTs the answers, and shows the summary", async ({ page, lang, pageErrors: _ }) => {
  await openCalculator(page, lang);
  const submit = page.locator("#calculator-signup-submit");
  await submit.click();
  await expect(page.locator("#calculator-first-name")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#calculator-signup-message")).toHaveText(t(lang, "firstNameError"));
  await page.locator("#calculator-first-name").fill("Amira");
  await expect(page.locator("#calculator-first-name")).not.toHaveAttribute("aria-invalid", "true");
  await page.locator("#calculator-email").fill("not-an-email");
  await submit.click();
  await expect(page.locator("#calculator-email")).toHaveAttribute("aria-invalid", "true");
  await page.locator("#calculator-email").fill(`calc-${lang}-${Date.now()}@example.com`);
  await submit.click();
  await expect(page.locator("#sender-city")).toHaveAttribute("aria-invalid", "true");
  await page.locator("#sender-city").selectOption("Ariana");

  const [request, response] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith("/api/waitlist") && r.method() === "POST"),
    page.waitForResponse((r) => r.url().endsWith("/api/waitlist") && r.request().method() === "POST"),
    submit.click(),
  ]);
  expect(response.status()).toBe(201);
  const body = request.postDataJSON() as Record<string, unknown>;
  expect(body).toMatchObject({
    tag: "time-calculator",
    firstName: "Amira",
    lang,
    sendReport: false,
    report: {
      method: "post",
      parcelsPerYear: 6,
      senderTripMinutes: 40,
      waitingMinutes: 20,
      recipientMoves: true,
      recipientTripMinutes: 40,
      city: "Ariana",
    },
  });

  await expect(page.locator("#calculator-success-title")).toHaveText(t(lang, "calculatorSuccessTitle", { name: "Amira" }));
  await expect(page.locator("#calculator-success-title")).toBeFocused();
  await expect(page.locator("#calculator-success-hours")).toHaveText(
    t(lang, "calculatorSuccessHours", { hours: hours(lang, "10.0") }),
  );
  await expect(page.locator("#calculator-signup-form")).toBeHidden();
  await page.locator("#calculator-success-close").click();
  await expect(page.locator("#calculator-dialog")).toBeHidden();
});

test("calculator: a server error keeps the answers and offers a retry", async ({ page, lang, pageErrors: _ }) => {
  await openCalculator(page, lang);
  let calls = 0;
  await page.route("**/api/waitlist", async (route) => {
    calls++;
    if (calls === 1) return route.fulfill({ status: 503, json: { error: "unavailable" } });
    return route.fallback();
  });
  await page.locator("#calculator-first-name").fill("Sami");
  await page.locator("#calculator-email").fill(`retry-${lang}-${Date.now()}@example.com`);
  await page.locator("#sender-city").selectOption("Tunis");
  await page.locator("#calculator-signup-submit").click();
  await expect(page.locator("#calculator-signup-message")).toContainText(t(lang, "calculatorServerError"));
  await expect(page.locator("#calculator-first-name")).toHaveValue("Sami");
  await page.getByRole("button", { name: t(lang, "calculatorRetry") }).click();
  await expect(page.locator("#calculator-success-title")).toHaveText(t(lang, "calculatorSuccessTitle", { name: "Sami" }));
  expect(calls).toBe(2);
});
