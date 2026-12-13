import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures";
import { catalogs, message, signIn, uidOf } from "./session";
import { E2E_ZONES, grantRole, hasDatabase, seedZones } from "./staff";

// Ops console (#141): a staff member creates a draft price table, edits the grid
// (an invalid price is refused before anything is sent), saves, reviews the
// differences with the active table and activates it. Without an ops role, /ops
// shows "staff only" and the customer home has no link to it.
// Needs the emulators' DATABASE_URL to grant the role (CI: the job's throwaway Postgres).
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to grant the ops role");

test("ops console: a customer without an ops role is refused", async ({ page, lang, pageErrors: _ }) => {
  await signIn(page, lang);
  await expect(page.getByRole("link", { name: catalogs[lang]["app.opsConsole"] })).toHaveCount(0);
  await page.goto("/ops/");
  await expect(page.getByRole("heading", { name: catalogs[lang]["ops.notStaffTitle"] })).toBeVisible();
});

test("ops console: edit and activate a price table", async ({ page, lang, pageErrors: _ }, testInfo) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.${id}`, values);
  seedZones();
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");

  // The customer home links staff to the console (roles are read from the API on each request).
  await page.reload();
  await page.getByRole("link", { name: catalogs[lang]["app.opsConsole"] }).click();
  await expect(page).toHaveURL(/\/ops\/orders/); // the console opens on orders (#159)
  await page
    .getByRole("navigation")
    .getByRole("link", { name: m("navPriceTables") })
    .click();
  await expect(page).toHaveURL(/\/ops\/price-tables$/);
  await expect(page.getByRole("heading", { level: 1, name: m("priceTablesTitle") })).toBeVisible();

  // A new empty draft (not a copy, so the grid starts empty whatever is active).
  const name = `E2E ${lang} ${Date.now()}`;
  await page.getByRole("button", { name: m("newDraftCreate") }).click();
  await expect(page.locator("#draftName")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#draftName")).toBeFocused();
  await page.locator("#draftName").fill(name);
  const copy = page.getByRole("checkbox");
  if (await copy.count()) await copy.uncheck();
  await page.getByRole("button", { name: m("newDraftCreate") }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();

  // Edit two cells of the small-parcel grid; a bad value blocks the save.
  const [north, south] = E2E_ZONES.map((z) => z[lang]);
  const cell = (from: string, to: string) => page.getByLabel(m("cellLabel", { from, to, size: m("sizeSmall") }), { exact: true });
  await cell(north, south).fill("7,5");
  await cell(south, north).fill("abc");
  await expect(cell(south, north)).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText(m("unsaved"))).toBeVisible();
  await page.getByRole("button", { name: m("save"), exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("7.500"); // the plural message (ICU) gives the expected format
  await expect(cell(south, north)).toBeFocused();
  await cell(south, north).fill("8");
  await page.getByRole("button", { name: m("save"), exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(m("saved"));
  await expect(cell(north, south)).toHaveValue("7,5"); // what the user typed stays; the server has 7500 millimes

  // The page itself never scrolls sideways on a phone; only the grid does (inside its box).
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page wider than the viewport").toBeLessThanOrEqual(0);

  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id);
  await testInfo.attach(`axe-ops-editor-${lang}.json`, { body: JSON.stringify(results.violations, null, 2) });
  expect(blocking, "serious/critical axe violations in the price table editor").toEqual([]);

  // Review the differences. #466: the API activates a table only when every route it prices
  // has every size × weight; this editor edits the up-to-2-kg grid only until #467 adds the
  // weight tabs, so activation is refused (409 incomplete) and the table stays a draft.
  await page.getByRole("button", { name: m("review") }).click();
  const review = page.getByRole("region", { name: m("diffTitle") });
  await expect(review).toBeVisible();
  await review.getByRole("button", { name: m("activate") }).click();
  await expect(review.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/ops\/price-tables\/[0-9a-f-]{36}$/);
  await page.getByRole("link", { name: m("editorBack") }).click();
  await expect(page.getByRole("row").filter({ hasText: name })).toContainText(m("statusDraft"));
});
