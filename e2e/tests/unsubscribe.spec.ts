import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { cspViolations, expect, test } from "./fixtures";
import { message } from "./session";

// Unsubscribe page /u/:token (#229), opened from an optional email. The two API calls are
// stubbed (their behaviour is tested in the API suite); the page, its CSP and its headers
// are the real built site on the Hosting emulator.

const TOKEN = "kX3vQ9mZp1rT8wYb2nLc5dHf7jGs0aEu4iOq6RyNtVw";

type Calls = { status: string[]; unsubscribe: string[] };

/** Stubs the status and unsubscribe calls; returns the tokens each received (from the body). */
async function stubUnsubscribe(page: Page, answers: { status: number; body?: object }[], unsubscribe = { status: 200 }) {
  const calls: Calls = { status: [], unsubscribe: [] };
  await page.route("**/api/email/unsubscribe/status", (route) => {
    calls.status.push((route.request().postDataJSON() as { token: string }).token);
    const answer = answers[Math.min(calls.status.length - 1, answers.length - 1)]!;
    return route.fulfill({ status: answer.status, ...(answer.body && { json: answer.body }) });
  });
  await page.route(/\/api\/email\/unsubscribe(\?.*)?$/, (route) => {
    const request = route.request();
    expect(new URL(request.url()).search).toBe(""); // the page never puts the token in the URL
    calls.unsubscribe.push((request.postDataJSON() as { token: string }).token);
    return route.fulfill({
      status: unsubscribe.status,
      json: unsubscribe.status === 200 ? { status: "unsubscribed" } : { code: "internal", error: "Unavailable" },
    });
  });
  return calls;
}

async function chooseLang(page: Page, lang: string) {
  await page.getByRole("button", { name: { fr: "Français", ar: "العربية", en: "English" }[lang] }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
}

test("unsubscribe: opening the page changes nothing; the button unsubscribes", async ({ page, lang, pageErrors: _ }) => {
  const calls = await stubUnsubscribe(page, [{ status: 200, body: { status: "active" } }]);
  const response = await page.goto(`/u/${TOKEN}`);
  expect(response?.headers()["cache-control"]).toBe("no-store");
  expect(response?.headers()["x-robots-tag"]).toContain("noindex");
  expect(response?.headers()["referrer-policy"]).toBe("no-referrer");
  await chooseLang(page, lang);
  await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
  await expect(page).toHaveTitle(message(lang, "u.pageTitle"));

  await expect(page.getByRole("heading", { level: 1, name: message(lang, "u.active.title") })).toBeVisible();
  await expect(page.getByText(message(lang, "u.active.body"))).toBeVisible();
  // Reading the status only: a link scanner opening the page unsubscribes no one.
  expect(calls.status[0]).toBe(TOKEN);
  expect(calls.unsubscribe).toEqual([]);

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);

  await page.getByRole("button", { name: message(lang, "u.confirm") }).click();
  const done = page.getByRole("heading", { level: 1, name: message(lang, "u.done.title") });
  await expect(done).toBeVisible();
  await expect(done).toBeFocused();
  expect(calls.unsubscribe).toEqual([TOKEN]);
  expect(await cspViolations(page)).toEqual([]);
});

test("unsubscribe: a used link says it's done, with no button", async ({ page, lang, pageErrors: _ }) => {
  const calls = await stubUnsubscribe(page, [{ status: 200, body: { status: "unsubscribed" } }]);
  await page.goto(`/u/${TOKEN}`);
  await chooseLang(page, lang);
  await expect(page.getByRole("heading", { level: 1, name: message(lang, "u.done.title") })).toBeVisible();
  await expect(page.getByRole("button", { name: message(lang, "u.confirm") })).toHaveCount(0);
  expect(calls.unsubscribe).toEqual([]);
});

test("unsubscribe: an unknown or malformed link", async ({ page, lang, pageErrors: _ }) => {
  const calls = await stubUnsubscribe(page, [{ status: 404, body: { code: "not_found", error: "Not found" } }]);
  await page.goto(`/u/${TOKEN}`);
  await chooseLang(page, lang);
  await expect(page.getByRole("heading", { level: 1, name: message(lang, "u.problem.notFound.title") })).toBeVisible();
  // A malformed token never calls the API.
  await page.goto("/u/not-a-token");
  await expect(page.getByRole("heading", { level: 1, name: message(lang, "u.problem.notFound.title") })).toBeVisible();
  expect(calls.status).toEqual([TOKEN]);
  expect(await cspViolations(page)).toEqual([]);
});

test("unsubscribe: a failed attempt can be retried", async ({ page, lang, pageErrors: _ }) => {
  const calls = await stubUnsubscribe(page, [{ status: 200, body: { status: "active" } }], { status: 503 });
  await page.goto(`/u/${TOKEN}`);
  await chooseLang(page, lang);
  await page.getByRole("button", { name: message(lang, "u.confirm") }).click();
  await expect(page.getByRole("heading", { level: 1, name: message(lang, "u.problem.generic.title") })).toBeVisible();
  await page.unroute(/\/api\/email\/unsubscribe(\?.*)?$/);
  await page.route(/\/api\/email\/unsubscribe(\?.*)?$/, (route) => {
    calls.unsubscribe.push((route.request().postDataJSON() as { token: string }).token);
    return route.fulfill({ json: { status: "unsubscribed" } });
  });
  await page.getByRole("button", { name: message(lang, "u.retry") }).click();
  await expect(page.getByRole("heading", { level: 1, name: message(lang, "u.done.title") })).toBeVisible();
  expect(calls.unsubscribe).toEqual([TOKEN, TOKEN]);
});
