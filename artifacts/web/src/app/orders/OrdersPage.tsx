import { useInfiniteQuery } from "@tanstack/react-query";
import { Alert, buttonClass, EmptyState, Loading, PageTitle, SegmentedTabs } from "@workspace/ui";
import { useState } from "react";
import { Link, Redirect, useLocation, useSearch } from "wouter";
import { apiReason } from "../../shared/api";
import { useT } from "../../shared/i18n";
import { sendHome } from "../addresses/AddressesPage";
import { errorMessageId, type MessageId } from "../messages";
import { ordersListQuery } from "./list";
import { OrderCard } from "./OrderCard";
import { VignetteView } from "@workspace/ui/iso/react";

// The tabs (#684), kept in the address (`?view=`) so a link opens the right one. Unknown: all.
const VIEWS = ["all", "active", "attention"] as const;
type View = (typeof VIEWS)[number];
const LABEL: Record<View, MessageId> = { all: "ordersView.all", active: "ordersView.active", attention: "ordersView.attention" };
const EMPTY: Record<View, MessageId> = {
  all: "ordersEmpty",
  active: "ordersView.activeEmpty",
  attention: "ordersView.attentionEmpty",
};

// Roughly a screenful: rows below the fold are already in place when scrolled to.
const ARRIVING_ROWS = 8;

/** The customer's orders, newest first, refreshed every 30 s while the tab is visible. */
export function OrdersPage() {
  const t = useT();
  const [, navigate] = useLocation();
  const asked = new URLSearchParams(useSearch()).get("view");
  const view = VIEWS.find((v) => v === asked) ?? "all";
  const list = useInfiniteQuery(ordersListQuery(view === "all" ? undefined : view));

  // The first page's rows arrive one by one, once: the page opened without a cached list, and the
  // person has not changed tab since (#695). Later rows (refresh, "load more") just appear.
  const [arriving, setArriving] = useState(list.isPending);

  if (list.error && sendHome(list.error)) return <Redirect to="/" replace />;
  const orders = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section className="space-y-6">
      <PageTitle scene={<VignetteView name="parcels" />}>{t("orders")}</PageTitle>
      <SegmentedTabs
        label={t("ordersView.label")}
        value={view}
        // Replaced, not pushed: Back leaves the page rather than walk back through the tabs.
        onChange={(v) => {
          setArriving(false);
          navigate(v === "all" ? "/orders" : `/orders?view=${v}`, { replace: true });
        }}
        options={VIEWS.map((v) => ({ value: v, label: t(LABEL[v]) }))}
      />
      <div role="tabpanel" id={`panel-${view}`} aria-labelledby={`tab-${view}`} className="space-y-6">
        {list.isPending ? (
          <Loading>{t("loading")}</Loading>
        ) : list.isError && orders.length === 0 ? (
          <div className="space-y-2">
            <Alert>{t(errorMessageId(apiReason(list.error)))}</Alert>
            <button type="button" onClick={() => void list.refetch()} className={buttonClass("link")}>
              {t("retry")}
            </button>
          </div>
        ) : orders.length === 0 ? (
          <EmptyState scene={<VignetteView name="emptyPallet" />} title={t(EMPTY[view])}>
            {view === "all" && (
              <Link href="/book/addresses" className={buttonClass("link")}>
                {t("dashboard.firstOrderCta")}
              </Link>
            )}
          </EmptyState>
        ) : (
          <>
            <p className="text-sm text-muted">{t("ordersRefreshing")}</p>
            <ul className="space-y-3" aria-label={t("orders")}>
              {orders.map((o, i) => (
                <OrderCard key={o.id} order={o} arrival={arriving && i < ARRIVING_ROWS ? i : undefined} />
              ))}
            </ul>
            {/* The next page failed: say so, keep the list and the button (#673). */}
            {list.isFetchNextPageError && <Alert>{t(errorMessageId(apiReason(list.error)))}</Alert>}
            {list.hasNextPage && (
              <button
                type="button"
                disabled={list.isFetchingNextPage}
                aria-busy={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
                className={buttonClass("secondary")}
              >
                {t("loadMore")}
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
