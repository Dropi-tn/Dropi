import { QueryClientProvider } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Route, Router, Switch, useLocation } from "wouter";
import { createQueryClient } from "../shared/api";
import { AuthProvider } from "../shared/auth";
import { LANGS, LangProvider, useLang, useT } from "../shared/i18n";
import { cx, HomeIcon, ListIcon, Loading, ParcelIcon, UserIcon } from "@workspace/ui";
import { SupportContact } from "./components/SupportContact";
import type { MessageId } from "./messages";
import { useShowNav } from "./nav";
import { HomePage } from "./pages/Home";
import { SignInPage } from "./pages/SignIn";
import { VerifyPhonePage } from "./pages/VerifyPhone";
import { courierNav } from "../shared/page-transition";
import { VignetteView } from "@workspace/ui/iso/react";

/** Every page change: the courier rides across and the new page is uncovered behind it (#652). */
const PAGE_TRANSITION = courierNav("/app", 560);

// Address book (#138): its own chunk, loaded on first visit.
const AddressRoutes = lazy(() => import("./addresses"));
// My orders (#152): its own chunk too.
const OrderRoutes = lazy(() => import("./orders"));
// Booking flow (#151).
const BookRoutes = lazy(() => import("./book"));
// Account settings (#166).
const AccountRoute = lazy(() => import("./account"));
// Become a courier (#588).
const CourierRoute = lazy(() => import("./courier"));

// Customer app, served at /app/* (Hosting rewrite /app/** -> /app/index.html).
export function App() {
  const [queryClient] = useState(createQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <LangProvider>
        <AuthProvider>
          <Router base="/app" aroundNav={PAGE_TRANSITION}>
            <Shell>
              <Switch>
                <Route path="/" component={HomePage} />
                <Route path="/sign-in" component={SignInPage} />
                <Route path="/verify-phone" component={VerifyPhonePage} />
                <Route path="/addresses">
                  <LazyAddresses />
                </Route>
                <Route path="/addresses/*">
                  <LazyAddresses />
                </Route>
                <Route path="/book">
                  <Lazy>
                    <BookRoutes />
                  </Lazy>
                </Route>
                <Route path="/book/*">
                  <Lazy>
                    <BookRoutes />
                  </Lazy>
                </Route>
                <Route path="/account">
                  <Lazy>
                    <AccountRoute />
                  </Lazy>
                </Route>
                <Route path="/courier">
                  <Lazy>
                    <CourierRoute />
                  </Lazy>
                </Route>
                <Route path="/orders">
                  <LazyOrders />
                </Route>
                <Route path="/orders/*">
                  <LazyOrders />
                </Route>
                <Route component={NotFound} />
              </Switch>
            </Shell>
          </Router>
        </AuthProvider>
      </LangProvider>
    </QueryClientProvider>
  );
}

const LANG_NAMES = { fr: "FR", en: "EN", ar: "عربي" } as const;

// The signed-in destinations: a bottom tab bar on phones, a compact header nav from `md:`.
const NAV: ReadonlyArray<{ href: string; label: MessageId; Icon: typeof HomeIcon; active: (path: string) => boolean }> = [
  { href: "/", label: "nav.home", Icon: HomeIcon, active: (path) => path === "/" },
  { href: "/book/addresses", label: "nav.send", Icon: ParcelIcon, active: (path) => path.startsWith("/book") },
  { href: "/orders", label: "nav.orders", Icon: ListIcon, active: (path) => path.startsWith("/orders") },
  // The address book is reached from the account, so it lights the Account tab (#564).
  {
    href: "/account",
    label: "nav.account",
    Icon: UserIcon,
    active: (path) => path.startsWith("/account") || path.startsWith("/addresses"),
  },
];

function Shell({ children }: { children: ReactNode }) {
  const t = useT();
  const { lang, setLang } = useLang();
  const [path] = useLocation();
  const showNav = useShowNav();
  // A new page opens at the top (wouter keeps the scroll position, #564). The path excludes the
  // query, so filters and other changes within a page don't scroll.
  const shownPath = useRef(path);
  useEffect(() => {
    if (path === shownPath.current) return;
    shownPath.current = path;
    window.scrollTo(0, 0);
  }, [path]);
  // The booking flow keeps its own bottom button in thumb reach: no tab bar there.
  const showTabBar = showNav && !path.startsWith("/book");
  // Lists read better wider on tablets and desktops; forms keep a reading width.
  const wide = path === "/" || path === "/orders"; // the order detail keeps the reading width
  // The home is a dashboard (#645): figures and a table use a desktop width. The sign-in page
  // sets its street beside the form on large screens (#646).
  const width = cx(
    "mx-auto w-full max-w-md",
    path === "/" ? "md:max-w-3xl lg:max-w-5xl" : wide && "md:max-w-2xl",
    path === "/sign-in" && "sm:max-w-xl lg:max-w-5xl",
  );
  return (
    <>
      <a href="#main" className="absolute -top-16 start-3 z-50 bg-lime px-4 py-3 focus:top-3">
        {t("skip")}
      </a>
      <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-line bg-paper/95 px-5 lg:gap-4 backdrop-blur">
        {/* The app's home, not the landing page (#653). */}
        <Link
          href="/"
          aria-label={t("home")}
          className="inline-flex items-center gap-2 text-2xl font-extrabold tracking-tight no-underline"
        >
          <span aria-hidden="true" className="grid size-8 place-items-center rounded-[10px_10px_10px_3px] bg-green text-lime">
            <svg viewBox="0 0 32 32" className="size-5" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="m7 12 9-5 9 5v9l-9 5-9-5z" />
              <path d="m7 12 9 5 9-5m-9 5v9" strokeWidth="1.6" />
            </svg>
          </span>
          dropi
        </Link>
        {showNav && (
          // Below `lg` (an upright tablet), labels only, no icons: the French ones must fit (#689).
          <nav aria-label={t("nav.label")} className="hidden items-center gap-1 md:flex lg:ms-4">
            {NAV.map(({ href, label, Icon, active }) => (
              <Link
                key={href}
                href={href}
                aria-current={active(path) ? "page" : undefined}
                className="inline-flex min-h-11 items-center gap-2 rounded-full px-2 text-sm font-bold text-muted no-underline lg:px-3 transition hover:text-ink aria-[current=page]:bg-paper-deep aria-[current=page]:text-green"
              >
                <Icon className="hidden size-5 lg:block" />
                {t(label)}
              </Link>
            ))}
          </nav>
        )}
        <div role="group" aria-label={t("langLabel")} className="ms-auto flex gap-1 rounded-full border border-line p-1">
          {LANGS.map((code) => (
            <button
              key={code}
              type="button"
              aria-pressed={lang === code}
              onClick={() => setLang(code)}
              className="cursor-pointer rounded-full px-2.5 py-1.5 text-xs font-bold text-muted aria-pressed:bg-green aria-pressed:text-paper"
            >
              {LANG_NAMES[code]}
            </button>
          ))}
        </div>
      </header>
      <main id="main" className={cx(width, "px-5 py-8 md:py-10")}>
        {children}
      </main>
      {/* On every screen, errors included (#167); empty until support_phone is set. */}
      <footer className={cx(width, "border-t border-line px-5 py-6")}>
        <SupportContact />
      </footer>
      {showTabBar && (
        <>
          {/* Room for the fixed tab bar, so it never covers the end of the page. */}
          <div aria-hidden="true" className="h-[calc(4.5rem+env(safe-area-inset-bottom))] md:hidden" />
          <TabBar path={path} />
        </>
      )}
    </>
  );
}

/** Phones only: the four destinations within thumb reach, above the home indicator. */
function TabBar({ path }: { path: string }) {
  const t = useT();
  return (
    <nav
      aria-label={t("nav.label")}
      className="safe-x fixed inset-x-0 bottom-0 z-20 border-t border-line bg-paper/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
    >
      <div className="mx-auto grid max-w-md grid-cols-4">
        {NAV.map(({ href, label, Icon, active }) => (
          <Link
            key={href}
            href={href}
            aria-current={active(path) ? "page" : undefined}
            className="group flex min-h-16 flex-col items-center justify-center gap-1 px-1 text-xs font-bold text-muted no-underline aria-[current=page]:text-green"
          >
            <span className="grid h-7 w-12 place-items-center rounded-full transition group-aria-[current=page]:bg-lime">
              <Icon className="size-5" />
            </span>
            {t(label)}
          </Link>
        ))}
      </div>
    </nav>
  );
}

function LazyAddresses() {
  const t = useT();
  return (
    <Suspense fallback={<Loading>{t("loading")}</Loading>}>
      <AddressRoutes />
    </Suspense>
  );
}

function Lazy({ children }: { children: ReactNode }) {
  const t = useT();
  return <Suspense fallback={<Loading>{t("loading")}</Loading>}>{children}</Suspense>;
}

function LazyOrders() {
  const t = useT();
  return (
    <Suspense fallback={<Loading>{t("loading")}</Loading>}>
      <OrderRoutes />
    </Suspense>
  );
}

function NotFound() {
  const t = useT();
  return (
    <section className="flex flex-col items-start gap-4">
      <VignetteView name="deadEnd" className="h-28 w-auto" />
      <p>{t("notFound")}</p>
      <Link href="/" className="font-bold text-green underline">
        {t("backHome")}
      </Link>
    </section>
  );
}
