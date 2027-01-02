import { defineConfig, devices } from "@playwright/test";

// End-to-end tests (#71) against the Firebase emulators (Hosting -> /api function ->
// throwaway Postgres; Auth emulator), never against production:
//
//   firebase emulators:exec --project demo-dropi --only auth,hosting,functions \
//     "pnpm --filter @workspace/e2e exec playwright test"
//
// Uses the installed Google Chrome (channel "chrome"), like the infra/*-check.mjs
// scripts, so CI downloads no browser. One project per language, plus a phone.
const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:5000";
const chrome = { channel: process.env.E2E_CHROME_CHANNEL ?? "chrome" };

export default defineConfig({
  testDir: "./tests",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // 3 on CI (4 vCPUs): much of the run waits, e.g. the booking journey on the settings cache (#578).
  workers: process.env.CI ? 3 : undefined,
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]] : "list",
  outputDir: "test-results",
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    // `metadata.lang`: the language the tests choose with the page's language switch.
    { name: "fr", metadata: { lang: "fr" }, use: { ...devices["Desktop Chrome"], ...chrome, locale: "fr-FR" } },
    { name: "ar", metadata: { lang: "ar" }, use: { ...devices["Desktop Chrome"], ...chrome, locale: "ar-TN" } },
    { name: "en", metadata: { lang: "en" }, use: { ...devices["Desktop Chrome"], ...chrome, locale: "en-US" } },
    { name: "mobile-fr", metadata: { lang: "fr" }, use: { ...devices["Pixel 7"], ...chrome, locale: "fr-FR" } },
  ],
});
