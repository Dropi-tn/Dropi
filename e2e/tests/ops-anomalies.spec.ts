import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures";
import { openConsolePage } from "./console";
import { message, signIn, uidOf } from "./session";
import { grantRole, hasDatabase } from "./staff";

// Console anomaly report (#597, API #397): the period, one section per kind with its rule,
// the empty state, and a wrong period refused before any request. The sign-in and the ops
// role are real (throwaway Postgres); the report is stubbed.
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to grant the ops role");

const THRESHOLDS = { orderFailedAttempts: 3, courierFailedAttempts: 5, courierFailurePercent: 30, uncollectedAfterHours: 24 };
const ITEM = {
  courierId: null,
  courierName: null,
  orderId: null,
  orderCode: null,
  count: null,
  amountMillimes: null,
  at: "2026-12-29T10:00:00Z",
};
const REPORT = {
  thresholds: THRESHOLDS,
  items: [
    { ...ITEM, type: "cash_shortfall", courierName: "Sami T.", orderId: "a1", orderCode: "DRP-7K2M9Q", amountMillimes: 12500 },
    { ...ITEM, type: "courier_failure_rate", courierId: "c1", courierName: "Karim B.", count: 7 },
    { ...ITEM, type: "repeated_failed_attempts", courierName: "Karim B.", orderId: "a2", orderCode: "DRP-3H8P2W", count: 3 },
  ],
};
const tunisDay = (shift = 0) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tunis", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(Date.now() + shift * 86_400_000),
  );

test("anomalies: the last 7 days by kind with their rules, a wrong period refused, an empty period", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.anomalies.${id}`, values);
  const asked: { from: string | null; to: string | null }[] = [];
  await page.route("**/api/v1/ops/anomalies?*", (route) => {
    const url = new URL(route.request().url());
    const period = { from: url.searchParams.get("from"), to: url.searchParams.get("to") };
    asked.push(period);
    return route.fulfill({ json: { ...period, ...REPORT, items: asked.length === 1 ? REPORT.items : [] } });
  });
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");

  await page.goto("/ops/orders");
  await openConsolePage(page, lang, "navAnomalies");
  await expect(page).toHaveURL(/\/ops\/anomalies$/);
  await expect(page.getByRole("heading", { level: 1, name: m("title") })).toBeVisible();
  await expect.poll(() => asked).toEqual([{ from: tunisDay(-6), to: tunisDay() }]);

  // Most serious first; a kind with nothing (cash not recorded) has no section.
  await expect(page.getByRole("heading", { level: 2 })).toHaveText([
    new RegExp(m("type.cash_shortfall")),
    new RegExp(m("type.courier_failure_rate")),
    new RegExp(m("type.repeated_failed_attempts")),
  ]);
  const shortfall = page.getByRole("region", { name: new RegExp(m("type.cash_shortfall")) });
  await expect(shortfall.getByRole("row").nth(1)).toContainText("DRP-7K2M9Q");
  await expect(shortfall.getByRole("row").nth(1)).toContainText("Sami T.");
  // The order is one click away (#636).
  await expect(shortfall.getByRole("link", { name: "DRP-7K2M9Q" })).toHaveAttribute("href", "/ops/orders?code=DRP-7K2M9Q");
  await expect(page.getByText(m("rule.repeated_failed_attempts", { attempts: 3 }))).toBeVisible();
  await expect(page.getByText(m("rule.courier_failure_rate", { courierAttempts: 5, percent: 30 }))).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page wider than the viewport").toBeLessThanOrEqual(0);
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // Start after end: said at once, and nothing asked of the API.
  await page.getByLabel(m("from")).fill(tunisDay(-1));
  await page.getByLabel(m("to")).fill(tunisDay(-3));
  await page.getByRole("button", { name: m("show") }).click();
  await expect(page.getByRole("alert")).toHaveText(m("periodError.order"));
  await expect(page.getByLabel(m("from"))).toHaveAttribute("aria-invalid", "true");
  // More than 31 days: refused too.
  await page.getByLabel(m("from")).fill(tunisDay(-40));
  await page.getByLabel(m("to")).fill(tunisDay());
  await page.getByRole("button", { name: m("show") }).click();
  await expect(page.getByRole("alert")).toHaveText(m("periodError.tooLong", { max: 31 }));
  expect(asked).toHaveLength(1);

  // A valid period: asked once, kept in the URL, and nothing found.
  await page.getByLabel(m("from")).fill(tunisDay(-10));
  await page.getByLabel(m("to")).fill(tunisDay(-8));
  await page.getByRole("button", { name: m("show") }).click();
  await expect(page.getByText(m("empty"))).toBeVisible();
  expect(asked.at(-1)).toEqual({ from: tunisDay(-10), to: tunisDay(-8) });
  await expect(page).toHaveURL(new RegExp(`from=${tunisDay(-10)}&to=${tunisDay(-8)}`));
  await expect(page.getByRole("alert")).toHaveCount(0);
});
