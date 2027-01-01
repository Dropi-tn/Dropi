import { expect, setBookingFlag, test } from "./fixtures";
import { catalogs, message, signIn, uidOf } from "./session";
import { grantRole, hasDatabase } from "./staff";

// The browser tab is named after the page (#696), in the page's language, without personal data.

test("app: each page names its tab, which follows the language and never keeps the last page's name", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = (id: string, l = lang) => catalogs[l][`app.${id}`];
  await setBookingFlag(page, true);
  await page.goto("/app/sign-in");
  await expect(page).toHaveTitle(/^.+ · Dropi$/);
  await signIn(page, lang);
  // The greeting holds the person's name; the tab does not.
  await expect(page).toHaveTitle(`${m("nav.home")} · Dropi`);
  for (const [path, id] of [
    ["/app/orders", "orders"],
    ["/app/addresses", "addresses"],
    ["/app/account", "account.title"],
  ] as const) {
    await page.goto(path);
    await expect(page).toHaveTitle(`${m(id)} · Dropi`);
  }
  // Inside the app, without a page load.
  await page
    .getByRole("link", { name: m("nav.orders"), exact: true })
    .filter({ visible: true })
    .click();
  await expect(page).toHaveTitle(`${m("orders")} · Dropi`);
  const other = lang === "en" ? "fr" : "en";
  await page.getByRole("button", { name: other.toUpperCase(), exact: true }).click();
  await expect(page).toHaveTitle(`${m("orders", other)} · Dropi`);
  // A page without a heading: the plain name.
  await page.evaluate(() => history.pushState(null, "", "/app/no-such-page"));
  await expect(page.locator('svg[data-vignette="deadEnd"]')).toBeAttached();
  await expect(page).toHaveTitle("Dropi");
});

test("console: each page names its tab", async ({ page, lang, pageErrors: _ }) => {
  test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to grant the ops role");
  const m = (id: string) => message(lang, `ops.${id}`);
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");
  for (const [path, id] of [
    ["/ops/", "today.title"],
    ["/ops/orders", "orders.title"],
    ["/ops/cash", "cash.title"],
    ["/ops/shops", "shops.title"],
    ["/ops/couriers", "couriers.title"],
  ] as const) {
    await page.goto(path);
    await expect(page).toHaveTitle(`${m(id)} · Dropi ops`);
  }
});
