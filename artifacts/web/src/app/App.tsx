import { QueryClientProvider } from "@tanstack/react-query";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { Link, Route, Router, Switch } from "wouter";
import { createQueryClient } from "../shared/api";
import { AuthProvider } from "../shared/auth";
import { LANGS, LangProvider, useLang, useT } from "../shared/i18n";
import { Loading } from "@workspace/ui";
import { SupportContact } from "./components/SupportContact";
import { HomePage } from "./pages/Home";
import { SignInPage } from "./pages/SignIn";
import { VerifyPhonePage } from "./pages/VerifyPhone";

// Address book (#138): its own chunk, loaded on first visit.
const AddressRoutes = lazy(() => import("./addresses"));
// My orders (#152): its own chunk too.
const OrderRoutes = lazy(() => import("./orders"));
// Booking flow (#151).
const BookRoutes = lazy(() => import("./book"));
// Account settings (#166).
const AccountRoute = lazy(() => import("./account"));

// Customer app, served at /app/* (Hosting rewrite /app/** -> /app/index.html).
export function App() {
  const [queryClient] = useState(createQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <LangProvider>
        <AuthProvider>
          <Router base="/app">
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

function Shell({ children }: { children: ReactNode }) {
  const t = useT();
  const { lang, setLang } = useLang();
  return (
    <>
      <a href="#main" className="absolute -top-16 start-3 z-50 bg-lime px-4 py-3 focus:top-3">
        {t("skip")}
      </a>
      <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-line bg-paper/95 px-5 backdrop-blur">
        <a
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
        </a>
        <div role="group" aria-label={t("langLabel")} className="flex gap-1 rounded-full border border-line p-1">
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
      <main id="main" className="mx-auto w-full max-w-md px-5 py-10">
        {children}
      </main>
      {/* On every screen, errors included (#167); empty until support_phone is set. */}
      <footer className="mx-auto w-full max-w-md border-t border-line px-5 py-6">
        <SupportContact />
      </footer>
    </>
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
    <section className="space-y-4">
      <p>{t("notFound")}</p>
      <Link href="/" className="font-bold text-green underline">
        {t("backHome")}
      </Link>
    </section>
  );
}
