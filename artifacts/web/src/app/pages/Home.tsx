import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  getGetMeQueryKey,
  getListAddressesQueryKey,
  useGetMe,
  useListAddresses,
  useProvisionMe,
} from "@workspace/api-client-react";
import { lazy, Suspense, useEffect } from "react";
import { Link, Redirect, useLocation } from "wouter";
import { apiReason } from "../../shared/api";
import { useAuth } from "../../shared/auth";
import { useClientConfigQuery } from "../../shared/config";
import { canOpenOpsConsole } from "../../shared/roles";
import { useLang, useT } from "../../shared/i18n";
import { errorMessageId } from "../messages";
import { END_SESSION } from "../finish-sign-in";
import { formatPhone, ltr } from "../phone";
import {
  Alert,
  ArrowIcon,
  buttonClass,
  cardClass,
  CheckIcon,
  ChevronIcon,
  cx,
  EmptyState,
  ListIcon,
  Loading,
  MapPinIcon,
  Notice,
  PageTitle,
  ParcelIcon,
  PlusIcon,
  ShieldIcon,
  Skeleton,
  UserIcon,
} from "@workspace/ui";
import { firstName } from "../account/name";
import { LIST_PARAMS } from "../addresses/list";
import { ordersListQuery } from "../orders/list";
import { OrderCard } from "../orders/OrderCard";
import { activeOrders } from "../orders/status";
import { ActiveOrdersTable, Figures } from "./HomeDashboard";
import { VignetteView } from "@workspace/ui/iso/react";

// Shown once, to a new account; loaded only then (it brings the address form).
const ProfileSetup = lazy(() => import("./ProfileSetup").then((m) => ({ default: m.ProfileSetup })));

export function HomePage() {
  const t = useT();
  const { user, error } = useAuth();
  if (error) return <p role="alert">{t("configError")}</p>;
  if (user === undefined) return <Loading>{t("loading")}</Loading>;
  if (!user) return <SignedOut />;
  // Google/email accounts verify a phone number once before anything else (ADR 0016).
  if (!user.phoneNumber) return <Redirect to="/verify-phone" replace />;
  return <SignedIn />;
}

function SignedOut() {
  const t = useT();
  return (
    <section className="space-y-6">
      <PageTitle>{t("welcomeTitle")}</PageTitle>
      <p className="text-muted">{t("welcomeText")}</p>
      <Link href="/sign-in" className={buttonClass("primary", "no-underline")}>
        {t("signInCta")}
      </Link>
    </section>
  );
}

function SignedIn() {
  const t = useT();
  const { lang } = useLang();
  const { signOut } = useAuth();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const configQuery = useClientConfigQuery();
  const config = configQuery.data; // the address book is behind `booking` (#138)
  const me = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const provision = useProvisionMe({
    mutation: { onSuccess: (data) => queryClient.setQueryData(getGetMeQueryKey(), data) },
  });
  const reason = apiReason(me.error) ?? apiReason(provision.error);
  // The profile setup (#562) needs to know whether the sender has an address yet. The address
  // book exists only while booking is open; same query as the booking, so it is shared.
  const addresses = useListAddresses(LIST_PARAMS, {
    query: { queryKey: getListAddressesQueryKey(LIST_PARAMS), enabled: config?.booking === true && Boolean(me.data) },
  });

  useEffect(() => {
    // Signed in with Firebase but no Dropi account yet (e.g. provisioning was interrupted).
    if (apiReason(me.error) === "not_provisioned" && provision.isIdle) provision.mutate({ data: { lang } });
  }, [me.error, provision, lang]);

  useEffect(() => {
    if (reason && END_SESSION.has(reason)) {
      void signOut().then(() => navigate(`/sign-in?reason=${encodeURIComponent(reason)}`, { replace: true }));
    }
  }, [reason, signOut, navigate]);

  // Wait for the config too: until it is known, the setup can't be told from the home, and the
  // home would show for a moment before the setup replaced it (#646, seen once sign-in reveals).
  if (me.data && configQuery.isPending) return <Loading>{t("loading")}</Loading>;
  if (me.data) {
    const phone = me.data.phoneE164;
    const name = firstName(me.data.name);
    const booking = config?.booking === true;
    if (booking) {
      // Wait for the list rather than show the home and then swap it for the setup.
      if (addresses.isPending) return <Loading>{t("loading")}</Loading>;
      const needsName = !me.data.name;
      // An error leaves the home: the booking still asks for what is missing.
      const needsAddress = addresses.isSuccess && addresses.data.items.length === 0;
      if (needsName || needsAddress) {
        return (
          <Suspense fallback={<Loading>{t("loading")}</Loading>}>
            <ProfileSetup needsName={needsName} needsAddress={needsAddress} phone={phone} />
          </Suspense>
        );
      }
    }
    return (
      <div className="space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0 space-y-1">
            <PageTitle tab={t("nav.home")}>{name ? t("dashboard.greetingName", { name }) : t("dashboard.greeting")}</PageTitle>
            {phone && <p className="text-muted">{t("signedInAs", { phone: ltr(formatPhone(phone.replace(/^\+216/, ""))) })}</p>}
          </div>
          {booking && <SendButton />}
        </header>
        {booking ? (
          <>
            <SendHero />
            <Figures />
          </>
        ) : (
          <Notice>{t("comingSoon")}</Notice>
        )}
        <div className="grid gap-6 lg:grid-cols-3 lg:items-start">
          {booking && <ActiveOrders />}
          <aside className={cx("space-y-3", booking ? "lg:col-span-1" : "lg:col-span-3")}>
            <Shortcuts booking={booking} />
            {canOpenOpsConsole(me.data) && <OpsConsoleCard />}
          </aside>
        </div>
      </div>
    );
  }

  const failed = (me.isError && apiReason(me.error) !== "not_provisioned") || provision.isError;
  if (failed && !(reason && END_SESSION.has(reason))) {
    return (
      <section className="space-y-4">
        <p role="alert">{t(errorMessageId(reason))}</p>
        <button
          type="button"
          onClick={() => {
            provision.reset();
            void me.refetch();
          }}
          className={buttonClass("link")}
        >
          {t("retry")}
        </button>
      </section>
    );
  }
  return <Loading>{t("loading")}</Loading>;
}

/** True once the list is loaded and the sender has no order at all: the big banner shows then. */
function useFirstOrder() {
  const list = useInfiniteQuery(ordersListQuery());
  return list.isSuccess && list.data.pages[0]?.items.length === 0;
}

/** The main action in the header, once the sender has orders (the banner takes over before). */
function SendButton() {
  const t = useT();
  if (useFirstOrder()) return null;
  return (
    <Link href="/book/addresses" className={buttonClass("primary", "inline-flex items-center gap-2 no-underline")}>
      <PlusIcon className="size-5" />
      {t("book.cta")}
    </Link>
  );
}

/** The main action for a new sender: send a parcel (the booking flow's first step). */
function SendHero() {
  const t = useT();
  if (!useFirstOrder()) return null;
  return (
    <Link
      href="/book/addresses"
      className="group flex items-center gap-4 rounded-3xl bg-green p-5 text-paper no-underline shadow-sm transition hover:bg-green-dark sm:p-6"
    >
      <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-lime text-green-dark">
        <ParcelIcon className="size-8" />
      </span>
      <span className="min-w-0 flex-1 space-y-1">
        <span className="block text-xl font-bold sm:text-2xl">{t("book.cta")}</span>
        <span className="block text-sm text-paper/85">{t("dashboard.sendHint")}</span>
      </span>
      <ArrowIcon className="size-6 transition group-hover:translate-x-1 rtl:group-hover:-translate-x-1" />
    </Link>
  );
}

/** The orders still moving, the "in progress" tab of My orders (same cache): three cards on phones, a table from `md`. */
function ActiveOrders() {
  const t = useT();
  const all = useInfiniteQuery(ordersListQuery());
  const firstOrder = all.isSuccess && all.data.pages[0]?.items.length === 0;
  // Asked from the server (#684): among the newest orders alone, an older one still moving would be missed.
  const list = useInfiniteQuery(ordersListQuery("active"));
  const orders = list.data?.pages.flatMap((p) => p.items) ?? [];
  const active = activeOrders(orders, TABLE_ROWS);
  return (
    <section aria-labelledby="home-active" className="min-w-0 space-y-3 lg:col-span-2">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="home-active" className="text-lg font-bold">
          {t("dashboard.activeTitle")}
        </h2>
        {!firstOrder && (
          <Link href="/orders" className={buttonClass("link", "inline-flex min-h-11 items-center text-sm")}>
            {t("dashboard.seeAll")}
          </Link>
        )}
      </div>
      {list.isPending || all.isPending ? (
        <div aria-busy="true" className="space-y-3">
          <span className="sr-only">{t("loading")}</span>
          {[0, 1].map((i) => (
            <div key={i} className={cardClass(false, "space-y-3 p-4")}>
              <div className="flex justify-between gap-3">
                <Skeleton className="h-5 w-28" />
                <Skeleton className="h-6 w-20 rounded-full" />
              </div>
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-4 w-32" />
            </div>
          ))}
        </div>
      ) : list.isError && orders.length === 0 ? (
        <div className="space-y-2">
          <Alert>{t(errorMessageId(apiReason(list.error)))}</Alert>
          <button type="button" onClick={() => void list.refetch()} className={buttonClass("link")}>
            {t("retry")}
          </button>
        </div>
      ) : firstOrder ? (
        <EmptyState scene={<VignetteView name="emptyPallet" />} title={t("dashboard.noOrdersTitle")}>
          <p className="text-sm text-muted">{t("dashboard.noOrdersText")}</p>
          <Link href="/book/addresses" className={buttonClass("link", "inline-flex min-h-11 items-center")}>
            {t("dashboard.firstOrderCta")}
          </Link>
        </EmptyState>
      ) : active.length === 0 ? (
        <EmptyState icon={<CheckIcon />} title={t("dashboard.nothingActive")} />
      ) : (
        <>
          <ul className="space-y-3 md:hidden" aria-labelledby="home-active">
            {active.slice(0, 3).map((o) => (
              <OrderCard key={o.id} order={o} headingLevel={3} />
            ))}
          </ul>
          <ActiveOrdersTable orders={active} labelledBy="home-active" className="hidden md:block" />
        </>
      )}
    </section>
  );
}

/** Rows of the wide-screen table; phones keep three cards. */
const TABLE_ROWS = 8;

const shortcut = cardClass(
  true,
  // min-w-0 + hyphens + overflow-wrap: a long word ("commandes") stays inside a ~90 px card on a 320 px phone (#610).
  "flex min-h-24 min-w-0 flex-col items-start justify-between gap-3 p-2.5 text-sm font-bold hyphens-auto [overflow-wrap:anywhere] sm:p-4 sm:text-base lg:min-h-0 lg:flex-row lg:items-center lg:justify-start lg:p-3",
);
const shortcutIcon = "grid size-10 place-items-center rounded-xl bg-paper-deep text-green";

/** The other destinations, as compact cards; orders and addresses exist only once booking is open. */
function Shortcuts({ booking }: { booking: boolean }) {
  const t = useT();
  return (
    <nav aria-label={t("dashboard.shortcuts")} className="grid grid-cols-3 gap-2 sm:gap-3 lg:grid-cols-1 lg:gap-2">
      {booking && (
        <>
          <Link href="/orders" className={shortcut}>
            <span className={shortcutIcon}>
              <ListIcon />
            </span>
            {t("orders")}
          </Link>
          <Link href="/addresses" className={shortcut}>
            <span className={shortcutIcon}>
              <MapPinIcon />
            </span>
            {t("addresses")}
          </Link>
        </>
      )}
      <Link href="/account" className={shortcut}>
        <span className={shortcutIcon}>
          <UserIcon />
        </span>
        {t("account.title")}
      </Link>
    </nav>
  );
}

/** Staff only: another entry (ADR 0013), so a full page load, not a client-side route. */
function OpsConsoleCard() {
  const t = useT();
  return (
    <a
      href="/ops/"
      className="flex min-h-11 items-center gap-3 rounded-2xl border border-dashed border-line px-4 py-3 text-ink no-underline transition hover:border-green"
    >
      <ShieldIcon className="text-green" />
      <span className="min-w-0 flex-1">
        <span className="block font-bold">{t("opsConsole")}</span>
        <span className="block text-sm text-muted">{t("dashboard.opsHint")}</span>
      </span>
      <ChevronIcon className="size-5 text-muted" />
    </a>
  );
}
