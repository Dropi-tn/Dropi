import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, setBookingFlag, test } from "./fixtures";
import { catalogs, signIn } from "./session";

// Address book (#138): sign in with a phone number (Auth emulator), then create,
// validate, edit and delete an address, in each language. No map is involved: the
// form works without one (the pin waits for the tile provider, ADR 0015).

/** The address book is behind the `booking` flag (default off): turn it on for this page only. */
const enableBooking = (page: Page) => setBookingFlag(page, true);

test("address book: create, validate, edit and delete", async ({ page, lang, pageErrors: _ }, testInfo) => {
  const m = (id: string) => catalogs[lang][`app.${id}`];
  await enableBooking(page);
  await signIn(page, lang);

  await page.locator('a[href="/app/addresses"]').click();
  await expect(page.getByText(m("addressesEmpty"))).toBeVisible();

  // Required fields are checked before anything is sent. The contact at the user's own
  // address is optional (ADR 0025, #462).
  await page.locator('a[href="/app/addresses/new"]').click();
  await page.getByRole("button", { name: m("addressSave") }).click();
  for (const field of ["governorate", "landmark"]) {
    await expect(page.locator(`#${field}`)).toHaveAttribute("aria-invalid", "true");
  }
  for (const field of ["recipientName", "recipientPhone"]) {
    await expect(page.locator(`#${field}`)).not.toHaveAttribute("aria-invalid", "true");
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
  await setBookingFlag(page, false);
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
