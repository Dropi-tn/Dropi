import "../../shared/zod-csp";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  getOrdersSummary,
  getGetOrdersSummaryQueryKey,
  listOrders,
  type ListOrdersView,
  type Order,
} from "@workspace/api-client-react";
import { GetOrdersSummaryResponse } from "@workspace/api-zod";
import { formatDateTime, ltr } from "@workspace/i18n";
import { useLang, useT } from "../../shared/i18n";
import { governorateMessage } from "../addresses/governorates";
import { POLL_MS } from "./status";

// The customer's order list (#152), shared by My orders and the home dashboard: one
// query key, so both read the same cache and a booking refreshes both. Kept out of
// OrdersPage.tsx so the home screen does not pull the orders chunk into the main bundle.

const PAGE_SIZE = 20;
/** The key every order list starts with: invalidating it refreshes all the views. */
export const ORDERS_QUERY_KEY = ["orders", "list", PAGE_SIZE] as const;

/** Newest first, 20 a page, refreshed every 30 s while the tab is visible. `view`: only part of them (#684). */
export const ordersListQuery = (view?: ListOrdersView) =>
  infiniteQueryOptions({
    queryKey: [...ORDERS_QUERY_KEY, view ?? "all"] as const,
    queryFn: ({ pageParam }) =>
      listOrders({ limit: PAGE_SIZE, ...(view ? { view } : {}), ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
  });

/**
 * The home dashboard's figures (#645), on the same 30 s rhythm as the list; a booking or a change refreshes both.
 * Parsed with the generated schema: a malformed answer is the strip's error with Retry, not a crash of the whole home.
 */
export const ordersSummaryQuery = () =>
  queryOptions({
    queryKey: getGetOrdersSummaryQueryKey(),
    queryFn: async () => GetOrdersSummaryResponse.parse(await getOrdersSummary()),
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
  });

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
