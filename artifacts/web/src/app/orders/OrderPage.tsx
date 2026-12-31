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
import { Alert, buttonClass, cardClass, Loading, PageTitle } from "@workspace/ui";
import { Link, Redirect, useSearch } from "wouter";
import { apiReason } from "../../shared/api";
import { useLang, useT } from "../../shared/i18n";
import { sendHome } from "../addresses/AddressesPage";
import { againState } from "../book/again";
import { governorateMessage } from "../addresses/governorates";
import { errorMessageId, WEIGHT_LABEL } from "../messages";
import { formatPhone } from "../phone";
import { OrderActions } from "./OrderActions";
import { ShareWithRecipient } from "./ShareWithRecipient";
import { useRouteLabel, useSlotRange } from "./list";
import { isFinal, nextStep, POLL_MS, statusMessage } from "./status";
import { StatusChip } from "./StatusChip";
import { BackLink } from "../components/BackLink";
import { LoadError } from "../components/LoadError";
import { journeyShape } from "@workspace/ui/iso";
import { ShapeView, useDaypart } from "@workspace/ui/iso/react";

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

  const back = <BackLink href="/orders">{t("ordersBack")}</BackLink>;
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
  return (
    <OrderDetail
      order={order.data}
      events={events.data?.items}
      eventsError={events.isError ? { error: events.error, retry: events.refetch } : null}
      back={back}
    />
  );
}

/**
 * What happens next and what the sender has to do (#544), at every status. Right after
 * booking (#151, `?booked=1`) its title says the booking went through.
 */
function NextStepCard({ order }: { order: Order }) {
  const t = useT();
  const { lang } = useLang();
  const slotRange = useSlotRange();
  const justBooked = new URLSearchParams(useSearch()).get("booked") === "1" && order.status === "booked";
  const step = nextStep(order);
  return (
    <section aria-labelledby="next-step" className={cardClass(false, "space-y-2 border-s-4 border-s-green p-4")}>
      <h2 id="next-step" className="text-lg font-bold">
        {justBooked ? t("book.done.title") : t(step.title, step.titleValues)}
      </h2>
      {justBooked && <p className="font-bold">{t(step.title)}</p>}
      {step.lines.map((line) => (
        <p key={line.id}>
          {t(line.id, {
            ...(line.amountMillimes !== undefined && { amount: ltr(formatMillimes(line.amountMillimes, lang)) }),
            ...(line.withSlot && order.slot && { slot: slotRange(order.slot) }),
          })}
        </p>
      ))}
    </section>
  );
}

function OrderDetail({
  order,
  events,
  eventsError,
  back,
}: {
  order: Order;
  events: OrderEvent[] | undefined;
  eventsError: { error: unknown; retry: () => unknown } | null;
  back: React.ReactNode;
}) {
  const t = useT();
  const daypartNow = useDaypart(); // the journey's street follows the hour in Tunis (#679)
  const { lang } = useLang();
  const when = (iso: string) => ltr(formatDateTime(new Date(iso), lang));
  const slotRange = useSlotRange();
  return (
    <section className="space-y-6">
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

      {/* The parcel's journey (#662): the tracking page's street, the courier placed by status. Decorative. */}
      <div
        data-journey={order.status}
        data-daypart={daypartNow}
        className="h-40 overflow-hidden rounded-2xl bg-paper-deep sm:h-52 lg:h-60"
      >
        <ShapeView shape={journeyShape(order.status)} />
      </div>

      <NextStepCard order={order} />
      {/* A finished order leads to the next one: same recipient, checked again in the booking (#622). */}
      {isFinal(order.status) && (
        <Link href="/book/addresses" state={againState(order.id)} className={buttonClass("primary", "text-center no-underline")}>
          {t("orderSendAgain")}
        </Link>
      )}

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
        {/* A failed refresh keeps the timeline on screen; it polls again by itself. */}
        {events === undefined && eventsError ? (
          <LoadError error={eventsError.error} onRetry={eventsError.retry} />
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
