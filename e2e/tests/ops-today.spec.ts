import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { message, signIn, uidOf } from "./session";
import { grantRole, hasDatabase } from "./staff";

// Console "Today" page: the ops start page with the day's figures, each tile linking to
// its page, the orders still waiting for a courier, and a failing endpoint that leaves
// the rest of the page alone. The sign-in and the ops role are real (throwaway
// Postgres); the list endpoints are stubbed, so the figures are known.
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to grant the ops role");

const order = (n: number, status: string, startsAt: string) => ({
  id: String(n),
  publicCode: `DRP-TODAY${n}`,
  status,
  version: 1,
  courierId: null,
  pickupZoneCode: "e2e-nord",
  deliveryZoneCode: "e2e-sud",
  pickup: { governorate: "Tunis", delegation: null, area: null, recipientName: "A. B.", recipientPhone: "+216 •• ••• 111" },
  delivery: { governorate: "Sfax", delegation: null, area: null, recipientName: "C. D.", recipientPhone: "+216 •• ••• 222" },
  slot: { id: `s${n}`, startsAt, endsAt: startsAt },
  size: "small",
  weightBracket: "W2",
  priceMillimes: 7500,
  codMillimes: 0,
  createdAt: "2030-01-01T06:00:00Z",
  updatedAt: "2030-01-01T06:00:00Z",
  payer: "sender",
  amountDueMillimes: 0,
});

async function stubToday(page: Page, { slotsFail }: { slotsFail: boolean }) {
  const calls = { slots: 0 };
  await page.route(/\/api\/v1\/ops\/orders\?/, (route) =>
    route.fulfill({
      json: {
        items: [
          order(1, "booked", "2030-01-01T10:00:00Z"),
          order(2, "booked", "2030-01-01T08:00:00Z"),
          order(3, "assigned", "2030-01-01T08:00:00Z"),
          order(4, "in_transit", "2030-01-01T08:00:00Z"),
          order(5, "failed_attempt", "2030-01-01T08:00:00Z"),
          order(6, "delivered", "2030-01-01T08:00:00Z"),
        ],
        nextCursor: null,
        asOf: "2030-01-01T08:00:00Z",
      },
    }),
  );
  await page.route(/\/api\/v1\/ops\/slots\?/, (route) => {
    calls.slots++;
    if (slotsFail && calls.slots <= 2) return route.fulfill({ status: 500, json: { code: "internal", message: "x" } });
    return route.fulfill({
      json: {
        items: [
          {
            id: "1",
            zoneCode: "e2e-nord",
            startsAt: "2030-01-01T08:00:00Z",
            endsAt: "2030-01-01T11:00:00Z",
            capacity: 10,
            booked: 5,
            closed: false,
            closedAt: null,
            full: false,
          },
          {
            id: "2",
            zoneCode: "e2e-nord",
            startsAt: "2030-01-01T11:00:00Z",
            endsAt: "2030-01-01T14:00:00Z",
            capacity: 10,
            booked: 10,
            closed: false,
            closedAt: null,
            full: true,
          },
        ],
      },
    });
  });
  await page.route(/\/api\/v1\/ops\/cash\/orders\?/, (route) =>
    route.fulfill({ status: 503, json: { code: "unavailable", message: "off", details: { reason: "cash_disabled" } } }),
  );
  await page.route(/\/api\/v1\/ops\/cash-report\?/, (route) =>
    route.fulfill({ status: 503, json: { code: "unavailable", message: "off", details: { reason: "cash_disabled" } } }),
  );
  return calls;
}

test("today: the day's figures, links to the pages, and who waits for a courier", async ({ page, lang, pageErrors: _ }) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.${id}`, values);
  await stubToday(page, { slotsFail: false });
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");

  await page.goto("/ops/");
  await expect(page.getByRole("heading", { level: 1, name: m("today.title") })).toBeVisible();
  const figures = page.getByRole("region", { name: m("today.ordersTitle") });
  const tile = (label: string) => figures.getByRole("link", { name: new RegExp(`^${label}`) });
  await expect(tile(m("today.tile.waiting"))).toContainText("2");
  await expect(tile(m("today.tile.failed"))).toContainText("1");
  await expect(page.getByRole("region", { name: m("today.capacityTitle") })).toContainText("75 %"); // 15 of 20 places
  await expect(page.getByText(m("today.tile.cashOff"))).toBeVisible(); // cash setting off: no error

  // The orders waiting for a courier, the earliest pickup first; no full contact anywhere.
  const waiting = page.getByRole("region", { name: m("today.waitingTitle") }).getByRole("listitem");
  await expect(waiting).toHaveCount(2);
  await expect(waiting.first()).toContainText("DRP-TODAY2");
  await expect(page.locator("main")).not.toContainText("•• ••• 111");

  // Today is the current page in the navigation (behind the menu on phones).
  const menu = page.getByRole("button", { name: m("menu"), exact: true });
  if (await menu.isVisible()) {
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("link", { name: m("navToday"), exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(menu).toBeFocused();
    await menu.click();
  }
  await expect(page.getByRole("link", { name: m("navToday"), exact: true })).toHaveAttribute("aria-current", "page");
  if (await menu.isVisible()) await page.keyboard.press("Escape");

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);

  // A tile opens its page, filtered.
  await tile(m("today.tile.waiting")).click();
  await expect(page).toHaveURL(/\/ops\/orders\?status=booked/);
  await expect(page.getByRole("heading", { level: 1, name: m("orders.title") })).toBeVisible();
});

test("today: a failing figure shows a retry and leaves the rest of the page", async ({ page, lang, pageErrors: _ }) => {
  const m = (id: string, values?: Record<string, string | number>) => message(lang, `ops.${id}`, values);
  const calls = await stubToday(page, { slotsFail: true });
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");

  await page.goto("/ops/");
  const slots = page.getByRole("group", { name: m("today.tile.slots") });
  await expect(slots).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: m("today.ordersTitle") })
      .getByRole("link")
      .first(),
  ).toBeVisible();
  await slots.getByRole("button", { name: m("retry") }).click();
  await expect(page.getByRole("region", { name: m("today.capacityTitle") })).toContainText("75 %");
  expect(calls.slots).toBeGreaterThanOrEqual(3);
});
