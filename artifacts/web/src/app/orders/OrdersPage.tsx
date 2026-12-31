import { useInfiniteQuery } from "@tanstack/react-query";
import { Alert, buttonClass, EmptyState, Loading, PageTitle } from "@workspace/ui";
import { Link, Redirect } from "wouter";
import { apiReason } from "../../shared/api";
import { useT } from "../../shared/i18n";
import { sendHome } from "../addresses/AddressesPage";
import { errorMessageId } from "../messages";
import { ordersListQuery } from "./list";
import { OrderCard } from "./OrderCard";
import { VignetteView } from "@workspace/ui/iso/react";

/** The customer's orders, newest first, refreshed every 30 s while the tab is visible. */
export function OrdersPage() {
  const t = useT();
  const list = useInfiniteQuery(ordersListQuery());

  if (list.error && sendHome(list.error)) return <Redirect to="/" replace />;
  const orders = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section className="space-y-6">
      <PageTitle scene={<VignetteView name="parcels" />}>{t("orders")}</PageTitle>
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
        <EmptyState scene={<VignetteView name="emptyPallet" />} title={t("ordersEmpty")}>
          <Link href="/book/addresses" className={buttonClass("link")}>
            {t("dashboard.firstOrderCta")}
          </Link>
        </EmptyState>
      ) : (
        <>
          <p className="text-sm text-muted">{t("ordersRefreshing")}</p>
          <ul className="space-y-3" aria-label={t("orders")}>
            {orders.map((o) => (
              <OrderCard key={o.id} order={o} />
            ))}
          </ul>
          {/* The next page failed: say so, keep the list and the button (#673). */}
          {list.isFetchNextPageError && <Alert>{t(errorMessageId(apiReason(list.error)))}</Alert>}
          {list.hasNextPage && (
            <button
              type="button"
              disabled={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
              className={buttonClass("secondary")}
            >
              {t("loadMore")}
            </button>
          )}
        </>
      )}
    </section>
  );
}
