import { i18n, type Messages } from "@lingui/core";
import { I18nProvider, useLingui } from "@lingui/react";
import { DEFAULT_LANG, dirOf, isLang, LANGS, type Lang } from "@workspace/i18n";
import type frCatalog from "@workspace/i18n/catalogs/fr.json";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

// Lingui with the shared catalogs of lib/i18n (ADR 0013, #134). Catalogs are
// compiled at build time (`?lingui`, see lib/i18n/src/vite-plugin.ts) and each
// language is a separate chunk, loaded when chosen.

export { LANGS, type Lang };

/** The ids of one namespace, without its prefix (distributes over every catalog id). */
type IdsOf<Prefix extends string, Key = keyof typeof frCatalog> = Key extends `${Prefix}.${infer Id}` ? Id : never;

/** Ids of the customer app's messages, without the `app.` namespace. */
export type MessageId = IdsOf<"app">;

const loaders: Record<Lang, () => Promise<{ default: Messages }>> = {
  fr: () => import("@workspace/i18n/catalogs/fr.json?lingui"),
  ar: () => import("@workspace/i18n/catalogs/ar.json?lingui"),
  en: () => import("@workspace/i18n/catalogs/en.json?lingui"),
};

const STORAGE_KEY = "dropi.lang"; // shared with the landing page's language switch

function initialLang(): Lang {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (isLang(stored)) return stored;
  const nav = navigator.language.slice(0, 2);
  return isLang(nav) ? nav : DEFAULT_LANG;
}

const loaded = new Set<Lang>();

async function activate(lang: Lang) {
  if (!loaded.has(lang)) {
    const { default: messages } = await loaders[lang]();
    i18n.load(lang, messages);
    loaded.add(lang);
  }
  i18n.activate(lang);
}

type LangContext = { lang: Lang; setLang: (lang: Lang) => void };
const Ctx = createContext<LangContext | null>(null);

export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void activate(lang).then(() => {
      if (cancelled) return;
      document.documentElement.lang = lang;
      document.documentElement.dir = dirOf(lang);
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    localStorage.setItem(STORAGE_KEY, next);
    setLangState(next);
  }, []);
  const value = useMemo(() => ({ lang, setLang }), [lang, setLang]);

  if (!ready) return null; // first catalog: a few KB, before the first paint
  return (
    <I18nProvider i18n={i18n}>
      <Ctx.Provider value={value}>{children}</Ctx.Provider>
    </I18nProvider>
  );
}

export function useLang(): LangContext {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useLang outside LangProvider");
  return ctx;
}

/** `t("signInTitle")`, `t("resendIn", { s: 30 })`: the customer app's messages (`app.*`). */
export function useT() {
  const { i18n: active } = useLingui();
  return useCallback((id: MessageId, values?: Record<string, string | number>) => active._(`app.${id}`, values), [active]);
}

/** Ids of the ops console's messages, without the `ops.` namespace. */
export type OpsMessageId = IdsOf<"ops">;

/** `t("priceTablesTitle")`: the ops console's messages (`ops.*`, ADR 0013). */
export function useOpsT() {
  const { i18n: active } = useLingui();
  return useCallback((id: OpsMessageId, values?: Record<string, string | number>) => active._(`ops.${id}`, values), [active]);
}
