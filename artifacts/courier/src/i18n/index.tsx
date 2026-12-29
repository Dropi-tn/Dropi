import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { getLocales } from "expo-localization";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { I18nManager } from "react-native";
import { DEFAULT_LANG, isLang, type Lang } from "@workspace/i18n";
import { messages as ar } from "./messages.ar";
import { messages as en } from "./messages.en";
import { messages as fr } from "./messages.fr";

// The courier.* messages of lib/i18n (compiled by scripts/compile-catalogs.mjs). All three
// are bundled: they are small and the app must work offline from the first start.
const CATALOGS = { fr, ar, en } as const;

/** The phone's first language we support, else French (#134). */
export function deviceLang(tags: readonly (string | null | undefined)[]): Lang {
  for (const tag of tags) {
    const code = tag?.slice(0, 2).toLowerCase();
    if (isLang(code)) return code;
  }
  return DEFAULT_LANG;
}

export function activate(lang: Lang): void {
  i18n.load(lang, CATALOGS[lang]);
  i18n.activate(lang);
  // Arabic lays out right to left. React Native applies a direction change after a reload.
  const rtl = lang === "ar";
  I18nManager.allowRTL(rtl);
  if (I18nManager.isRTL !== rtl) I18nManager.forceRTL(rtl);
}

const LangContext = createContext<{ lang: Lang; setLang: (l: Lang) => void }>({ lang: DEFAULT_LANG, setLang: () => {} });
export const useLang = () => useContext(LangContext);

export function LangProvider({ children, initial }: { children: ReactNode; initial?: Lang }) {
  const [lang, setLangState] = useState<Lang>(() => {
    const l = initial ?? deviceLang(getLocales().map((x) => x.languageTag));
    activate(l);
    return l;
  });
  const value = useMemo(
    () => ({
      lang,
      setLang: (l: Lang) => {
        activate(l);
        setLangState(l);
      },
    }),
    [lang],
  );
  return (
    <LangContext.Provider value={value}>
      <I18nProvider i18n={i18n}>{children}</I18nProvider>
    </LangContext.Provider>
  );
}

export { i18n };
