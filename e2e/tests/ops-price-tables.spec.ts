import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures";
import { openConsolePage } from "./console";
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
  // The console opens on Today. Hosting drops the trailing slash (`trailingSlash: false`).
  await expect(page).toHaveURL(/\/ops\/?$/);
  await expect(page.getByRole("heading", { level: 1, name: m("today.title") })).toBeVisible();
  await openConsolePage(page, lang, "navPriceTables");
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

  // Edit two cells of the small-parcel, up-to-2-kg grid; a bad value blocks the save.
  const [north, south] = E2E_ZONES.map((z) => z[lang]);
  const sizes = ["Small", "Medium", "Large"] as const;
  const weights = ["W2", "W5", "W10", "W20"] as const;
  const cell = (from: string, to: string, size: (typeof sizes)[number] = "Small", weight: (typeof weights)[number] = "W2") =>
    page.getByLabel(m("cellLabel", { from, to, size: m(`size${size}`), weight: m(`weight${weight}`) }), { exact: true });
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

  // #466: both routes are priced, but only for small parcels up to 2 kg, so the table
  // can't be activated yet: the editor says how many prices are missing.
  const review = page.getByRole("button", { name: m("review") });
  const firstGap = m("cellLabel", { from: north, to: south, size: m("sizeSmall"), weight: m("weightW5") });
  // message() fills {placeholders} but not ICU plurals: take the `other` branch, as the app
  // does for 22 in every language (Arabic has no `many` branch in this message).
  const incomplete = m("incomplete", { example: firstGap }).replace(
    /\{n, plural, one \{[^}]*\} other \{([^}]*)\}\}/,
    (_, other: string) => other.replace("#", "22"),
  );
  await expect(page.getByRole("alert")).toHaveText(incomplete);
  await expect(review).toBeDisabled();
  // On a 320 px phone each weight tab stays one line, its label inside it (#618).
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  for (const weight of weights) {
    const tab = page.getByRole("tab", { name: m(`weight${weight}`), exact: true });
    const fit = await tab.evaluate((el) => ({
      spill: el.scrollWidth - el.clientWidth,
      height: el.getBoundingClientRect().height,
    }));
    expect(fit.spill, `${weight} label spills`).toBeLessThanOrEqual(0);
    expect(fit.height, `${weight} tab wraps its label`).toBeLessThan(48);
  }
  await page.setViewportSize(viewport);
  // Fill every size × weight of both routes, tab by tab (#467).
  for (const [s, size] of sizes.entries()) {
    await page.getByRole("tab", { name: m(`size${size}`), exact: true }).click();
    for (const [w, weight] of weights.entries()) {
      await page.getByRole("tab", { name: m(`weight${weight}`), exact: true }).click();
      await expect(page.getByRole("tab", { name: m(`weight${weight}`), exact: true })).toHaveAttribute("aria-selected", "true");
      if (size === "Small" && weight === "W2") continue; // already priced
      await cell(north, south, size, weight).fill(String(7 + s * 2 + w));
      await cell(south, north, size, weight).fill(String(8 + s * 2 + w));
    }
  }
  await page.getByRole("button", { name: m("save"), exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(m("saved"));
  await expect(page.getByRole("alert")).toHaveCount(0);

  // Review the differences (with the weight of each change), then activate.
  await review.click();
  const diff = page.getByRole("region", { name: m("diffTitle") });
  await expect(diff).toBeVisible();
  // The change list is shown only when another table is active, which depends on which
  // language project activated first; when it is shown, it has the weight column.
  if ((await diff.getByRole("table").count()) > 0) {
    await expect(diff.getByRole("columnheader", { name: m("diffColWeight") })).toBeVisible();
  }
  await diff.getByRole("button", { name: m("activate") }).click();
  await expect(page).toHaveURL(/\/ops\/price-tables\?activated=1$/);
  await expect(page.getByRole("status")).toHaveText(m("activated"));
  // Other language projects may activate their own draft right after: ours is no longer a draft.
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row).not.toContainText(m("statusDraft"));
  await expect(row.getByRole("cell").nth(1)).toHaveText("24"); // 2 routes × 3 sizes × 4 weights
});
