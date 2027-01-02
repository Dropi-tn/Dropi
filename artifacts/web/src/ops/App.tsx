import { QueryClientProvider } from "@tanstack/react-query";
import { getGetMeQueryKey, useGetMe } from "@workspace/api-client-react";
import { Alert, buttonClass, Loading, PageTitle } from "@workspace/ui";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { Redirect, Route, Router, Switch } from "wouter";
import { apiReason, createQueryClient } from "../shared/api";
import { AuthProvider, useAuth } from "../shared/auth";
import { LangProvider, useOpsT } from "../shared/i18n";
import { currentPage, withNext } from "../shared/return-to";
import { canOpenOpsConsole } from "../shared/roles";
import { ConsoleLayout } from "./components/ConsoleLayout";
import { LoadError } from "./components/primitives";
import { StaffMfa } from "./StaffMfa";
import { courierNav } from "../shared/page-transition";
import { VignetteView } from "@workspace/ui/iso/react";

/** Every page change: the courier rides across and the new page is uncovered behind it (#652). */
const PAGE_TRANSITION = courierNav("/ops", 420);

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
const CourierApplicationsPage = lazy(() => import("./pages/CourierApplications"));
const AnomaliesPage = lazy(() => import("./pages/Anomalies"));
const ActiveCouriersPage = lazy(() => import("./pages/ActiveCouriers"));
const ShopsPage = lazy(() => import("./pages/Shops"));
const ShopPage = lazy(() => import("./pages/Shop"));
const CourierApplicationPage = lazy(() => import("./pages/CourierApplication"));
const TodayPage = lazy(() => import("./pages/Today"));

export function OpsApp() {
  const [queryClient] = useState(createQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <LangProvider>
        <AuthProvider>
          <Router base="/ops" aroundNav={PAGE_TRANSITION}>
            <Shell>
              <StaffOnly>
                <Suspense fallback={<OpsLoading />}>
                  <Switch>
                    <Route path="/" component={TodayPage} />
                    <Route path="/orders" component={OrdersPage} />
                    <Route path="/price-tables" component={PriceTablesPage} />
                    <Route path="/price-tables/:id" component={PriceTableEditorPage} />
                    <Route path="/support" component={SupportPage} />
                    <Route path="/cash" component={CashPage} />
                    <Route path="/slots" component={SlotsPage} />
                    <Route path="/shops" component={ShopsPage} />
                    <Route path="/shops/:id" component={ShopPage} />
                    <Route path="/couriers" component={CourierApplicationsPage} />
                    {/* Before /couriers/:id, or "active" would be read as an application id (#601). */}
                    <Route path="/couriers/active" component={ActiveCouriersPage} />
                    <Route path="/couriers/:id" component={CourierApplicationPage} />
                    <Route path="/anomalies" component={AnomaliesPage} />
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

/** The layout, with the staff member's navigation once GET /v1/me allows it. */
function Shell({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const me = useGetMe({ query: { queryKey: getGetMeQueryKey(), enabled: Boolean(user) } });
  const staff = user && me.data && canOpenOpsConsole(me.data) && me.data.staffMfa !== "required" ? me.data : null;
  return <ConsoleLayout me={staff}>{children}</ConsoleLayout>;
}

/** Renders the console only for a signed-in, provisioned user with an ops role. */
function StaffOnly({ children }: { children: ReactNode }) {
  const t = useOpsT();
  const { user, error } = useAuth();
  const me = useGetMe({ query: { queryKey: getGetMeQueryKey(), enabled: Boolean(user) } });

  if (error) return <Alert>{t("configError")}</Alert>;
  if (user === undefined) return <OpsLoading />;
  if (!user) return <SignedOut signInHref={withNext("/app/sign-in", currentPage())} />;
  // Signed in but no Dropi account yet: the customer app's home creates it, so no way straight back.
  if (apiReason(me.error) === "not_provisioned") return <SignedOut signInHref="/app/sign-in" />;
  if (me.isError) return <LoadError query={me} message={t("errorGeneric")} />;
  if (!me.data) return <OpsLoading />;
  if (!canOpenOpsConsole(me.data)) return <NotStaff />;
  // Staff MFA (#104): the API refuses ops routes until this session has a second factor.
  if (me.data.staffMfa === "required") return <StaffMfa onDone={() => me.refetch()} />;
  return <>{children}</>;
}

function SignedOut({ signInHref }: { signInHref: string }) {
  const t = useOpsT();
  return (
    <section className="max-w-md space-y-6">
      <PageTitle scene={<VignetteView name="depot" />}>{t("signedOutTitle")}</PageTitle>
      <p className="text-muted">{t("signedOutText")}</p>
      <a href={signInHref} className={buttonClass("primary", "no-underline")}>
        {t("signedOutCta")}
      </a>
    </section>
  );
}

function NotStaff() {
  const t = useOpsT();
  return (
    <section className="max-w-md space-y-6">
      <PageTitle scene={<VignetteView name="depot" />}>{t("notStaffTitle")}</PageTitle>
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

/** An unknown console address: back to Today. */
function NotFound() {
  return <Redirect to="/" replace />;
}
