import { useInfiniteQuery } from "@tanstack/react-query";
import { listOrders, type Order } from "@workspace/api-client-react";
import { formatDateTime, ltr } from "@workspace/i18n";
import { Alert, buttonClass, Loading, Notice, PageTitle } from "@workspace/ui";
import { Link, Redirect } from "wouter";
import { apiReason } from "../../shared/api";
import { useLang, useT } from "../../shared/i18n";
import { sendHome } from "../addresses/AddressesPage";
import { governorateMessage } from "../addresses/governorates";
import { errorMessageId } from "../messages";
import { POLL_MS } from "./status";
import { StatusChip } from "./StatusChip";

const PAGE_SIZE = 20;
export const ORDERS_QUERY_KEY = ["orders", "list", PAGE_SIZE] as const;

/** The customer's orders, newest first, refreshed every 30 s while the tab is visible. */
export function OrdersPage() {
  const t = useT();
  const list = useInfiniteQuery({
    queryKey: ORDERS_QUERY_KEY,
    queryFn: ({ pageParam }) => listOrders({ limit: PAGE_SIZE, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
  });

  if (list.error && sendHome(list.error)) return <Redirect to="/" replace />;
  const orders = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section className="space-y-6">
      <PageTitle>{t("orders")}</PageTitle>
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
        <Notice>{t("ordersEmpty")}</Notice>
      ) : (
        <>
          <p className="text-sm text-muted">{t("ordersRefreshing")}</p>
          <ul className="space-y-3" aria-label={t("orders")}>
            {orders.map((o) => (
              <OrderItem key={o.id} order={o} />
            ))}
          </ul>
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

/** "Tunis → Sousse", with the governorates in the user's language. */
export function useRouteLabel(order: Order): string {
  const t = useT();
  const { lang } = useLang();
  const name = (g: string) => {
    const id = governorateMessage(g);
    return id ? t(id) : g;
  };
  return t("orderRoute", {
    from: name(order.pickup.governorate),
    to: name(order.delivery.governorate),
    arrow: lang === "ar" ? "←" : "→",
  });
}

/** "Monday 14 December 2026, 10:00 – 12:00", in Tunis time and the user's language. */
export function useSlotRange() {
  const t = useT();
  const { lang } = useLang();
  const when = (iso: string, options: Intl.DateTimeFormatOptions) => ltr(formatDateTime(new Date(iso), lang, options));
  return (slot: { startsAt: string; endsAt: string }) =>
    t("orderSlotRange", {
      date: when(slot.startsAt, { dateStyle: "full" }),
      start: when(slot.startsAt, { timeStyle: "short" }),
      end: when(slot.endsAt, { timeStyle: "short" }),
    });
}

function OrderItem({ order }: { order: Order }) {
  const t = useT();
  const { lang } = useLang();
  const headingId = `order-${order.id}`;
  return (
    <li aria-labelledby={headingId} className="rounded-xl border border-line bg-white">
      <Link href={`/orders/${order.id}`} className="block space-y-2 p-4 no-underline">
        <div className="flex items-center justify-between gap-3">
          <h2 id={headingId} className="font-mono font-bold" dir="ltr">
            {order.publicCode}
          </h2>
          <StatusChip status={order.status} />
        </div>
        <p>{useRouteLabel(order)}</p>
        <p className="text-sm text-muted">
          {order.slot
            ? t("orderSlotShort", {
                date: ltr(formatDateTime(new Date(order.slot.startsAt), lang, { dateStyle: "medium", timeStyle: "short" })),
              })
            : t("orderBookedOn", { date: ltr(formatDateTime(new Date(order.createdAt), lang, { dateStyle: "medium" })) })}
        </p>
      </Link>
    </li>
  );
}
