import { QueryClientProvider } from "@tanstack/react-query";
import { getGetMeQueryKey, useGetMe } from "@workspace/api-client-react";
import { Alert, buttonClass, Loading, PageTitle } from "@workspace/ui";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { Link, Redirect, Route, Router, Switch } from "wouter";
import { apiReason, createQueryClient } from "../shared/api";
import { AuthProvider, useAuth } from "../shared/auth";
import { LANGS, LangProvider, useLang, useOpsT } from "../shared/i18n";
import { canOpenOpsConsole, consoleAreas } from "../shared/roles";
import { StaffMfa } from "./StaffMfa";

// Ops console, served at /ops/* (Hosting rewrite /ops/** -> /ops/index.html, ADR 0013).
// Same origin as the customer app, so the Firebase session is shared: staff sign in
// at /app, then come here. The roles shown here only decide what to render; every
// /v1/ops endpoint checks the role in Postgres again (ADR 0007).
const OrdersPage = lazy(() => import("./pages/Orders"));
const PriceTablesPage = lazy(() => import("./pages/PriceTables"));
const PriceTableEditorPage = lazy(() => import("./pages/PriceTableEditor"));
const SupportPage = lazy(() => import("./pages/Support"));
const CashPage = lazy(() => import("./pages/Cash"));
const SlotsPage = lazy(() => import("./pages/Slots"));

export function OpsApp() {
  const [queryClient] = useState(createQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <LangProvider>
        <AuthProvider>
          <Router base="/ops">
            <Shell>
              <StaffOnly>
                <Suspense fallback={<OpsLoading />}>
                  <Switch>
                    <Route path="/">
                      <Home />
                    </Route>
                    <Route path="/orders" component={OrdersPage} />
                    <Route path="/price-tables" component={PriceTablesPage} />
                    <Route path="/price-tables/:id" component={PriceTableEditorPage} />
                    <Route path="/support" component={SupportPage} />
                    <Route path="/cash" component={CashPage} />
                    <Route path="/slots" component={SlotsPage} />
                    <Route component={NotFound} />
                  </Switch>
                </Suspense>
              </StaffOnly>
            </Shell>
          </Router>
        </AuthProvider>
      </LangProvider>
    </QueryClientProvider>
  );
}

const LANG_NAMES = { fr: "FR", en: "EN", ar: "عربي" } as const;

function Shell({ children }: { children: ReactNode }) {
  const t = useOpsT();
  const { lang, setLang } = useLang();
  const { user, signOut } = useAuth();
  const me = useGetMe({ query: { queryKey: getGetMeQueryKey(), enabled: Boolean(user) } });
  const areas = me.data ? consoleAreas(me.data) : { ops: false, support: false };
  return (
    <>
      <a href="#main" className="absolute -top-16 start-3 z-50 bg-lime px-4 py-3 focus:top-3">
        {t("skip")}
      </a>
      <header className="sticky top-0 z-20 border-b border-line bg-paper/95 backdrop-blur">
        {/* Wraps on narrow phones (brand, then language and sign-out) instead of widening the page. */}
        <div className="mx-auto flex min-h-16 max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-2">
          {/* No aria-label: the visible "dropi ops" is the link's name (WCAG 2.5.3). */}
          <Link href="/" className="inline-flex items-center gap-2 text-2xl font-extrabold tracking-tight no-underline">
            <span aria-hidden="true" className="grid size-8 place-items-center rounded-[10px_10px_10px_3px] bg-green text-lime">
              <svg viewBox="0 0 32 32" className="size-5" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="m7 12 9-5 9 5v9l-9 5-9-5z" />
                <path d="m7 12 9 5 9-5m-9 5v9" strokeWidth="1.6" />
              </svg>
            </span>
            dropi{" "}
            <span className="rounded-full bg-ink px-2 py-0.5 text-xs font-bold tracking-wide text-paper uppercase">
              {t("badge")}
            </span>
          </Link>
          <div className="flex flex-wrap items-center gap-3">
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
            {user && (
              <button type="button" onClick={() => void signOut()} className={buttonClass("link", "text-sm whitespace-nowrap")}>
                {t("signOut")}
              </button>
            )}
          </div>
        </div>
        {user && (
          <nav
            aria-label={t("navLabel")}
            className="mx-auto flex max-w-6xl flex-wrap gap-x-5 gap-y-1 px-5 pb-2 text-sm font-bold"
          >
            {areas.ops && (
              <>
                <Link href="/orders" className={(active) => (active ? "text-green underline" : "text-muted no-underline")}>
                  {t("navOrders")}
                </Link>
                <Link href="/price-tables" className={(active) => (active ? "text-green underline" : "text-muted no-underline")}>
                  {t("navPriceTables")}
                </Link>
                <Link href="/cash" className={(active) => (active ? "text-green underline" : "text-muted no-underline")}>
                  {t("navCash")}
                </Link>
                <Link href="/slots" className={(active) => (active ? "text-green underline" : "text-muted no-underline")}>
                  {t("navSlots")}
                </Link>
              </>
            )}
            {areas.support && (
              <Link href="/support" className={(active) => (active ? "text-green underline" : "text-muted no-underline")}>
                {t("navSupport")}
              </Link>
            )}
            <a href="/app/" className="text-muted no-underline">
              {t("backToApp")}
            </a>
          </nav>
        )}
      </header>
      <main id="main" className="mx-auto w-full max-w-6xl px-5 py-8">
        {children}
      </main>
    </>
  );
}

/** Renders the console only for a signed-in, provisioned user with an ops role. */
function StaffOnly({ children }: { children: ReactNode }) {
  const t = useOpsT();
  const { user, error } = useAuth();
  const me = useGetMe({ query: { queryKey: getGetMeQueryKey(), enabled: Boolean(user) } });

  if (error) return <Alert>{t("configError")}</Alert>;
  if (user === undefined) return <OpsLoading />;
  // Not signed in, or signed in but never opened the customer app (no Dropi account yet).
  if (!user || apiReason(me.error) === "not_provisioned") return <SignedOut />;
  if (me.isError) {
    return (
      <section className="space-y-4">
        <Alert>{t("errorGeneric")}</Alert>
        <button type="button" onClick={() => void me.refetch()} className={buttonClass("link")}>
          {t("retry")}
        </button>
      </section>
    );
  }
  if (!me.data) return <OpsLoading />;
  if (!canOpenOpsConsole(me.data)) return <NotStaff />;
  // Staff MFA (#104): the API refuses ops routes until this session has a second factor.
  if (me.data.staffMfa === "required") return <StaffMfa onDone={() => me.refetch()} />;
  return <>{children}</>;
}

function SignedOut() {
  const t = useOpsT();
  return (
    <section className="max-w-md space-y-6">
      <PageTitle>{t("signedOutTitle")}</PageTitle>
      <p className="text-muted">{t("signedOutText")}</p>
      <a href="/app/sign-in" className={buttonClass("primary", "no-underline")}>
        {t("signedOutCta")}
      </a>
    </section>
  );
}

function NotStaff() {
  const t = useOpsT();
  return (
    <section className="max-w-md space-y-6">
      <PageTitle>{t("notStaffTitle")}</PageTitle>
      <p className="text-muted">{t("notStaffText")}</p>
      <a href="/app/" className={buttonClass("secondary", "no-underline")}>
        {t("backToApp")}
      </a>
    </section>
  );
}

function OpsLoading() {
  const t = useOpsT();
  return <Loading>{t("loading")}</Loading>;
}

/** The start page for the roles held: orders for ops and admin, support for support only. */
function Home() {
  const me = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  if (!me.data) return <OpsLoading />;
  return <Redirect to={consoleAreas(me.data).ops ? "/orders" : "/support"} replace />;
}

function NotFound() {
  return <Home />;
}
