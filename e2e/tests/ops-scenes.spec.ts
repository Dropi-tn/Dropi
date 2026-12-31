import { expect, test } from "./fixtures";
import { message, signIn, uidOf } from "./session";
import { grantRole, hasDatabase } from "./staff";

// Console page headers (#677): each list page carries its small scene at the end of the title row,
// hidden from assistive tech, and left out on phones so the tables come first. Real API, real roles
// (throwaway Postgres); whatever the lists hold, the headers are the same.
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to grant the roles");
test.describe.configure({ timeout: 120_000 });

const PAGES = [
  { path: "/ops/orders", title: "orders.title", scene: "depot" },
  { path: "/ops/cash", title: "cash.title", scene: "safe" },
  { path: "/ops/slots", title: "slots.title", scene: "calendar" },
  { path: "/ops/price-tables", title: "priceTablesTitle", scene: "signboard" },
  { path: "/ops/support", title: "support.title", scene: "kiosk" },
  { path: "/ops/couriers", title: "couriers.title", scene: "scooters" },
  { path: "/ops/couriers/active", title: "couriers.activeTitle", scene: "scooters" },
  { path: "/ops/anomalies", title: "anomalies.title", scene: "roadblock" },
  { path: "/ops/shops", title: "shops.title", scene: "parcels" },
] as const;

test("console pages: each title row has its scene, hidden from screen readers, left out on phones", async ({
  page,
  lang,
  isMobile,
  pageErrors: _,
}) => {
  const phone = await signIn(page, lang);
  const uid = await uidOf(phone);
  grantRole(uid, "ops");
  grantRole(uid, "support");
  for (const { path, title, scene } of PAGES) {
    await page.goto(path);
    const heading = page.getByRole("heading", { level: 1, name: message(lang, `ops.${title}`) });
    await expect(heading, path).toBeVisible();
    const art = page.locator(`main svg[data-vignette="${scene}"]`);
    await expect(art, path).toHaveCount(1);
    await expect(art).toHaveAttribute("aria-hidden", "true");
    if (isMobile) await expect(art, path).toBeHidden();
    else await expect(art, path).toBeVisible();
  }
});
