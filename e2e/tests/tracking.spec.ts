import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { cspViolations, expect, test } from "./fixtures";
import { message } from "./session";

// Recipient tracking page /t/:token (#162, ADR 0023). The tracking API is stubbed (its
// own behaviour is tested in the API suite, #161); the page, its CSP and its headers are
// the real built site on the Hosting emulator. Time is Playwright's fake clock.

const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";
const parcel = (status: string, extra: object = {}) => ({
  publicCode: "DRP-7K2M9Q",
  status,
  courierFirstName: status === "in_transit" ? "Sami" : null,
  recipientInitials: "A. B.",
  pickupZoneCode: "tun-ariana",
  deliveryZoneCode: "sousse",
  slot: { id: "11111111-1111-4111-8111-111111111111", startsAt: "2026-12-12T08:00:00Z", endsAt: "2026-12-12T10:00:00Z" },
  timeline: [
    { status: "booked", at: "2026-12-11T09:00:00Z" },
    { status: "assigned", at: "2026-12-11T09:30:00Z" },
    { status: "picked_up", at: "2026-12-12T08:20:00Z" },
    ...(status === "in_transit" || status === "delivered" ? [{ status: "in_transit", at: "2026-12-12T09:00:00Z" }] : []),
    ...(status === "delivered" ? [{ status: "delivered", at: "2026-12-12T11:00:00Z" }] : []),
  ],
  deliveryAttempts: 0,
  maxDeliveryAttempts: 3,
  updatedAt: "2026-12-12T09:00:00Z",
  amountDueMillimes: 93000,
  ...extra,
});

type Stub = { status: number; body?: object; etag?: string; headers?: Record<string, string> };

/** Stubs config and tracking; returns the lookups seen (body token and If-None-Match). */
async function stubTracking(page: Page, answers: Stub[]) {
  const lookups: { token: string; ifNoneMatch: string | undefined }[] = [];
  await page.route("**/api/v1/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), supportPhone: "+21671000000", supportWhatsapp: true } });
  });
  await page.route("**/api/v1/tracking", (route) => {
    const request = route.request();
    lookups.push({ token: (request.postDataJSON() as { token: string }).token, ifNoneMatch: request.headers()["if-none-match"] });
    const answer = answers[Math.min(lookups.length - 1, answers.length - 1)];
    return route.fulfill({
      status: answer.status,
      headers: { ...(answer.etag && { ETag: answer.etag }), ...answer.headers },
      ...(answer.body && { json: answer.body }),
    });
  });
  return lookups;
}

async function chooseLang(page: Page, lang: string) {
  await page.getByRole("button", { name: { fr: "Français", ar: "العربية", en: "English" }[lang] }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
}

test("tracking: status, progress, code hint, contact; token in the body; polling with ETag", async ({
  page,
  lang,
  pageErrors: _,
}) => {
  await page.clock.install({ time: new Date("2026-12-12T09:05:00Z") });
  const lookups = await stubTracking(page, [
    { status: 200, body: parcel("in_transit"), etag: 'W/"v1"' },
    { status: 304, etag: 'W/"v1"' },
    { status: 200, body: parcel("delivered"), etag: 'W/"v2"' },
  ]);
  const response = await page.goto(`/t/${TOKEN}`);
  expect(response?.headers()["cache-control"]).toBe("no-store");
  expect(response?.headers()["x-robots-tag"]).toContain("noindex");
  expect(response?.headers()["referrer-policy"]).toBe("no-referrer");
  await chooseLang(page, lang);
  await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");

  await expect(page.getByRole("heading", { level: 1, name: message(lang, "t.title") })).toBeVisible();
  await expect(page.getByText("DRP-7K2M9Q")).toBeVisible();
  // The initials are isolated: in Arabic their final period stays with them (#570).
  await expect(page.getByText("DRP-7K2M9Q").locator("..")).toContainText("\u2068A. B.\u2069");
  await expect(page.locator("[data-status]")).toHaveText(message(lang, "t.status.inTransit"));
  // The parcel has left: no pickup time, which would read like a delivery time (#576).
  await expect(page.locator("[data-pickup-slot]")).toHaveCount(0);
  await expect(page.getByText(message(lang, "t.courier", { name: "Sami" }))).toBeVisible();
  await expect(page.getByRole("heading", { name: message(lang, "t.codeTitle") })).toBeVisible();
  // One line, one amount (ADR 0025): goods and delivery are never shown apart.
  await expect(page.locator("[data-to-pay]")).toHaveText(/93[.,]000/);
  await expect(page.getByRole("link", { name: message(lang, "t.contactWhatsapp") })).toHaveAttribute(
    "href",
    "https://wa.me/21671000000",
  );
  await expect(page.locator('a[href="tel:+21671000000"]')).toBeVisible();
  // Never the courier's phone, the full name or an address.
  await expect(page.locator("body")).not.toContainText("+2162");

  expect(lookups[0].token).toBe(TOKEN);
  expect(lookups[0].ifNoneMatch).toBeUndefined();

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);

  // The language button just pressed keeps the focus, although the page was rebuilt (#641).
  await expect(
    page.getByRole("button", { name: { fr: "Français", ar: "العربية", en: "English" }[lang], exact: true }),
  ).toBeFocused();

  // 30 s later: 304 keeps the page as it is, sending the ETag back.
  const before = lookups.length;
  const call = page.locator('a[href="tel:+21671000000"]');
  await call.focus();
  const checked = page.locator("[data-checked]");
  const checkedBefore = await checked.textContent();
  await page.clock.runFor(30_000);
  await expect.poll(() => lookups.length).toBe(before + 1);
  expect(lookups.at(-1)?.ifNoneMatch).toBe('W/"v1"');
  await expect(page.locator("[data-status]")).toHaveText(message(lang, "t.status.inTransit"));
  await expect(checked).not.toHaveText(checkedBefore!); // the page says it checked again
  await expect(call).toBeFocused();

  // Next poll: delivered. Then polling stops (final status).
  await page.clock.runFor(30_000);
  await expect(page.locator("[data-status]")).toHaveText(message(lang, "t.status.delivered"));
  await expect(page.getByRole("status")).toHaveText(message(lang, "t.status.delivered")); // announced
  await expect(page.locator('[data-journey="delivered"] svg')).toBeVisible(); // the scene follows the status (#648)
  await expect(page.locator("[data-journey]")).toHaveAttribute("data-daypart", "day"); // 10:05 in Tunis (#679)
  await expect(call).toBeFocused();
  await expect(page.getByRole("heading", { name: message(lang, "t.codeTitle") })).toHaveCount(0);
  await expect(page.locator("[data-to-pay]")).toHaveCount(0); // nothing left to pay
  const final = lookups.length;
  await page.clock.runFor(120_000);
  expect(lookups.length).toBe(final);

  expect(await cspViolations(page)).toEqual([]);
});

test("tracking: after a failed delivery, the attempt number is shown (#468)", async ({ page, lang, pageErrors: _ }) => {
  await stubTracking(page, [{ status: 200, body: parcel("failed_attempt", { deliveryAttempts: 2 }) }]);
  await page.goto(`/t/${TOKEN}`);
  await chooseLang(page, lang);
  await expect(page.getByText(message(lang, "t.attempt", { n: 2, max: 3 }))).toBeVisible();
  // The journey (#648): a drawing of this status, hidden from assistive tech, with no words in it.
  const journey = page.locator('[data-journey="failed_attempt"] svg');
  await expect(journey).toBeVisible();
  await expect(journey).toHaveAttribute("aria-hidden", "true");
  await expect(journey.locator("text")).toHaveCount(0);
  expect(await cspViolations(page)).toEqual([]);
});

test("tracking: no amount when the recipient has nothing to pay", async ({ page, lang, pageErrors: _ }) => {
  await stubTracking(page, [{ status: 200, body: parcel("in_transit", { amountDueMillimes: 0 }) }]);
  await page.goto(`/t/${TOKEN}`);
  await chooseLang(page, lang);
  await expect(page.locator("[data-status]")).toHaveText(message(lang, "t.status.inTransit"));
  await expect(page.locator("[data-to-pay]")).toHaveCount(0);
});

test("tracking: before pickup, the pickup time is shown (#576)", async ({ page, lang, pageErrors: _ }) => {
  await stubTracking(page, [{ status: 200, body: parcel("booked") }]);
  await page.goto(`/t/${TOKEN}`);
  await chooseLang(page, lang);
  await expect(page.locator("[data-pickup-slot]")).toContainText(message(lang, "t.slot"));
});

test("tracking: unknown or expired link", async ({ page, lang, pageErrors: _ }) => {
  await stubTracking(page, [{ status: 404, body: { code: "not_found", error: "Not found" } }]);
  await page.goto(`/t/${TOKEN}`);
  await chooseLang(page, lang);
  await expect(page.getByRole("heading", { level: 1, name: message(lang, "t.problem.notFound.title") })).toBeVisible();
  expect(await cspViolations(page)).toEqual([]);
});

test("tracking: a missing token never calls the API", async ({ page, lang, pageErrors: _ }) => {
  const lookups = await stubTracking(page, [{ status: 200, body: parcel("booked") }]);
  await page.goto("/t/");
  await chooseLang(page, lang);
  await expect(page.getByRole("heading", { level: 1, name: message(lang, "t.problem.notFound.title") })).toBeVisible();
  expect(lookups).toEqual([]);
});

test("tracking: a failed refresh keeps the last data with a banner, and retries", async ({ page, lang, pageErrors: _ }) => {
  // 20:05 in Tunis: the street is at night (#679).
  await page.clock.install({ time: new Date("2026-12-12T19:05:00Z") });
  await stubTracking(page, [
    { status: 200, body: parcel("picked_up"), etag: 'W/"v1"' },
    { status: 503, body: { code: "internal", error: "Unavailable" } },
    { status: 200, body: parcel("in_transit"), etag: 'W/"v2"' },
  ]);
  await page.goto(`/t/${TOKEN}`);
  await chooseLang(page, lang);
  await expect(page.locator("[data-status]")).toHaveText(message(lang, "t.status.pickedUp"));
  const night = page.locator("[data-journey]");
  await expect(night).toHaveAttribute("data-daypart", "night");
  // The night tokens reach this CSP-locked page: the frame is the night sky (--color-street-night-sky).
  await expect(night).toHaveCSS("background-color", "rgb(38, 48, 79)");
  await page.clock.runFor(30_000);
  await expect(page.getByText(message(lang, "t.problem.generic.banner"))).toBeVisible();
  await expect(page.locator("[data-status]")).toHaveText(message(lang, "t.status.pickedUp"));
  await page.getByRole("button", { name: message(lang, "t.refresh") }).click();
  await expect(page.locator("[data-status]")).toHaveText(message(lang, "t.status.inTransit"));
  await expect(page.getByText(message(lang, "t.problem.generic.banner"))).toHaveCount(0);
});
