import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

// Minimal language switch until the shared Lingui catalogs exist (#134, ADR 0013).
// Each entry keeps its strings in one `messages` object keyed by id so #134 can
// move them into the fr / ar-TN / en catalogs without touching the components.

export const LANGS = ["fr", "ar", "en"] as const;
export type Lang = (typeof LANGS)[number];
export type Messages<K extends string> = Record<Lang, Record<K, string>>;

const STORAGE_KEY = "dropi.lang";

function initialLang(): Lang {
  const stored = localStorage.getItem(STORAGE_KEY);
  if ((LANGS as readonly string[]).includes(stored ?? "")) return stored as Lang;
  const nav = navigator.language.slice(0, 2);
  return (LANGS as readonly string[]).includes(nav) ? (nav as Lang) : "fr";
}

type LangContext = { lang: Lang; setLang: (lang: Lang) => void };
const Ctx = createContext<LangContext | null>(null);

export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const setLang = useCallback((next: Lang) => {
    localStorage.setItem(STORAGE_KEY, next);
    setLangState(next);
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  }, [lang]);
  const value = useMemo(() => ({ lang, setLang }), [lang, setLang]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLang(): LangContext {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useLang outside LangProvider");
  return ctx;
}

/** `t(id, { n: 3 })` replaces `{n}` in the message of the current language. */
export function useT<K extends string>(messages: Messages<K>) {
  const { lang } = useLang();
  return useCallback(
    (id: K, vars?: Record<string, string | number>) =>
      messages[lang][id].replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? `{${name}}`)),
    [lang, messages],
  );
}
