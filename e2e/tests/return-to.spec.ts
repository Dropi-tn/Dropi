import { expect, setBookingFlag, test } from "./fixtures";
import { message, signIn, smsCode, uidOf } from "./session";
import { grantRole, hasDatabase } from "./staff";

// After sign-in, back to the page asked for (#633): real sign-in on the Auth emulator and the real
// API. The first sign-in creates the account with a name; the next ones start from a deep link.
test.skip(!hasDatabase, "needs DATABASE_URL (throwaway Postgres) to grant the ops role");
test.describe.configure({ timeout: 120_000 });

test("sign-in: back to the page asked for, in the app and in the console (#633)", async ({ page, lang, pageErrors: _ }) => {
  const m = (id: string) => message(lang, id);
  await setBookingFlag(page, true);
  const phone = await signIn(page, lang);
  grantRole(await uidOf(phone), "ops");

  const signOut = async () => {
    await page.goto("/app/account");
    await page.getByRole("button", { name: m("app.signOut") }).click();
    await expect(page.getByRole("link", { name: m("app.signInCta") })).toBeVisible();
  };
  const enterPhone = async () => {
    await page.locator("#phone").fill(phone.replace("+216", ""));
    await page.locator("form button[type=submit]").click();
    await expect(page.locator("#code")).toBeVisible();
    await page.locator("#code").fill(await smsCode(phone));
  };

  // My orders, from a saved link.
  await signOut();
  await page.goto("/app/orders");
  await expect(page).toHaveURL(/\/app\/sign-in\?next=%2Fapp%2Forders$/);
  await enterPhone();
  await expect(page).toHaveURL(/\/app\/orders$/);
  await expect(page.getByRole("heading", { level: 1, name: m("app.orders") })).toBeVisible();

  // The console, with its filters.
  await signOut();
  await page.goto("/ops/orders?date=2030-01-01&status=booked");
  await page.getByRole("link", { name: m("ops.signedOutCta") }).click();
  await enterPhone();
  await expect(page).toHaveURL(/\/ops\/orders\?date=2030-01-01&status=booked$/);
  await expect(page.getByRole("heading", { level: 1, name: m("ops.orders.title") })).toBeVisible();

  // Already signed in: straight there. Another site is never a destination.
  await page.goto("/app/sign-in?next=%2Fapp%2Faccount");
  await expect(page).toHaveURL(/\/app\/account$/);
  await page.goto("/app/sign-in?next=%2F%2Fevil.example%2Fapp");
  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/app\/?$/);
});
