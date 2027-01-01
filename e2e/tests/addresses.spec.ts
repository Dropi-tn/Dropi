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
  // Stop on the profile setup (#562) so the address book starts empty.
  await signIn(page, lang, { setup: "stay" });

  await page.goto("/app/addresses");
  await expect(page.getByText(m("addressesEmpty"))).toBeVisible();

  // Required fields are checked before anything is sent. An own address has no contact
  // fields (ADR 0025, #462): the recipient is typed on each order.
  await page.locator('a[href="/app/addresses/new"]').click();
  await expect(page.getByRole("link", { name: m("privacyLink") })).toHaveAttribute("href", `/privacy#${lang}`); // #84
  await expect(page.locator('svg[data-vignette="numberPlate"][aria-hidden="true"]')).toBeAttached(); // the form's scene (#695)
  await page.getByRole("button", { name: m("addressSave") }).click();
  for (const field of ["governorate", "landmark"]) {
    await expect(page.locator(`#${field}`)).toHaveAttribute("aria-invalid", "true");
  }
  await expect(page.locator("#recipientName, #recipientPhone")).toHaveCount(0);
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
  // While it saves, the button turns and keeps its name for screen readers (#695).
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/v1\/addresses$/, async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  const save = page.getByRole("button", { name: m("addressSave") });
  await save.click();
  await expect(save).toHaveAttribute("aria-busy", "true");
  expect(await save.evaluate((el) => getComputedStyle(el, "::after").animationName)).toBe("spin");
  release();

  await expect(page).toHaveURL(/\/app\/addresses\?done=saved$/);
  await expect(page.getByRole("status")).toHaveText(m("addressSaved"));
  const item = page.getByRole("listitem").filter({ hasText: m("addressLabelHome") });
  await expect(item).toContainText(`Ennasr 2, ${m("gov.ariana")}`);
  await expect(item).toContainText("En face de la pharmacie");

  // Edit: the form is filled with the saved values.
  await item.getByRole("link", { name: m("addressEdit") }).click();
  await expect(page.locator("#governorate")).toHaveValue("Ariana");
  await expect(page.locator("#area")).toHaveValue("Ennasr 2");
  await page.locator("#landmark").fill("Derrière la mosquée");
  await page.getByRole("button", { name: m("addressSave") }).click();
  await expect(page).toHaveURL(/\/app\/addresses\?done=saved$/);
  await expect(item).toContainText("Derrière la mosquée");

  // Delete asks for confirmation; cancel keeps the address.
  await item.getByRole("button", { name: m("addressDelete") }).click();
  await item.getByRole("button", { name: m("addressCancel") }).click();
  await expect(item).toBeVisible();
  await item.getByRole("button", { name: m("addressDelete") }).click();
  // The destructive step doesn't look like the harmless link next to it (#600).
  const color = (el: Element) => getComputedStyle(el).color;
  const confirm = item.getByRole("button", { name: m("addressDeleteConfirm") });
  expect(await confirm.evaluate(color)).not.toBe(await item.getByRole("link", { name: m("addressEdit") }).evaluate(color));
  await confirm.click();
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
  await expect(page).toHaveURL(/\/app\/sign-in\?next=%2Fapp%2Faddresses%2Fnew$/); // to come back after (#633)
});

test("address book: goes home when the config cannot be loaded", async ({ page, pageErrors: _ }) => {
  await page.route("**/api/v1/config", (route) =>
    route.fulfill({ status: 503, json: { error: "Unavailable.", code: "unavailable" } }),
  );
  await page.goto("/app/addresses");
  await expect(page).toHaveURL(/\/app\/?$/);
});
