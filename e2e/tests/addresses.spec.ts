import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test, type Lang } from "./fixtures";

// Address book (#138): sign in with a phone number (Auth emulator), then create,
// validate, edit and delete an address, in each language. No map is involved: the
// form works without one (the pin waits for the tile provider, ADR 0015).
const AUTH_EMULATOR = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:9099"}`;

const catalogs = Object.fromEntries(
  (["fr", "ar", "en"] as const).map((lang) => [
    lang,
    JSON.parse(readFileSync(new URL(`../../lib/i18n/catalogs/${lang}.json`, import.meta.url), "utf8")) as Record<string, string>,
  ]),
) as Record<Lang, Record<string, string>>;

async function smsCode(e164: string): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const res = await fetch(`${AUTH_EMULATOR}/emulator/v1/projects/demo-dropi/verificationCodes`);
    const { verificationCodes = [] } = (await res.json()) as { verificationCodes?: { phoneNumber: string; code: string }[] };
    const code = verificationCodes.filter((c) => c.phoneNumber === e164).at(-1)?.code;
    if (code) return code;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no verification code for ${e164}`);
}

/** The address book is behind the `booking` flag (default off): turn it on for this page only. */
async function enableBooking(page: Page) {
  await page.route("**/api/v1/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), booking: true } });
  });
}

async function signIn(page: Page, lang: Lang) {
  await page.goto("/");
  await page.locator(`[data-lang="${lang}"]`).first().click(); // the app opens in this language
  await page.goto("/app/sign-in");
  const national = `2${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
  await page.locator("#phone").fill(national);
  await page.locator("form button[type=submit]").click();
  await expect(page.locator("#code")).toBeVisible();
  await page.locator("#code").fill(await smsCode(`+216${national}`)); // six digits submit by themselves
  await expect(page.getByRole("button", { name: catalogs[lang]["app.signOut"] })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
}

test("address book: create, validate, edit and delete", async ({ page, lang, pageErrors: _ }, testInfo) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  await enableBooking(page);
  await signIn(page, lang);

  await page.locator('a[href="/app/addresses"]').click();
  await expect(page.getByText(m("addressesEmpty"))).toBeVisible();

  // Required fields are checked before anything is sent.
  await page.locator('a[href="/app/addresses/new"]').click();
  await page.getByRole("button", { name: m("addressSave") }).click();
  for (const field of ["governorate", "landmark", "recipientName", "recipientPhone"]) {
    await expect(page.locator(`#${field}`)).toHaveAttribute("aria-invalid", "true");
  }
  await expect(page.locator("#governorate")).toBeFocused(); // the first invalid field

  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id);
  await testInfo.attach(`axe-address-form-${lang}.json`, { body: JSON.stringify(results.violations, null, 2) });
  expect(blocking, "serious/critical axe violations on the address form").toEqual([]);

  // Create (no map pin, no zone).
  await page.getByRole("button", { name: m("addressLabelHome") }).click();
  await page.locator("#governorate").selectOption("Ariana");
  await page.locator("#area").fill("Ennasr 2");
  await page.locator("#landmark").fill("En face de la pharmacie");
  await page.locator("#recipientName").fill("Amira");
  await page.locator("#recipientPhone").fill("1234");
  await page.getByRole("button", { name: m("addressSave") }).click();
  await expect(page.getByText(m("addressPhoneInvalid"))).toBeVisible();
  await page.locator("#recipientPhone").fill("20 123 456");
  await page.getByRole("button", { name: m("addressSave") }).click();

  await expect(page).toHaveURL(/\/app\/addresses\?done=saved$/);
  await expect(page.getByRole("status")).toHaveText(m("addressSaved"));
  const item = page.getByRole("listitem").filter({ hasText: m("addressLabelHome") });
  await expect(item).toContainText(`Ennasr 2, ${m("gov.ariana")}`);
  await expect(item).toContainText("En face de la pharmacie");
  await expect(item).toContainText("+216 20 123 456");

  // Edit: the form is filled with the saved values.
  await item.getByRole("link", { name: m("addressEdit") }).click();
  await expect(page.locator("#recipientPhone")).toHaveValue("20123456");
  await expect(page.locator("#governorate")).toHaveValue("Ariana");
  await page.locator("#landmark").fill("Derrière la mosquée");
  await page.getByRole("button", { name: m("addressSave") }).click();
  await expect(page).toHaveURL(/\/app\/addresses\?done=saved$/);
  await expect(item).toContainText("Derrière la mosquée");

  // Delete asks for confirmation; cancel keeps the address.
  await item.getByRole("button", { name: m("addressDelete") }).click();
  await item.getByRole("button", { name: m("addressCancel") }).click();
  await expect(item).toBeVisible();
  await item.getByRole("button", { name: m("addressDelete") }).click();
  await item.getByRole("button", { name: m("addressDeleteConfirm") }).click();
  await expect(page.getByRole("status")).toHaveText(m("addressDeleted"));
  await expect(page.getByText(m("addressesEmpty"))).toBeVisible();
});

test("address book: hidden while the booking flag is off", async ({ page, lang, pageErrors: _ }) => {
  await signIn(page, lang);
  await expect(page.locator('a[href="/app/addresses"]')).toHaveCount(0);
  await page.goto("/app/addresses/new");
  await expect(page).toHaveURL(/\/app\/?$/);
});

test("address book: signed out goes to sign-in", async ({ page, pageErrors: _ }) => {
  await enableBooking(page);
  await page.goto("/app/addresses/new");
  await expect(page).toHaveURL(/\/app\/sign-in$/);
});

test("address book: goes home when the config cannot be loaded", async ({ page, pageErrors: _ }) => {
  await page.route("**/api/v1/config", (route) =>
    route.fulfill({ status: 503, json: { error: "Unavailable.", code: "unavailable" } }),
  );
  await page.goto("/app/addresses");
  await expect(page).toHaveURL(/\/app\/?$/);
});
