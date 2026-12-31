import type { Me } from "@workspace/api-client-react";
import { cx } from "@workspace/ui";
import { useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useAuth } from "../../shared/auth";
import { LANGS, useLang, useOpsT, type OpsMessageId } from "../../shared/i18n";
import { consoleNav, type ConsoleGroupId, type ConsolePage } from "../../shared/roles";
import { isCurrentPath, staffIdentity } from "../today/logic";
import {
  BackIcon,
  CashIcon,
  CloseIcon,
  CouriersIcon,
  ShieldIcon,
  ShopsIcon,
  MenuIcon,
  OrdersIcon,
  PriceTablesIcon,
  SignOutIcon,
  SlotsIcon,
  SupportIcon,
  TodayIcon,
} from "./icons";

// The console's frame: a sidebar grouped by job on laptops (md+), a top bar with a
// menu button on phones and tablets (the same <nav>, shown as a panel). The groups
// come from the roles of GET /v1/me (`consoleNav`); the API checks them again.

const PAGES: Record<ConsolePage, { href: string; label: OpsMessageId; Icon: ComponentType<{ className?: string }> }> = {
  today: { href: "/", label: "navToday", Icon: TodayIcon },
  orders: { href: "/orders", label: "navOrders", Icon: OrdersIcon },
  slots: { href: "/slots", label: "navSlots", Icon: SlotsIcon },
  cash: { href: "/cash", label: "navCash", Icon: CashIcon },
  shops: { href: "/shops", label: "navShops", Icon: ShopsIcon },
  couriers: { href: "/couriers", label: "navCouriers", Icon: CouriersIcon },
  anomalies: { href: "/anomalies", label: "navAnomalies", Icon: ShieldIcon },
  support: { href: "/support", label: "navSupport", Icon: SupportIcon },
  priceTables: { href: "/price-tables", label: "navPriceTables", Icon: PriceTablesIcon },
};

const GROUP_LABEL: Record<ConsoleGroupId, OpsMessageId> = {
  today: "navGroupToday",
  operations: "navGroupOperations",
  care: "navGroupCare",
  configuration: "navGroupConfiguration",
};

const LANG_NAMES = { fr: "FR", en: "EN", ar: "عربي" } as const;

function Brand() {
  const t = useOpsT();
  return (
    // No aria-label: the visible "dropi ops" is the link's name (WCAG 2.5.3).
    <Link
      href="/"
      className="inline-flex min-h-11 items-center gap-2 text-2xl font-extrabold tracking-tight text-ink no-underline"
    >
      <span aria-hidden="true" className="grid size-8 place-items-center rounded-[10px_10px_10px_3px] bg-green text-lime">
        <svg viewBox="0 0 32 32" className="size-5" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="m7 12 9-5 9 5v9l-9 5-9-5z" />
          <path d="m7 12 9 5 9-5m-9 5v9" strokeWidth="1.6" />
        </svg>
      </span>
      dropi{" "}
      <span className="rounded-full bg-ink px-2 py-0.5 text-xs font-bold tracking-wide text-paper uppercase">{t("badge")}</span>
    </Link>
  );
}

function LangSwitch() {
  const t = useOpsT();
  const { lang, setLang } = useLang();
  return (
    <div role="group" aria-label={t("langLabel")} className="flex gap-1 rounded-full border border-line bg-white p-1">
      {LANGS.map((code) => (
        <button
          key={code}
          type="button"
          aria-pressed={lang === code}
          onClick={() => setLang(code)}
          className="min-h-9 min-w-11 flex-1 cursor-pointer rounded-full px-2.5 py-1.5 text-xs font-bold text-muted aria-pressed:bg-green aria-pressed:text-paper"
        >
          {LANG_NAMES[code]}
        </button>
      ))}
    </div>
  );
}

/**
 * The console's layout. `me` is the signed-in staff member once known (null while
 * signed out, not staff, or before the second factor): without it, only the brand,
 * the language switch and sign-out are shown.
 */
export function ConsoleLayout({ me, children }: { me: Me | null; children: ReactNode }) {
  const t = useOpsT();
  const { user, signOut } = useAuth();
  const [location] = useLocation();
  const groups = me ? consoleNav(me) : [];
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  // A page change closes the phone menu, and so does widening the window to the sidebar layout.
  useEffect(() => setOpen(false), [location]);
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 48rem)");
    const onChange = () => wide.matches && setOpen(false);
    wide.addEventListener("change", onChange);
    return () => wide.removeEventListener("change", onChange);
  }, []);

  // Open: focus the current (or first) link; Escape closes and gives focus back to the button.
  useEffect(() => {
    if (!open) return;
    const links = panel.current?.querySelectorAll<HTMLElement>("nav a");
    (panel.current?.querySelector<HTMLElement>('nav a[aria-current="page"]') ?? links?.[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      menuButton.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const skip = (
    <a href="#main" className="absolute -top-16 start-3 z-50 bg-lime px-4 py-3 focus:top-3">
      {t("skip")}
    </a>
  );

  if (groups.length === 0) {
    return (
      <>
        {skip}
        <header className="sticky top-0 z-20 border-b border-line bg-paper/95 backdrop-blur">
          <div className="mx-auto flex min-h-16 max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-2">
            <Brand />
            <div className="flex flex-wrap items-center gap-3">
              <LangSwitch />
              {user && (
                <button
                  type="button"
                  onClick={() => void signOut()}
                  className="min-h-11 cursor-pointer text-sm font-bold whitespace-nowrap text-green underline underline-offset-4"
                >
                  {t("signOut")}
                </button>
              )}
            </div>
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-6xl px-5 py-8">
          {children}
        </main>
      </>
    );
  }

  const identity = me ? staffIdentity(me) : null;
  return (
    <>
      {skip}
      <div className="min-h-dvh md:grid md:grid-cols-[15.5rem_minmax(0,1fr)]">
        {/* Phones and tablets: a top bar with the menu button. */}
        <header className="sticky top-0 z-30 flex min-h-16 items-center justify-between gap-3 border-b border-line bg-paper/95 px-4 backdrop-blur md:hidden">
          <Brand />
          <button
            ref={menuButton}
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((v) => !v)}
            className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-line bg-white px-4 font-bold text-ink"
          >
            {open ? <CloseIcon /> : <MenuIcon />}
            {t("menu")}
          </button>
        </header>

        {/* The navigation: a sticky sidebar on md+, a panel under the top bar on phones. */}
        <div
          id={panelId}
          ref={panel}
          className={cx(
            open ? "fixed inset-x-0 top-16 bottom-0 z-20 flex" : "hidden",
            "flex-col overflow-y-auto bg-paper md:sticky md:top-0 md:flex md:h-dvh md:border-e md:border-line md:bg-paper-deep/40",
          )}
        >
          <div className="hidden px-5 pt-5 pb-2 md:block">
            <Brand />
          </div>
          <nav aria-label={t("navLabel")} className="flex-1 space-y-5 px-3 py-4">
            {groups.map((group) => (
              <div key={group.id} className="space-y-1">
                {/* Not a heading: the page's h1 comes later in the DOM (review #530). */}
                <p id={`nav-${group.id}`} className="px-3 text-xs font-bold tracking-wide text-muted uppercase">
                  {t(GROUP_LABEL[group.id])}
                </p>
                <ul aria-labelledby={`nav-${group.id}`} className="space-y-0.5">
                  {group.pages.map((page) => {
                    const { href, label, Icon } = PAGES[page];
                    const current = isCurrentPath(location, href);
                    return (
                      <li key={page}>
                        <Link
                          href={href}
                          aria-current={current ? "page" : undefined}
                          className={cx(
                            "flex min-h-11 items-center gap-3 rounded-xl px-3 font-bold no-underline transition",
                            current ? "bg-green text-paper" : "text-ink hover:bg-white",
                          )}
                        >
                          <Icon className={current ? "text-lime" : "text-muted"} />
                          {t(label)}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>
          <div className="space-y-3 border-t border-line px-4 py-4">
            {identity && (
              <p className="px-1 text-sm">
                <span className="block text-xs font-bold text-muted">{t("signedInAs")}</span>
                <span dir="auto" className="block truncate font-bold text-ink">
                  {identity}
                </span>
              </p>
            )}
            <LangSwitch />
            <a
              href="/app/"
              className="flex min-h-11 items-center gap-3 rounded-xl px-1 text-sm font-bold text-ink no-underline hover:text-green"
            >
              <BackIcon className="text-muted" />
              {t("backToApp")}
            </a>
            <button
              type="button"
              onClick={() => void signOut()}
              className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl px-1 text-start text-sm font-bold text-coral"
            >
              <SignOutIcon />
              {t("signOut")}
            </button>
          </div>
        </div>

        <main id="main" className={cx("min-w-0 px-5 py-8 md:px-8 lg:px-10", open && "hidden md:block")}>
          <div className="mx-auto w-full max-w-6xl">{children}</div>
        </main>
      </div>
    </>
  );
}
