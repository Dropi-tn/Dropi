import { expect, test } from "./fixtures";
import { message, signIn, uidOf } from "./session";
import { grantRole, hasDatabase } from "./staff";

// Console pages that fail to load offer "Try again" (#670): only the failed part is asked again,
// and the page keeps its URL. The sign-in and the ops role are real; the endpoints are stubbed.
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to grant the ops role");

const SHOP = { id: "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f", name: "Kaf Shop", active: true, owedMillimes: 90_000 };

test("console: a failed load says so and Try again loads it, filters kept (#670)", async ({ page, lang, pageErrors: _ }) => {
  const m = (id: string) => message(lang, `ops.${id}`);
  let down = true;
  let shopLists = 0;
  const FAILURE = { status: 503, json: { code: "unavailable", message: "x" } };
  await page.route("**/api/v1/ops/shops", (route) => {
    shopLists++;
    return route.fulfill({ json: { items: [SHOP] } });
  });
  await page.route("**/api/v1/ops/shop-statement?*", (route) => {
    const q = new URL(route.request().url()).searchParams;
    if (down) return route.fulfill(FAILURE);
    const totals = { openingMillimes: 0, creditedMillimes: 0, paidMillimes: 0, closingMillimes: 0 };
    return route.fulfill({ json: { shopId: SHOP.id, from: q.get("from"), to: q.get("to"), lines: [], ...totals } });
  });
  await page.route("**/api/v1/ops/anomalies?*", (route) => {
    const q = new URL(route.request().url()).searchParams;
    if (down) return route.fulfill(FAILURE);
    const thresholds = { orderFailedAttempts: 3, courierFailedAttempts: 5, courierFailurePercent: 30, uncollectedAfterHours: 24 };
    return route.fulfill({ json: { from: q.get("from"), to: q.get("to"), thresholds, items: [] } });
  });
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");
  const retry = page.getByRole("button", { name: m("retry"), exact: true });

  // A whole page: the report fails, then loads for the same period.
  await page.goto("/ops/anomalies?from=2026-12-01&to=2026-12-05");
  await expect(page.getByRole("alert")).toHaveText(m("errorGeneric"));
  down = false;
  await retry.click();
  await expect(page.getByText(m("anomalies.empty"))).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page).toHaveURL(/from=2026-12-01&to=2026-12-05$/);

  // A section: the shop stays on screen, and only its statement is asked again.
  down = true;
  await page.goto(`/ops/shops/${SHOP.id}`);
  await expect(page.getByRole("heading", { level: 1, name: SHOP.name })).toBeVisible();
  await expect(retry).toBeVisible();
  const before = shopLists;
  down = false;
  await retry.click();
  await expect(page.getByText(m("shops.noLines"))).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect(shopLists).toBe(before);
});
