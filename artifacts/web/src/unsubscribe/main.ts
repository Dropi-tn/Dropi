import { i18n, type Messages } from "@lingui/core";
import { getEmailUnsubscribeStatus, unsubscribeEmail } from "@workspace/api-client-react/fetch";
import { DEFAULT_LANG, dirOf, isLang, LANGS, type Lang } from "@workspace/i18n";
import { h } from "../shared/dom";
import { classifyProblem, tokenFromPath, type Problem } from "./logic";
import "./unsubscribe.css";

// Unsubscribe page /u/:token (#229), opened from the link in an optional email: plain DOM,
// no React, no Firebase (ADR 0023's approach). Opening the page only reads the link's
// status; nothing changes until the button is pressed, so a link scanner that opens every
// link in an email unsubscribes no one. The token goes in request bodies, never in a query
// string, and the page sends no Referer (firebase.json). Text goes in as text only.

const loaders: Record<Lang, () => Promise<{ default: Messages }>> = {
  fr: () => import("@workspace/i18n/catalogs/fr.json?lingui=u"),
  ar: () => import("@workspace/i18n/catalogs/ar.json?lingui=u"),
  en: () => import("@workspace/i18n/catalogs/en.json?lingui=u"),
};
const STORAGE_KEY = "dropi.lang"; // shared with the landing page, the app and /t
const LANG_NAMES: Record<Lang, string> = { fr: "Français", ar: "العربية", en: "English" };

type View = "loading" | "active" | "working" | "done" | Problem;

const state: { lang: Lang; token: string | null; view: View; retry: (() => Promise<void>) | null } = {
  lang: initialLang(),
  token: tokenFromPath(window.location.pathname),
  view: "loading",
  retry: null,
};

function initialLang(): Lang {
  const fromUrl = new URLSearchParams(window.location.search).get("lang");
  if (isLang(fromUrl)) return fromUrl;
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(STORAGE_KEY);
  } catch {
    // storage blocked: fall back to the browser language
  }
  if (isLang(stored)) return stored;
  const nav = navigator.language.slice(0, 2);
  return isLang(nav) ? nav : DEFAULT_LANG;
}

const t = (id: string) => i18n._(`u.${id}`);

const loaded = new Set<Lang>();

async function activate(lang: Lang) {
  if (!loaded.has(lang)) {
    const { default: messages } = await loaders[lang]();
    i18n.load(lang, messages);
    loaded.add(lang);
  }
  i18n.activate(lang);
  state.lang = lang;
  document.documentElement.lang = lang;
  document.documentElement.dir = dirOf(lang);
  document.title = t("pageTitle");
}

async function switchLang(lang: Lang) {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // not remembered: fine
  }
  await activate(lang);
  render(false);
}

// --- Rendering ---------------------------------------------------------------

const buttonClass =
  "inline-flex min-h-11 cursor-pointer items-center justify-center rounded-full bg-green px-5 py-3 font-bold text-paper hover:bg-green-dark disabled:cursor-wait disabled:opacity-70";

function header(): HTMLElement {
  return h(
    "header",
    { class: "mx-auto flex max-w-xl items-center justify-between gap-3 px-4 py-4" },
    h("span", { class: "font-serif text-2xl font-bold text-green", dir: "ltr" }, "Dropi"),
    h(
      "nav",
      { "aria-label": t("language"), class: "flex gap-1" },
      ...LANGS.map((lang) => {
        const button = h(
          "button",
          {
            type: "button",
            lang,
            "aria-pressed": String(lang === state.lang),
            class:
              "min-h-11 min-w-11 cursor-pointer rounded-full px-3 text-sm font-bold " +
              (lang === state.lang ? "bg-green text-paper" : "text-green underline underline-offset-4"),
          },
          LANG_NAMES[lang],
        );
        button.addEventListener("click", () => void switchLang(lang));
        return button;
      }),
    ),
  );
}

function card(title: string, body: string | null, extra: HTMLElement | null, role?: string): HTMLElement {
  return h(
    "section",
    { class: "space-y-4 rounded-xl border border-line bg-white p-5", role },
    h("h1", { class: "font-serif text-2xl font-bold", tabindex: "-1" }, title),
    body === null ? null : h("p", {}, body),
    extra,
  );
}

function content(): HTMLElement {
  switch (state.view) {
    case "loading":
      return h("p", { role: "status" }, t("loading"));
    case "active":
    case "working": {
      const working = state.view === "working";
      const button = h(
        "button",
        { type: "button", class: buttonClass, disabled: working, "aria-busy": working ? "true" : undefined },
        working ? t("working") : t("confirm"),
      );
      button.addEventListener("click", () => void confirm());
      return card(t("active.title"), t("active.body"), button);
    }
    case "done":
      return card(t("done.title"), t("done.body"), null, "status");
    default: {
      const problem = state.view;
      const retry = h("button", { type: "button", class: buttonClass }, t("retry"));
      retry.addEventListener("click", () => void state.retry?.());
      return card(t(`problem.${problem}.title`), t(`problem.${problem}.body`), problem === "notFound" ? null : retry, "alert");
    }
  }
}

/** Redraws the page; `focus` moves focus to the new heading (after an action, not a language switch). */
function render(focus: boolean) {
  const root = document.getElementById("root");
  if (!root) return;
  root.replaceChildren(header(), h("main", { class: "mx-auto max-w-xl px-4 pb-10" }, content()));
  if (focus) root.querySelector<HTMLElement>("h1")?.focus();
}

function show(view: View, focus = true) {
  state.view = view;
  render(focus);
}

// --- Actions -----------------------------------------------------------------

async function load() {
  state.retry = load;
  if (!state.token) return show("notFound");
  show("loading", false);
  try {
    const { status } = await getEmailUnsubscribeStatus({ token: state.token });
    show(status === "active" ? "active" : "done");
  } catch (error) {
    show(classifyProblem(error, navigator.onLine));
  }
}

async function confirm() {
  if (!state.token || state.view === "working") return;
  state.retry = confirm;
  show("working", false);
  try {
    await unsubscribeEmail({ token: state.token });
    show("done");
  } catch (error) {
    show(classifyProblem(error, navigator.onLine));
  }
}

await activate(state.lang);
await load();
