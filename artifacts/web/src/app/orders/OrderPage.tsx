import {
  getGetOrderQueryKey,
  getListOrderEventsQueryKey,
  useGetOrder,
  useListOrderEvents,
  type AddressSnapshot,
  type Order,
  type OrderEvent,
} from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, ltr } from "@workspace/i18n";
import { Alert, buttonClass, Loading, PageTitle } from "@workspace/ui";
import { Link, Redirect, useSearch } from "wouter";
import { apiReason } from "../../shared/api";
import { useLang, useT } from "../../shared/i18n";
import { sendHome } from "../addresses/AddressesPage";
import { governorateMessage } from "../addresses/governorates";
import { errorMessageId, WEIGHT_LABEL } from "../messages";
import { formatPhone } from "../phone";
import { OrderActions } from "./OrderActions";
import { ShareWithRecipient } from "./ShareWithRecipient";
import { useRouteLabel, useSlotRange } from "./OrdersPage";
import { isFinal, POLL_MS, statusMessage } from "./status";
import { StatusChip } from "./StatusChip";

/** One order and its timeline. Refreshes every 30 s while visible, until a final status. */
export function OrderPage({ id }: { id: string }) {
  const t = useT();
  const poll = (status: string | undefined) => (status && isFinal(status as Order["status"]) ? false : POLL_MS);
  const order = useGetOrder(id, {
    query: {
      queryKey: getGetOrderQueryKey(id),
      refetchInterval: (q) => poll(q.state.data?.status),
      refetchIntervalInBackground: false,
    },
  });
  const events = useListOrderEvents(id, {
    query: {
      queryKey: getListOrderEventsQueryKey(id),
      enabled: order.isSuccess,
      refetchInterval: () => poll(order.data?.status),
      refetchIntervalInBackground: false,
    },
  });

  const back = (
    <Link href="/orders" className={buttonClass("link")}>
      {t("ordersBack")}
    </Link>
  );
  if (order.error && sendHome(order.error)) return <Redirect to="/" replace />;
  if (order.isPending) return <Loading>{t("loading")}</Loading>;
  if (order.isError) {
    const missing = apiReason(order.error) === "not_found"; // also another customer's order (ADR 0007)
    return (
      <section className="space-y-4">
        <Alert>{missing ? t("orderNotFound") : t(errorMessageId(apiReason(order.error)))}</Alert>
        {!missing && (
          <button type="button" onClick={() => void order.refetch()} className={buttonClass("link")}>
            {t("retry")}
          </button>
        )}
        {back}
      </section>
    );
  }
  return <OrderDetail order={order.data} events={events.data?.items} eventsFailed={events.isError} back={back} />;
}

/** Shown once, right after booking (#151): the code and what happens next. */
function BookedNotice() {
  const t = useT();
  const booked = new URLSearchParams(useSearch()).get("booked") === "1";
  if (!booked) return null;
  return (
    <Alert tone="status">
      <span className="block font-bold">{t("book.done.title")}</span>
      <span className="block">{t("book.done.next")}</span>
    </Alert>
  );
}

function OrderDetail({
  order,
  events,
  eventsFailed,
  back,
}: {
  order: Order;
  events: OrderEvent[] | undefined;
  eventsFailed: boolean;
  back: React.ReactNode;
}) {
  const t = useT();
  const { lang } = useLang();
  const when = (iso: string) => ltr(formatDateTime(new Date(iso), lang));
  const slotRange = useSlotRange();
  return (
    <section className="space-y-6">
      {order.status !== "cancelled" && <BookedNotice />}
      {back}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageTitle>
          <span dir="ltr" className="font-mono">
            {order.publicCode}
          </span>
        </PageTitle>
        <StatusChip status={order.status} />
      </div>
      <p className="font-bold">{useRouteLabel(order)}</p>
      {!isFinal(order.status) && <p className="text-sm text-muted">{t("ordersRefreshing")}</p>}

      <dl className="space-y-3 rounded-xl border border-line bg-white p-4">
        {order.slot && <Row label={t("orderSlot")}>{slotRange(order.slot)}</Row>}
        <Row label={t("orderSize")}>
          {t(order.size === "small" ? "orderSizeSmall" : order.size === "medium" ? "orderSizeMedium" : "orderSizeLarge")}
        </Row>
        <Row label={t("orderWeight")}>{t(WEIGHT_LABEL[order.weightBracket])}</Row>
        <Row label={t("orderPrice")}>{ltr(formatMillimes(order.priceMillimes, lang))}</Row>
        {order.deliveryAttempts > 0 && (
          <Row label={t("orderAttempts")}>
            {t("orderAttemptsValue", { n: order.deliveryAttempts, max: order.maxDeliveryAttempts })}
          </Row>
        )}
        {order.returnFeeMillimes !== null && (
          <Row label={t("orderReturnFee")}>{ltr(formatMillimes(order.returnFeeMillimes, lang))}</Row>
        )}
        {/* One amount per person (ADR 0025): never "delivery" and "goods" apart. */}
        {order.pickupFeeMillimes > 0 && (
          <Row label={t("book.pay.sender")}>{ltr(formatMillimes(order.pickupFeeMillimes, lang))}</Row>
        )}
        <Row label={t("book.pay.recipient")}>
          {order.amountDueMillimes > 0 ? ltr(formatMillimes(order.amountDueMillimes, lang)) : t("book.pay.nothing")}
        </Row>
        <Row label={t("orderPickup")}>
          <Place address={order.pickup} />
        </Row>
        <Row label={t("orderDelivery")}>
          <Place address={order.delivery} />
        </Row>
      </dl>

      <ShareWithRecipient order={order} />

      <OrderActions order={order} />

      <section aria-labelledby="timeline" className="space-y-3">
        <h2 id="timeline" className="text-lg font-bold">
          {t("orderTimeline")}
        </h2>
        {eventsFailed ? (
          <Alert>{t("genericError")}</Alert>
        ) : events === undefined ? (
          <Loading>{t("loading")}</Loading>
        ) : (
          <ol className="space-y-3 border-s-2 border-line ps-4">
            {[...events].reverse().map((e, i) => (
              <li key={e.seq} className="relative" aria-current={i === 0 ? "step" : undefined}>
                <span
                  aria-hidden="true"
                  className={`absolute -start-[1.4rem] top-1.5 size-3 rounded-full ${i === 0 ? "bg-green" : "bg-line"}`}
                />
                <p className={i === 0 ? "font-bold" : undefined}>{t(statusMessage(e.toStatus))}</p>
                <p className="text-sm text-muted">{when(e.at)}</p>
              </li>
            ))}
          </ol>
        )}
      </section>
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
      <dt className="text-muted">{label}</dt>
      <dd className="ms-auto text-end">{children}</dd>
    </div>
  );
}

function Place({ address: a }: { address: AddressSnapshot }) {
  const t = useT();
  const gov = governorateMessage(a.governorate);
  return (
    <>
      <span className="block">{[a.area, a.delegation, gov ? t(gov) : a.governorate].filter(Boolean).join(", ")}</span>
      <span className="block text-sm text-muted">
        {a.recipientName} · {ltr(formatPhone(a.recipientPhoneE164.replace(/^\+216/, "")))}
      </span>
    </>
  );
}
