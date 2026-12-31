import { i18n, type Messages } from "@lingui/core";
import {
  ApiError,
  getConfig,
  setAppCheckTokenGetter,
  trackParcel,
  type ClientConfig,
  type OrderStatus,
  type TrackedParcel,
} from "@workspace/api-client-react/fetch";
import { DEFAULT_LANG, dirOf, formatDateTime, formatMillimes, isLang, isolate, LANGS, ltr, type Lang } from "@workspace/i18n";
import { formatPhone } from "../app/phone";
import {
  amountToPay,
  classifyError,
  FINAL_STATUSES,
  nextDelayMs,
  PROBLEM_STATUSES,
  showsPickupSlot,
  showsCodeHint,
  statusKey,
  stepReached,
  STEPS,
  timelineNewestFirst,
  tokenFromPath,
  type LoadProblem,
} from "./logic";
import { daypart, journeySvg } from "@workspace/ui/iso";
import "./tracking.css";

// Recipient tracking page /t/:token (#162, ADR 0023): plain DOM, no React, no Firebase
// Auth. Text goes in with textContent only (never innerHTML). The token is sent in the
// request body, never in a query string, and the page sends no Referer (firebase.json).

const loaders: Record<Lang, () => Promise<{ default: Messages }>> = {
  fr: () => import("@workspace/i18n/catalogs/fr.json?lingui=t"),
  ar: () => import("@workspace/i18n/catalogs/ar.json?lingui=t"),
  en: () => import("@workspace/i18n/catalogs/en.json?lingui=t"),
};
const STORAGE_KEY = "dropi.lang"; // shared with the landing page and the app
const LANG_NAMES: Record<Lang, string> = { fr: "Français", ar: "العربية", en: "English" };

const isLocal = ["localhost", "127.0.0.1"].includes(window.location.hostname);
const APP_CHECK_SITE_KEY: string = import.meta.env.VITE_APP_CHECK_SITE_KEY ?? "";
const FIREBASE_APP_ID: string = import.meta.env.VITE_FIREBASE_APP_ID ?? "";

/** Statuses where the attempt number helps the recipient (#468): a delivery failed, another may come. */
const ATTEMPT_SHOWN: readonly OrderStatus[] = ["failed_attempt", "in_transit"];

type State = {
  lang: Lang;
  token: string | null;
  parcel: TrackedParcel | null;
  etag: string | null;
  problem: LoadProblem | null;
  loading: boolean;
  config: ClientConfig | null;
  /** When the API last answered about this parcel. */
  checkedAt: Date | null;
};

const state: State = {
  lang: initialLang(),
  token: tokenFromPath(window.location.pathname),
  parcel: null,
  etag: null,
  problem: null,
  loading: true,
  config: null,
  checkedAt: null,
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

const t = (id: string, values?: Record<string, string | number>) => i18n._(`t.${id}`, values);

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

// --- DOM helpers -------------------------------------------------------------

type Attrs = Record<string, string | boolean | undefined>;
type Child = Node | string | null | false | undefined;

function h(tag: string, attrs: Attrs = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    if (key === "class") el.className = String(value);
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children) {
    if (child === null || child === false || child === undefined) continue;
    el.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return el;
}

const time = (iso: string) => formatDateTime(new Date(iso), state.lang, { dateStyle: "medium", timeStyle: "short" });

// --- Rendering ---------------------------------------------------------------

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
            "data-focus": `lang-${lang}`,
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

function problemView(problem: LoadProblem): HTMLElement {
  const retry = h(
    "button",
    {
      type: "button",
      "data-focus": "refresh",
      class:
        "inline-flex cursor-pointer items-center justify-center rounded-full bg-green px-5 py-3 font-bold text-paper hover:bg-green-dark",
    },
    t("retry"),
  );
  retry.addEventListener("click", () => void refresh(true));
  return h(
    "section",
    { class: "space-y-3 rounded-xl border border-line bg-white p-5", role: "alert" },
    h("h1", { class: "font-serif text-2xl font-bold" }, t(`problem.${problem}.title`)),
    h("p", {}, t(`problem.${problem}.body`)),
    problem === "notFound" ? null : retry,
  );
}

function progress(parcel: TrackedParcel): HTMLElement {
  const reached = stepReached(parcel);
  const problem = PROBLEM_STATUSES.has(parcel.status);
  return h(
    "ol",
    { class: "grid grid-cols-4 gap-2", "aria-label": t("progress") },
    ...STEPS.map((step, i) => {
      const done = i <= reached;
      const current = i === reached;
      return h(
        "li",
        { class: "space-y-2 text-center text-xs", "aria-current": current ? "step" : undefined },
        h("span", {
          class: "block h-2 rounded-full " + (done ? (problem && current ? "bg-coral" : "bg-green") : "bg-paper-deep"),
          "aria-hidden": "true",
        }),
        h("span", { class: done ? "font-bold" : "text-muted" }, t(`status.${statusKey(step as OrderStatus)}`)),
      );
    }),
  );
}

/** The parcel's journey as a small street (#648), across the top of the status card. Decorative. */
function journey(status: OrderStatus): HTMLElement {
  const frame = h("div", {
    class: "-mx-5 -mt-5 h-44 overflow-hidden rounded-t-xl bg-paper-deep sm:h-52",
    "data-journey": status,
    "data-daypart": daypart(), // night in Tunis: lit windows, a night sky (#679)
  });
  frame.append(journeySvg(status));
  return frame;
}

function contact(): HTMLElement | null {
  const phone = state.config?.supportPhone;
  if (!phone) return null;
  return h(
    "nav",
    { "aria-label": t("contactLabel"), class: "space-y-2 rounded-xl border border-line bg-white p-4" },
    h("p", { class: "font-bold" }, t("contactTitle")),
    h("p", { class: "text-sm text-muted" }, t("contactBody")),
    h(
      "div",
      { class: "flex flex-wrap gap-x-4 gap-y-2" },
      h(
        "a",
        { href: `tel:${phone}`, "data-focus": "call", class: "font-bold text-green underline underline-offset-4" },
        t("contactCall", { phone: ltr(formatPhone(phone.replace(/^\+216/, ""))) }),
      ),
      state.config?.supportWhatsapp
        ? h(
            "a",
            {
              href: `https://wa.me/${phone.slice(1)}`,
              "data-focus": "whatsapp",
              target: "_blank",
              rel: "noopener noreferrer",
              class: "font-bold text-green underline underline-offset-4",
            },
            t("contactWhatsapp"),
          )
        : null,
    ),
  );
}

function parcelView(parcel: TrackedParcel): HTMLElement {
  const key = statusKey(parcel.status);
  const problem = PROBLEM_STATUSES.has(parcel.status);
  const toPay = amountToPay(parcel);
  const refreshButton = h(
    "button",
    { type: "button", "data-focus": "refresh", class: "cursor-pointer font-bold text-green underline underline-offset-4" },
    t("refresh"),
  );
  refreshButton.addEventListener("click", () => void refresh(true));

  return h(
    "div",
    { class: "space-y-5" },
    h(
      "div",
      { class: "space-y-1" },
      h("h1", { class: "font-serif text-3xl font-bold" }, t("title")),
      h(
        "p",
        { class: "text-muted" },
        t("parcelCode"),
        " ",
        h("span", { dir: "ltr", class: "font-mono font-bold text-ink" }, parcel.publicCode),
        " · ",
        t("forRecipient", { initials: isolate(parcel.recipientInitials) }),
      ),
    ),
    h(
      "section",
      {
        class: "space-y-4 rounded-xl border p-5 " + (problem ? "border-coral bg-coral-tint" : "border-line bg-white"),
      },
      journey(parcel.status),
      h("p", { class: "text-sm font-bold text-muted" }, t("statusNow")),
      h("p", { class: "font-serif text-2xl font-bold", "data-status": parcel.status }, t(`status.${key}`)),
      h("p", {}, t(`hint.${key}`)),
      parcel.courierFirstName ? h("p", { class: "font-bold" }, t("courier", { name: parcel.courierFirstName })) : null,
      // #468: "attempt 2 of 3" once a delivery failed, while the parcel can still come.
      parcel.deliveryAttempts > 0 && ATTEMPT_SHOWN.includes(parcel.status)
        ? h("p", { class: "font-bold" }, t("attempt", { n: parcel.deliveryAttempts, max: parcel.maxDeliveryAttempts }))
        : null,
      progress(parcel),
    ),
    toPay === null
      ? null
      : h(
          "p",
          { class: "rounded-xl border border-line bg-white p-4 text-lg font-bold", "data-to-pay": true },
          t("toPay", { amount: ltr(formatMillimes(toPay, state.lang)) }),
        ),
    showsCodeHint(parcel.status)
      ? h(
          "section",
          { class: "space-y-1 rounded-xl bg-lime p-4", "aria-labelledby": "code-hint" },
          h("h2", { id: "code-hint", class: "font-bold" }, t("codeTitle")),
          h("p", {}, t("codeBody")),
        )
      : null,
    parcel.slot && showsPickupSlot(parcel.status)
      ? h(
          "p",
          { "data-pickup-slot": "" },
          h("span", { class: "font-bold" }, t("slot")),
          " ",
          t("slotRange", {
            date: formatDateTime(new Date(parcel.slot.startsAt), state.lang, { weekday: "long", day: "numeric", month: "long" }),
            start: formatDateTime(new Date(parcel.slot.startsAt), state.lang, { timeStyle: "short" }),
            end: formatDateTime(new Date(parcel.slot.endsAt), state.lang, { timeStyle: "short" }),
          }),
        )
      : null,
    h(
      "section",
      { class: "space-y-3", "aria-labelledby": "timeline" },
      h("h2", { id: "timeline", class: "text-lg font-bold" }, t("timeline")),
      h(
        "ol",
        { class: "space-y-3 border-s-2 border-line ps-4" },
        ...timelineNewestFirst(parcel).map((event, i) =>
          h(
            "li",
            { "aria-current": i === 0 ? "step" : undefined },
            h("span", { class: "block " + (i === 0 ? "font-bold" : "") }, t(`status.${statusKey(event.status)}`)),
            h("time", { datetime: event.at, class: "block text-sm text-muted" }, time(event.at)),
          ),
        ),
      ),
    ),
    h(
      "p",
      { class: "flex flex-wrap items-center gap-x-3 text-sm text-muted" },
      h("span", {}, t("updated", { time: time(parcel.updatedAt) })),
      // Says the page is alive when nothing changed (#641); nothing to check after a final status.
      FINAL_STATUSES.has(parcel.status) ? null : h("span", { "data-checked": true }, checkedText()),
      FINAL_STATUSES.has(parcel.status) ? null : refreshButton,
    ),
    contact(),
  );
}

const checkedText = () =>
  state.checkedAt ? t("checked", { time: formatDateTime(state.checkedAt, state.lang, { timeStyle: "medium" }) }) : "";

/** Screen readers announce changes inside a region that stays in the page, so it lives outside `#root`. */
const announcer = h("p", { role: "status", class: "sr-only" });

/** Rebuilds the page; the focused control (`data-focus`) gets the focus back (#641). */
function render() {
  const root = document.getElementById("root");
  if (!root) return;
  const focused = root.contains(document.activeElement) ? document.activeElement?.getAttribute("data-focus") : null;
  let body: HTMLElement;
  if (!state.token) body = problemView("notFound");
  else if (state.parcel) {
    body = h(
      "div",
      { class: "space-y-4" },
      state.problem && state.problem !== "notFound"
        ? h("p", { role: "status", class: "rounded-xl bg-coral-tint p-3 text-sm" }, t(`problem.${state.problem}.banner`))
        : null,
      parcelView(state.parcel),
    );
  } else if (state.problem) body = h("div", { class: "space-y-4" }, problemView(state.problem), contact());
  else body = h("p", { role: "status", class: "text-muted" }, t("loading"));
  root.replaceChildren(header(), h("main", { class: "mx-auto max-w-xl px-4 pb-10" }, body));
  if (focused) root.querySelector<HTMLElement>(`[data-focus="${focused}"]`)?.focus({ preventScroll: true });
}

// --- Data --------------------------------------------------------------------

let timer: ReturnType<typeof setTimeout> | undefined;

function schedule(ms: number) {
  clearTimeout(timer);
  if (state.parcel && FINAL_STATUSES.has(state.parcel.status)) return; // nothing changes any more
  if (state.problem === "notFound") return;
  timer = setTimeout(() => void refresh(false), ms);
}

async function refresh(manual: boolean) {
  if (!state.token) return;
  if (!manual && document.visibilityState === "hidden") return; // resumes on visibilitychange
  let etag: string | null = null;
  let retryAfter: string | null = null;
  const before = { status: state.parcel?.status, problem: state.problem };
  let unchanged = false;
  try {
    const parcel = await trackParcel(
      { token: state.token },
      {
        headers: state.etag && state.parcel ? { "If-None-Match": state.etag } : undefined,
        onResponse: (res) => {
          etag = res.headers.get("ETag");
          retryAfter = res.headers.get("Retry-After");
        },
      },
    );
    state.parcel = parcel;
    state.etag = etag;
    state.problem = null;
    state.checkedAt = new Date();
  } catch (error) {
    const problem = classifyError(error, navigator.onLine);
    state.problem = problem === "notModified" ? null : problem;
    if (problem === "notModified") {
      state.checkedAt = new Date();
      unchanged = before.problem === null;
    }
    if (problem === "notFound") state.parcel = null;
    if (!(error instanceof ApiError) && !(error instanceof TypeError)) console.error(error);
  }
  state.loading = false;
  const checked = document.querySelector("[data-checked]");
  if (unchanged && checked)
    checked.textContent = checkedText(); // the rest of the page is already right
  else render();
  const status = state.parcel?.status;
  if (status && before.status && status !== before.status) announcer.textContent = t(`status.${statusKey(status)}`);
  else if (manual && before.status && state.problem === null) announcer.textContent = checkedText();
  schedule(nextDelayMs(state.problem, retryAfter));
}

async function switchLang(lang: Lang) {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // storage blocked: the choice lasts for this page only
  }
  await activate(lang);
  render();
}

async function setUpAppCheck() {
  if (isLocal || !APP_CHECK_SITE_KEY) return;
  const { createAppCheckTokenGetter } = await import("./app-check");
  setAppCheckTokenGetter(await createAppCheckTokenGetter(APP_CHECK_SITE_KEY, FIREBASE_APP_ID));
}

async function start() {
  await activate(state.lang);
  document.body.append(announcer);
  render();
  if (!state.token) return;
  try {
    await setUpAppCheck();
  } catch (error) {
    console.error(error); // the lookup then fails with 401 and shows the generic problem
  }
  void getConfig()
    .then((config) => {
      state.config = config;
      render();
    })
    .catch(() => undefined); // the contact block is optional
  await refresh(true);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refresh(false);
  });
  window.addEventListener("online", () => void refresh(false));
}

void start();
