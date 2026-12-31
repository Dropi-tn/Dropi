import AxeBuilder from "@axe-core/playwright";
import { expect, setBookingFlag, test } from "./fixtures";
import { message, signIn, smsCode } from "./session";

// Account settings (#166) on the real API (#165), Auth emulator and the throwaway
// Postgres: the language saved on the account, the data export download, and closing
// the account after a fresh SMS code (a wrong number is refused) and a confirmation.

test("account: language saved on the account, data export downloaded", async ({ page, lang, pageErrors: _ }) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  await setBookingFlag(page, true); // the "My addresses" link is behind `booking`
  const phone = await signIn(page, lang);
  await page.getByRole("link", { name: t("account.title") }).click();
  await expect(page).toHaveURL(/\/app\/account$/);
  await expect(page.getByRole("heading", { level: 1, name: t("account.title") })).toBeVisible();
  await expect(page.locator('svg[data-vignette="idCard"][aria-hidden="true"]')).toBeAttached(); // its scene (#693)
  await expect(page.getByRole("link", { name: t("privacyLink") })).toHaveAttribute("href", `/privacy#${lang}`); // #84
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // The name, given once (#496): saved on the account and shown again after a reload.
  const nameField = page.getByLabel(t("account.nameLabel"));
  await nameField.fill("Amel Ben Salah");
  const named = page.waitForResponse((r) => r.url().endsWith("/api/v1/me") && r.request().method() === "PATCH");
  await page.getByRole("button", { name: t("account.nameSave") }).click();
  expect(((await (await named).json()) as { name: string }).name).toBe("Amel Ben Salah");
  await expect(page.getByText(t("account.nameSaved"))).toBeVisible();
  await page.reload();
  await expect(page.getByLabel(t("account.nameLabel"))).toHaveValue("Amel Ben Salah");

  // Another language: the app switches and the choice is stored on the account.
  const other = lang === "en" ? "fr" : "en";
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/v1/me") && r.request().method() === "PATCH");
  await page.locator(`input[name=lang][value=${other}]`).check();
  const answer = await saved;
  expect(answer.status()).toBe(200);
  expect(((await answer.json()) as { lang: string }).lang).toBe(other);
  await expect(page.locator("html")).toHaveAttribute("lang", other);
  await expect(page.getByRole("status").filter({ hasText: message(other, "app.account.langSaved") })).toBeVisible();
  await page.locator(`input[name=lang][value=${lang}]`).check();
  await expect(page.locator("html")).toHaveAttribute("lang", lang);

  // My addresses (#463): the account links to the address book.
  await page.getByRole("link", { name: t("account.addressesLink") }).click();
  await expect(page).toHaveURL(/\/app\/addresses$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/account$/);

  // Export: a JSON file with the account in it.
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: t("account.exportButton") }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^dropi-\d{4}-\d{2}-\d{2}\.json$/);
  const body = JSON.parse(await (await import("node:fs/promises")).readFile((await file.path())!, "utf8")) as Record<
    string,
    unknown
  >;
  expect(JSON.stringify(body)).toContain(phone);
});

test("account: closing needs the account's own SMS code, then a confirmation", async ({ page, lang, pageErrors: _ }) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  const phone = await signIn(page, lang);
  await page.goto("/app/account");
  await page.getByRole("button", { name: t("account.deleteButton") }).click();

  // Another number is refused.
  const other = `2${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`; // unique: projects run in parallel
  await page.locator("#phone").fill(other);
  await page
    .getByRole("group", { name: t("account.reauthTitle") })
    .locator("form button[type=submit]")
    .click();
  await expect(page.locator("#code")).toBeVisible();
  await page.locator("#code").fill(await smsCode(`+216${other}`));
  await expect(page.getByText(t("reauthOtherNumber"))).toBeVisible();

  // The account's own number: the confirmation opens, "keep" is focused and keeps it.
  await page.getByRole("button", { name: t("changeNumber") }).click();
  await page.locator("#phone").fill(phone.replace("+216", ""));
  await page
    .getByRole("group", { name: t("account.reauthTitle") })
    .locator("form button[type=submit]")
    .click();
  await expect(page.locator("#code")).toBeVisible();
  await page.locator("#code").fill(await smsCode(phone));
  const dialog = page.getByRole("dialog", { name: t("account.confirmTitle") });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: t("account.deleteKeep") })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Again, and this time confirm.
  await page.getByRole("button", { name: t("account.deleteButton") }).click();
  await page.locator("#phone").fill(phone.replace("+216", ""));
  await page
    .getByRole("group", { name: t("account.reauthTitle") })
    .locator("form button[type=submit]")
    .click();
  await expect(page.locator("#code")).toBeVisible();
  await page.locator("#code").fill(await smsCode(phone));
  await dialog.getByRole("button", { name: t("account.confirmYes") }).click();
  await expect(page.getByRole("heading", { name: t("account.closedTitle") })).toBeVisible();

  // Signed out: the app shows the sign-in screen.
  await page.goto("/app/");
  await expect(page.getByRole("link", { name: t("signInCta") })).toBeVisible();
});

test("account: a stale sign-in asks for the SMS code again (#417)", async ({ page, lang, pageErrors: _ }) => {
  const t = (id: string, values?: Record<string, string | number>) => message(lang, `app.${id}`, values);
  const phone = await signIn(page, lang);
  await page.goto("/app/account");
  // The API refuses once as if the re-authentication were more than 5 minutes old.
  let refused = false;
  await page.route("**/api/v1/me/deletion", async (route) => {
    if (refused) return route.fallback();
    refused = true;
    return route.fulfill({
      status: 401,
      json: { code: "unauthenticated", error: "Confirm it's you.", details: { reason: "reauth_required" } },
    });
  });
  const confirmWithCode = async () => {
    await page.locator("#phone").fill(phone.replace("+216", ""));
    await page
      .getByRole("group", { name: t("account.reauthTitle") })
      .locator("form button[type=submit]")
      .click();
    await expect(page.locator("#code")).toBeVisible();
    await page.locator("#code").fill(await smsCode(phone));
  };
  await page.getByRole("button", { name: t("account.deleteButton") }).click();
  await confirmWithCode();
  const dialog = page.getByRole("dialog", { name: t("account.confirmTitle") });
  await dialog.getByRole("button", { name: t("account.confirmYes") }).click();
  await expect(page.getByText(t("account.reauthExpired"))).toBeVisible();
  await expect(page.locator("#phone")).toBeVisible();
  await confirmWithCode();
  await dialog.getByRole("button", { name: t("account.confirmYes") }).click();
  await expect(page.getByRole("heading", { name: t("account.closedTitle") })).toBeVisible();
});
