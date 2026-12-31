import { cspViolations, expect, test, type Lang } from "./fixtures";

// The landing page (artifacts/dropi), ported from infra/landing-browser-check.mjs (#71).

const SUCCESS: Record<Lang, string> = {
  fr: "Votre adresse est ajoutée à la liste d’attente Dropi",
  ar: "تمت إضافة بريدك إلى قائمة انتظار Dropi",
  en: "Your email has been added to the Dropi waitlist",
};
// The waitlist copy says the signup is stored, never that nothing is saved (#87).
const STORED: Record<Lang, string> = {
  fr: "enregistrée dans la liste d’attente",
  en: "saved to the Dropi waitlist",
  ar: "سيُحفظ تسجيلك",
};
const FALSE_COPY = /ni enregistr|won’t be sent or saved|يتخزّن|ما يتبعت/;
// The privacy notice title in each language (#84).
const PRIVACY_TITLE: Record<Lang, string> = {
  fr: "Politique de confidentialité de Dropi",
  ar: "سياسة الخصوصية لـ Dropi",
  en: "Dropi privacy notice",
};

test.describe("with JavaScript", () => {
  test.beforeEach(async ({ page, lang, pageErrors: _ }) => {
    await page.goto("/");
    await page.locator(`[data-lang="${lang}"]`).first().click();
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
  });

  test("renders in the chosen language and direction", async ({ page, lang }) => {
    await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
    const copy = `${await page.locator('[data-i18n="waitCopy"]').textContent()} ${await page.locator("#form-note").textContent()}`;
    expect(copy).toContain(STORED[lang]);
    expect(copy).not.toMatch(FALSE_COPY);
    expect(await cspViolations(page)).toEqual([]);
    // Arrows point the way the language reads (#593): mirrored in Arabic only.
    const arrow = await page
      .locator(".button-primary svg")
      .first()
      .evaluate((svg) => getComputedStyle(svg).transform);
    expect(arrow).toBe(lang === "ar" ? "matrix(-1, 0, 0, 1, 0, 0)" : "none");
    // The hero's street (#659) is drawn, and hidden from assistive tech (the frame's label says it).
    await expect(page.locator("[data-hero-street] svg[aria-hidden=true]")).toBeAttached();
    await expect(page.locator("[data-hero-street]")).toHaveAttribute("data-daypart", /^(day|night)$/); // the hour in Tunis (#679)
  });

  test("links to the privacy notice next to the waitlist form and in the footer, in the chosen language (#84)", async ({
    page,
    lang,
  }) => {
    const label = { fr: "Politique de confidentialité", ar: "سياسة الخصوصية", en: "Privacy notice" }[lang];
    for (const link of [page.locator("#form-note a"), page.locator("footer a[data-privacy-link]")]) {
      await expect(link).toBeVisible();
      await expect(link).toHaveText(label);
      await expect(link).toHaveAttribute("href", `/privacy#${lang}`);
    }
    await page.locator("footer a[data-privacy-link]").click();
    await expect(page).toHaveURL(new RegExp(`/privacy#${lang}$`));
    await expect(page.locator(`section#${lang} h2`)).toHaveText(PRIVACY_TITLE[lang]);
  });

  test("the waitlist form really POSTs and confirms", async ({ page, lang }) => {
    await page.locator("#email").fill(`e2e-${lang}-${Date.now()}@example.com`);
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/api/waitlist") && r.request().method() === "POST"),
      page.locator('#waitlist-form button[type="submit"]').click(),
    ]);
    expect(response.status()).toBe(201);
    await expect(page.locator("#form-message")).toContainText(SUCCESS[lang]);
    expect(new URL(page.url()).search).toBe(""); // never the native GET fallback
  });

  test("an invalid email is refused in the page, without a request", async ({ page }) => {
    let posted = false;
    page.on("request", (r) => {
      if (r.url().endsWith("/api/waitlist")) posted = true;
    });
    await page.locator("#email").fill("not-an-email");
    await page.locator('#waitlist-form button[type="submit"]').click();
    await expect(page.locator("#email")).toHaveAttribute("aria-invalid", "true");
    expect(posted).toBe(false);
  });

  test("no visible control is inert (#196)", async ({ page }) => {
    const issues = await page.evaluate(() => {
      const visible = (el: Element | null) =>
        !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
      const found: string[] = [];
      for (const a of document.querySelectorAll('a[href^="#"]')) {
        const id = a.getAttribute("href")!.slice(1);
        if (visible(a) && id && !visible(document.getElementById(id))) found.push(`link to hidden or missing #${id}`);
      }
      return found;
    });
    expect(issues).toEqual([]);
    // The calculator buttons are wired (#125): each one opens the dialog.
    const openers = page.locator("[data-open-calculator]");
    expect(await openers.count()).toBeGreaterThan(0);
    for (let i = 0; i < (await openers.count()); i++) {
      await openers.nth(i).click();
      await expect(page.locator("#calculator-dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.locator("#calculator-dialog")).toBeHidden();
    }
  });
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test.skip(({ lang }) => lang !== "fr", "the static markup is French only");

  test("the static French markup says the email is stored (#87)", async ({ page }) => {
    await page.goto("/");
    const copy = `${await page.locator('[data-i18n="waitCopy"]').textContent()} ${await page.locator("#form-note").textContent()}`;
    expect(copy).toContain(STORED.fr);
    expect(copy).not.toMatch(FALSE_COPY);
  });

  test("the calculator stays hidden without JavaScript: no button that does nothing (#196, #125)", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#time-calculator")).toBeHidden();
    await expect(page.locator("[data-open-calculator]").first()).toBeHidden();
  });
});

// Terms of service (#150): published at /terms in the three languages, script-free,
// carrying the version the booking flow must send.
test("the terms of service page is published in each language", async ({ page, lang, pageErrors: _ }) => {
  const response = await page.goto(`/terms#${lang}`);
  expect(response?.status()).toBe(200);
  const section = page.locator(`section#${lang}`);
  await expect(section).toHaveAttribute("lang", lang);
  await expect(section).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
  await expect(section.locator("h2")).toBeVisible();
  const version = await page.locator('meta[name="dropi-terms-version"]').getAttribute("content");
  expect(version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await expect(section).toContainText(version!);
  expect(await page.locator("script").count()).toBe(0);
  expect(await cspViolations(page)).toEqual([]);
});

// Privacy notice (#84): published at /privacy in the three languages, script-free, and
// not the landing page that the catch-all rewrite serves for unknown paths.
test("the privacy notice is published in each language", async ({ page, lang, pageErrors: _ }) => {
  const response = await page.goto(`/privacy#${lang}`);
  expect(response?.status()).toBe(200);
  await expect(page.locator("#waitlist-form")).toHaveCount(0);
  const section = page.locator(`section#${lang}`);
  await expect(section).toHaveAttribute("lang", lang);
  await expect(section).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
  await expect(section.locator("h2")).toHaveText(PRIVACY_TITLE[lang]);
  await expect(section).toContainText("2004"); // the data protection law (Organic Law 2004-63), in every language
  expect(await page.locator("script").count()).toBe(0);
  expect(await cspViolations(page)).toEqual([]);
});

// #197: an uncaught error on the landing page reaches the API, with nothing the visitor typed.
// No `pageErrors` fixture here: this test throws on purpose.
test("an uncaught error is reported to /api/client-errors without form values", async ({ page }) => {
  await page.goto("/");
  await page.locator("#email").fill("typed-secret@example.com");
  const [request, response] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith("/api/client-errors") && r.method() === "POST"),
    page.waitForResponse((r) => r.url().endsWith("/api/client-errors")),
    page.evaluate(() => {
      setTimeout(() => {
        throw new Error("e2e deliberate error");
      });
    }),
  ]);
  const body = request.postDataJSON() as Record<string, unknown>;
  expect(body).toMatchObject({ kind: "error", surface: "landing" });
  expect(String(body.message)).toContain("e2e deliberate error");
  expect(JSON.stringify(body)).not.toContain("typed-secret");
  expect(response.status()).toBe(204);
});
