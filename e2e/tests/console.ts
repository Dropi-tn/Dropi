import type { Page } from "@playwright/test";
import type { Lang } from "./fixtures";
import { message } from "./session";

// The ops console's navigation: a sidebar on desktop, behind the "Menu" button on
// phones (the mobile project). Opens the menu when needed, then follows the link.
export async function openConsolePage(page: Page, lang: Lang, navId: string): Promise<void> {
  const nav = page.locator("nav");
  await nav.waitFor({ state: "attached" }); // rendered once GET /v1/me has answered
  const menu = page.getByRole("button", { name: message(lang, "ops.menu"), exact: true });
  if (await menu.isVisible()) await menu.click();
  await page
    .getByRole("navigation", { name: message(lang, "ops.navLabel") })
    .getByRole("link", { name: message(lang, `ops.${navId}`), exact: true })
    .click();
}
