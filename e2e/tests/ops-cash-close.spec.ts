import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { message, signIn, uidOf } from "./session";
import { deliverForCash, grantRole, hasDatabase, seedOpsOrder } from "./staff";

// Daily close per courier in the console (#451) on the real API (#180) and the throwaway
// Postgres: one ops member records the courier's cash and declares the handover; the same
// person cannot confirm it; a second person with a different count is refused; the same
// count closes the day, with no difference.
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to seed a delivered order and grant the ops role");
test.describe.configure({ timeout: 180_000 });

const FLAGS_TTL_MS = 60_000; // the API's settings cache (lib/flags/reader.ts)
let flagSetAt = 0;

const axeSerious = async (page: Page, include?: string) => {
  const builder = new AxeBuilder({ page });
  const result = await (include ? builder.include(include) : builder).analyze();
  return result.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id);
};

test("cash close: declare, refuse the same person and a different count, confirm", async ({
  page,
  browser,
  lang,
  pageErrors: _,
}, testInfo) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.${id}`, values);
  const { code, courier } = seedOpsOrder(`${testInfo.project.name}-close`);
  deliverForCash(code, courier, { ledger: true });
  flagSetAt ||= Date.now();
  const declarer = await signIn(page, lang);
  grantRole(await uidOf(declarer), "ops");
  // The confirmer: a second person in their own browser session, with this project's device and address.
  const { baseURL, locale, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = testInfo.project.use;
  const second = await browser.newContext({ baseURL, locale, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });
  const n = Math.floor(Math.random() * 2 ** 24);
  await second.setExtraHTTPHeaders({ "X-Forwarded-For": `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}` });
  const confirmerPage = await second.newPage();
  const confirmer = await signIn(confirmerPage, lang);
  grantRole(await uidOf(confirmer), "ops");
  await page.waitForTimeout(Math.max(0, flagSetAt + FLAGS_TTL_MS + 2_000 - Date.now()));

  // The courier's cash goes into the ledger when it is recorded.
  await page.goto("/ops/cash");
  const order = page.getByRole("listitem", { name: code });
  await order.getByRole("button", { name: `${m("cash.record")} ${code}` }).click();
  const record = page.getByRole("dialog", { name: m("cash.dialog.collectTitle", { code }) });
  await record.getByRole("button", { name: m("cash.dialog.collectSave") }).click(); // prefilled with the 40 TND to collect
  await expect(record).toBeHidden();

  // Declare the handover: the ledger expects the 40 TND.
  const card = page.getByRole("listitem", { name: courier });
  await expect(card).toContainText(m("cash.close.state.open"));
  await card.getByRole("button", { name: `${m("cash.close.declare")} ${courier}` }).click();
  const declare = page.getByRole("dialog", { name: m("cash.close.declareTitle", { name: courier }) });
  expect(await axeSerious(page, "dialog")).toEqual([]);
  await declare.getByRole("button", { name: m("cash.close.declare") }).click();
  await expect(declare).toBeHidden();
  await expect(card).toContainText(m("cash.close.state.declared"));

  // The declarer cannot confirm their own declaration.
  await card.getByRole("button", { name: `${m("cash.close.confirm")} ${courier}` }).click();
  const own = page.getByRole("dialog", { name: m("cash.close.confirmTitle", { name: courier }) });
  await own.getByLabel(m("cash.close.amount")).fill("40");
  await own.getByRole("button", { name: m("cash.close.confirm") }).click();
  await expect(own.getByText(m("cash.close.errors.same_person"))).toBeVisible();
  await own.getByRole("button", { name: m("cash.dialog.cancel") }).click();

  // A second person counts again: a different count is refused, the same one closes the day.
  await confirmerPage.goto("/ops/cash");
  const theirCard = confirmerPage.getByRole("listitem", { name: courier });
  await theirCard.getByRole("button", { name: `${m("cash.close.confirm")} ${courier}` }).click();
  const confirm = confirmerPage.getByRole("dialog", { name: m("cash.close.confirmTitle", { name: courier }) });
  await expect(confirm.getByLabel(m("cash.close.amount"))).toHaveValue(""); // an independent count, never prefilled
  await confirm.getByLabel(m("cash.close.amount")).fill("39");
  await confirm.getByRole("button", { name: m("cash.close.confirm") }).click();
  await expect(confirm.getByText(m("cash.close.errors.counts_differ"))).toBeVisible();
  await confirm.getByLabel(m("cash.close.amount")).fill("40");
  await confirm.getByRole("button", { name: m("cash.close.confirm") }).click();
  await expect(confirm).toBeHidden();
  await expect(theirCard).toContainText(m("cash.close.state.confirmed"));
  await expect(theirCard.getByRole("button")).toHaveCount(0);
  await expect(theirCard.getByText(m("cash.close.discrepancyNote"))).toHaveCount(0);
  expect(await axeSerious(confirmerPage)).toEqual([]);
  await second.close();
});
