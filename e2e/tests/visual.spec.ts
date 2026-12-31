import { expect, test } from "./fixtures";

// Visual baselines of the landing page (#73), before the refactors of #124/#125:
// full-page screenshots at 360 px and 1280 px in fr, ar and en. An intentional change
// updates the baselines in the same PR.
//
// Baselines are rendered by CI (ubuntu-24.04 + Google Chrome); other systems render
// fonts differently, so this file runs only in CI or with E2E_VISUAL=1. To update:
// run CI, download the `playwright-report` artifact, and copy each
// `test-results/**/*-actual.png` over the matching file in `visual.spec.ts-snapshots/`.
test.skip(!process.env.CI && !process.env.E2E_VISUAL, "baselines are rendered on the CI runner");
test.skip(({ isMobile }) => isMobile, "the widths are set explicitly");

for (const width of [360, 1280]) {
  test(`landing page at ${width} px`, async ({ page, lang, pageErrors: _ }) => {
    await page.setViewportSize({ width, height: 800 });
    // Noon in Tunis: the hero's street is drawn by day whatever time CI runs (#679).
    await page.clock.setFixedTime(new Date("2027-01-15T11:00:00Z"));
    await page.goto("/");
    await page.locator(`[data-lang="${lang}"]`).first().click();
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot(`landing-${width}.png`, {
      fullPage: true,
      animations: "disabled",
      caret: "hide",
      maxDiffPixelRatio: 0.002,
    });
  });
}
