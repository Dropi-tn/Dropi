// Landing page behaviour (#124): language switch, waitlist form, the time calculator
// (#125, src/calculator.ts) and the (removed, guarded) seller-guide dialog. Moved out of the inline <script> of index.html with
// the same behaviour, so the page needs no script hash in the CSP. Vite bundles it
// as a module (deferred: it runs once the document is parsed). No framework.
// Optional elements are looked up with guards: removing markup must never break the
// waitlist form (frontend rule 5).
import "./error-reporter"; // first: catches errors in the rest of the page (#197)
import copy from "./copy";
import { initCalculator, type Calculator } from "./calculator";
import { drawHeroStreet } from "./hero-street";

type Lang = "fr" | "ar" | "en";

const root = document.documentElement;
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
const isLang = (value: string | undefined): value is Lang => !!value && value in copy;
const currentLang = (): Lang => (isLang(root.lang) ? root.lang : "fr");
const text = (lang: Lang, key: string) => copy[lang][key] ?? "";

const message = byId("form-message");
let calculator: Calculator | null = null; // set once wired, below
const guideDialog = byId<HTMLDialogElement>("seller-guide-dialog");
const guideFormMessage = byId("guide-form-message");
const guideSubmit = byId<HTMLButtonElement>("guide-submit");

function clearMessage(el: HTMLElement | null) {
  if (!el) return;
  el.classList.remove("visible", "error");
  el.textContent = "";
}

function setLanguage(language: string | undefined) {
  const lang: Lang = isLang(language) ? language : "fr";
  root.lang = lang;
  root.dir = lang === "ar" ? "rtl" : "ltr";
  const strings = copy[lang];
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const value = strings[el.dataset.i18n ?? ""];
    if (value) el.textContent = value;
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-html]").forEach((el) => {
    const value = strings[el.dataset.i18nHtml ?? ""];
    if (value) el.innerHTML = value; // trusted copy from copy.ts only
  });
  document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]").forEach((el) => {
    const value = strings[el.dataset.i18nPlaceholder ?? ""];
    if (value) el.placeholder = value;
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-aria]").forEach((el) => {
    const value = strings[el.dataset.i18nAria ?? ""];
    if (value) el.setAttribute("aria-label", value);
  });
  // The privacy notice (#84) opens on the section in the chosen language.
  document.querySelectorAll<HTMLAnchorElement>("a[data-privacy-link]").forEach((link) => {
    link.href = `/privacy#${lang}`;
  });
  document.querySelectorAll<HTMLElement>("[data-lang]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.lang === lang));
  });
  document
    .querySelector(".lang-switch")
    ?.setAttribute("aria-label", lang === "ar" ? "اختيار اللغة" : lang === "en" ? "Choose language" : "Choisir la langue");
  document.title =
    lang === "ar"
      ? "Dropi — ابعث طردك من دارك"
      : lang === "en"
        ? "Dropi — Ship without leaving home"
        : "Dropi — Envoyez, sans bouger";
  clearMessage(message);
  clearMessage(guideFormMessage);
  calculator?.render();
}

document.querySelectorAll<HTMLElement>("[data-lang]").forEach((button) => {
  button.addEventListener("click", () => {
    setLanguage(button.dataset.lang);
    // The customer app (/app) opens in the chosen language.
    try {
      localStorage.setItem("dropi.lang", button.dataset.lang ?? "");
    } catch {
      // storage unavailable (private mode): the choice is just not remembered
    }
  });
});
setLanguage("fr");
drawHeroStreet(); // the hero's drawing (#659)

const honeypot = (form: HTMLFormElement) => {
  const field = form.elements.namedItem("website");
  return field instanceof HTMLInputElement ? field.value : "";
};

// Waitlist form.
const waitlistForm = byId<HTMLFormElement>("waitlist-form");
const emailInput = byId<HTMLInputElement>("email");
if (waitlistForm && emailInput && message) {
  waitlistForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const lang = currentLang();
    message.classList.add("visible");
    if (!emailInput.value.trim() || !emailInput.validity.valid) {
      message.classList.add("error");
      message.textContent = text(lang, "invalid");
      emailInput.setAttribute("aria-invalid", "true");
      emailInput.focus();
      return;
    }
    const button = waitlistForm.querySelector<HTMLButtonElement>('button[type="submit"]');
    const buttonLabel = button?.querySelector("span");
    if (button) {
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
    }
    if (buttonLabel) buttonLabel.textContent = text(lang, "sending");
    try {
      const response = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: emailInput.value.trim(), tag: "waitlist", website: honeypot(waitlistForm) }),
      });
      if (!response.ok) throw new Error("waitlist signup failed");
      message.classList.remove("error");
      message.textContent = text(lang, "success");
      emailInput.removeAttribute("aria-invalid");
      emailInput.value = "";
    } catch {
      message.classList.add("error");
      message.textContent = text(lang, "serverError");
    } finally {
      if (button) {
        button.disabled = false;
        button.removeAttribute("aria-busy");
      }
      if (buttonLabel) buttonLabel.textContent = text(lang, "formCta");
    }
  });
  emailInput.addEventListener("input", () => {
    emailInput.removeAttribute("aria-invalid");
    message.classList.remove("visible", "error");
  });
}

// Seller-guide dialog: removed from the markup (#7); wired only if present.
if (guideDialog) {
  byId("open-guide-form")?.addEventListener("click", () => {
    clearMessage(guideFormMessage);
    guideDialog.showModal();
    byId("guide-first-name")?.focus();
  });
  byId("close-guide-dialog")?.addEventListener("click", () => guideDialog.close());
}

const guideForm = byId<HTMLFormElement>("seller-guide-form");
const guideFirstName = byId<HTMLInputElement>("guide-first-name");
const guideEmail = byId<HTMLInputElement>("guide-email");
if (guideForm && guideFirstName && guideEmail && guideFormMessage) {
  const showGuideError = (lang: Lang, key: string, field: HTMLInputElement) => {
    guideFormMessage.classList.add("error");
    guideFormMessage.textContent = text(lang, key);
    field.setAttribute("aria-invalid", "true");
    field.focus();
  };
  const setGuideBusy = (busy: boolean, label: string) => {
    if (!guideSubmit) return;
    guideSubmit.disabled = busy;
    if (busy) guideSubmit.setAttribute("aria-busy", "true");
    else guideSubmit.removeAttribute("aria-busy");
    const span = guideSubmit.querySelector("span");
    if (span) span.textContent = label;
  };

  guideForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const lang = currentLang();
    guideFormMessage.classList.add("visible");
    guideFormMessage.classList.remove("error");
    if (!guideFirstName.value.trim()) return showGuideError(lang, "guideNameError", guideFirstName);
    if (!guideEmail.value.trim() || !guideEmail.validity.valid) return showGuideError(lang, "guideEmailError", guideEmail);

    setGuideBusy(true, text(lang, "guideSending"));
    const monthlyOrders = byId<HTMLSelectElement>("monthly-orders")?.value;
    try {
      const response = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: guideFirstName.value.trim(),
          email: guideEmail.value.trim(),
          tag: "seller-guide",
          website: honeypot(guideForm),
          ...(monthlyOrders ? { monthlyOrders } : {}),
        }),
      });
      if (!response.ok) throw new Error("seller guide signup failed");
      const successCopy = byId("guide-success-copy");
      if (successCopy) successCopy.textContent = text(lang, "guideSuccessCopy").replace("{name}", guideFirstName.value.trim());
      const unlocked = byId("guide-unlocked");
      if (unlocked) unlocked.hidden = false;
      guideDialog?.close();
      guideForm.reset();
      clearMessage(guideFormMessage);
      requestAnimationFrame(() => {
        unlocked?.scrollIntoView({ behavior: "smooth", block: "start" });
        unlocked?.focus({ preventScroll: true });
      });
    } catch {
      guideFormMessage.classList.add("visible", "error");
      guideFormMessage.textContent = text(lang, "guideServerError");
    } finally {
      setGuideBusy(false, text(lang, "guideSubmit"));
    }
  });
  for (const input of [guideFirstName, guideEmail]) {
    input.addEventListener("input", () => {
      input.removeAttribute("aria-invalid");
      guideFormMessage.classList.remove("visible", "error");
    });
  }
}

// Time calculator (#125). Its errors must never break the waitlist form above.
try {
  calculator = initCalculator(currentLang, (key) => text(currentLang(), key));
} catch (error) {
  console.error(error);
}
