import { useQueryClient } from "@tanstack/react-query";
import {
  getGetCashReportQueryKey,
  getListCashClosesQueryKey,
  getListCashOrdersQueryKey,
  useGetCashReport,
  useListCashOrders,
  type CashOrderDayItemsItem,
  type OrderCash,
} from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, isolate, ltr } from "@workspace/i18n";
import { VignetteView } from "@workspace/ui/iso/react";
import { Alert, buttonClass, cx, Label, Loading, PageTitle } from "@workspace/ui";
import { useState } from "react";
import { useLocation, useSearch } from "wouter";
import { apiReason } from "../../shared/api";
import { useLang, useOpsT } from "../../shared/i18n";
import { CashDialog, type CashAction } from "../cash/CashDialog";
import { CloseSection } from "../cash/CloseSection";
import { PickupFeeDialog, type PickupFeeAction } from "../cash/PickupFeeDialog";
import { cashState, pickupFeeState, type CashState } from "../cash/logic";
import { LoadError } from "../components/primitives";
import { tunisToday } from "../orders/logic";

// Cash page (#449): the pilot's cash path in the console (runbook pilot-ops §5–6, API
// #169). The orders with cash on delivery delivered on a Tunis day: record what the
// courier handed over, correct it with a reason, record the payment to the sender. The
// day's report below is compared with the cash counted at the handover.

const STATE_STYLE: Record<CashState, string> = {
  to_record: "bg-coral-tint text-coral",
  recorded: "bg-lime text-ink",
  paid: "bg-paper-deep text-ink",
};

export default function CashPage() {
  const t = useOpsT();
  const { lang } = useLang();
  const search = new URLSearchParams(useSearch());
  const [, navigate] = useLocation();
  const date = search.get("date") ?? tunisToday();
  const queryClient = useQueryClient();
  const orders = useListCashOrders({ date }, { query: { queryKey: getListCashOrdersQueryKey({ date }) } });
  const report = useGetCashReport({ date }, { query: { queryKey: getGetCashReportQueryKey({ date }) } });
  const [open, setOpen] = useState<{ line: CashOrderDayItemsItem; action: CashAction } | null>(null);
  const [fee, setFee] = useState<{ order: OrderCash; action: PickupFeeAction } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const money = (m: number) => ltr(formatMillimes(m, lang));
  const time = (iso: string) => ltr(formatDateTime(new Date(iso), lang, { timeStyle: "short" }));

  if (apiReason(orders.error) === "cash_disabled") {
    return (
      <div className="space-y-4">
        <PageTitle size="compact" scene={<VignetteView name="safe" />}>
          {t("cash.title")}
        </PageTitle>
        <Alert>{t("cash.disabled")}</Alert>
      </div>
    );
  }

  async function done(code: string) {
    setOpen(null);
    setFee(null);
    setSaved(code);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: getListCashOrdersQueryKey({ date }) }),
      queryClient.invalidateQueries({ queryKey: getGetCashReportQueryKey({ date }) }),
      // A recorded collection changes what the courier holds (daily close, #451).
      queryClient.invalidateQueries({ queryKey: getListCashClosesQueryKey({ date }) }),
    ]);
  }

  const items = orders.data?.items ?? [];
  const left = items.filter((i) => cashState(i.order) === "to_record").length;
  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <PageTitle size="compact" scene={<VignetteView name="safe" />}>
          {t("cash.title")}
        </PageTitle>
        <p className="max-w-3xl text-muted">{t("cash.intro")}</p>
      </header>

      <div className="space-y-1">
        <Label htmlFor="cash-date">{t("cash.date")}</Label>
        <input
          id="cash-date"
          type="date"
          value={date}
          max={tunisToday()}
          onChange={(e) => e.target.value && navigate(`/cash?date=${e.target.value}`, { replace: true })}
          className="rounded-lg border border-line bg-white px-3 py-2"
        />
      </div>

      <section aria-labelledby="cash-orders" className="space-y-3">
        <h2 id="cash-orders" className="text-xl font-extrabold">
          {t("cash.ordersTitle")}
        </h2>
        <div role="status" className="text-sm text-muted">
          {saved ? t("cash.saved", { code: saved }) : orders.data ? t("cash.leftCount", { n: left, total: items.length }) : ""}
        </div>
        {orders.isPending ? (
          <Loading>{t("loading")}</Loading>
        ) : orders.isError ? (
          <LoadError query={orders} />
        ) : items.length === 0 ? (
          <p className="text-muted">{t("cash.none")}</p>
        ) : (
          <ul aria-labelledby="cash-orders" className="grid gap-3 md:grid-cols-2">
            {items.map((line) => {
              const o = line.order;
              const state = cashState(o);
              const differs = o.cashCollectedMillimes !== null && o.cashCollectedMillimes !== o.amountDueMillimes;
              return (
                <li key={o.orderId} aria-label={o.publicCode} className="space-y-3 rounded-2xl border border-line bg-white p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="font-mono font-bold" dir="ltr">
                        {o.publicCode}
                      </h3>
                      <p className="text-sm text-muted">
                        {line.courierName ? isolate(line.courierName) : "—"} ·{" "}
                        {t("cash.deliveredAt", { time: time(line.deliveredAt) })}
                      </p>
                    </div>
                    <span className={cx("rounded-full px-2.5 py-0.5 text-xs font-bold whitespace-nowrap", STATE_STYLE[state])}>
                      {t(`cash.state.${state}`)}
                    </span>
                  </div>
                  <dl className="grid grid-cols-3 gap-2 text-sm">
                    <div>
                      <dt className="text-muted">{t("cash.toCollect")}</dt>
                      <dd className="font-bold">{money(o.amountDueMillimes)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted">{t("cash.collected")}</dt>
                      <dd className={cx("font-bold", differs && "text-coral")}>
                        {o.cashCollectedMillimes === null ? "—" : money(o.cashCollectedMillimes)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">{t("cash.dueToSender")}</dt>
                      <dd className="font-bold">{o.dueToSenderMillimes === null ? "—" : money(o.dueToSenderMillimes)}</dd>
                    </div>
                  </dl>
                  {/* The delivery price the sender paid at pickup (ADR 0025, #607). */}
                  {(() => {
                    const feeState = pickupFeeState(o);
                    if (feeState === "none") return null;
                    return (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-paper-deep px-3 py-2 text-sm">
                        <p>
                          {t("cash.fee.label", { amount: money(o.pickupFeeMillimes) })}{" "}
                          {o.pickupFeeCollectedAt ? (
                            <span className="text-muted">{t("cash.fee.recordedAt", { time: time(o.pickupFeeCollectedAt) })}</span>
                          ) : (
                            <strong className="text-coral">{t("cash.fee.missing")}</strong>
                          )}
                        </p>
                        {feeState === "missing" && (
                          <ActionButton
                            label={t("cash.fee.record")}
                            code={o.publicCode}
                            onClick={() => setFee({ order: o, action: "record" })}
                          />
                        )}
                        {feeState === "recorded" && (
                          <ActionButton
                            label={t("cash.fee.reverse")}
                            code={o.publicCode}
                            onClick={() => setFee({ order: o, action: "reverse" })}
                          />
                        )}
                      </div>
                    );
                  })()}
                  {o.remittanceRef && (
                    <p className="text-xs text-muted" dir="ltr">
                      {o.remittanceRef}
                    </p>
                  )}
                  {state !== "paid" && (
                    <div className="flex flex-wrap gap-2">
                      {state === "to_record" && (
                        <ActionButton
                          primary
                          label={t("cash.record")}
                          code={o.publicCode}
                          onClick={() => setOpen({ line, action: "collect" })}
                        />
                      )}
                      {state === "recorded" && (
                        <>
                          <ActionButton
                            primary
                            label={t("cash.remit")}
                            code={o.publicCode}
                            onClick={() => setOpen({ line, action: "remit" })}
                          />
                          <ActionButton
                            label={t("cash.correct")}
                            code={o.publicCode}
                            onClick={() => setOpen({ line, action: "correct" })}
                          />
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <CloseSection date={date} />

      <section aria-labelledby="cash-report" className="space-y-3">
        <h2 id="cash-report" className="text-xl font-extrabold">
          {t("cash.reportTitle")}
        </h2>
        <p className="max-w-3xl text-sm text-muted">{t("cash.reportIntro")}</p>
        {report.isPending ? (
          <Loading>{t("loading")}</Loading>
        ) : report.isError ? (
          <LoadError query={report} />
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {(
                [
                  ["orders", String(report.data.totals.orders)],
                  ["collectedTotal", money(report.data.totals.collectedMillimes)],
                  ["fees", money(report.data.totals.feeMillimes)],
                  ["due", money(report.data.totals.dueMillimes)],
                  ["remitted", money(report.data.totals.remittedMillimes)],
                ] as const
              ).map(([key, value]) => (
                <div key={key} className="rounded-xl border border-line bg-white p-3">
                  <dt className="text-sm text-muted">{t(`cash.totals.${key}`)}</dt>
                  <dd className="text-lg font-extrabold">{value}</dd>
                </div>
              ))}
            </dl>
            {report.data.byCourier.length > 0 && (
              <table className="w-full max-w-xl text-sm">
                <caption className="text-start font-bold">{t("cash.byCourier")}</caption>
                <thead className="text-muted">
                  <tr>
                    <th scope="col" className="py-2 text-start">
                      {t("cash.colCourier")}
                    </th>
                    <th scope="col" className="py-2 text-end">
                      {t("cash.totals.orders")}
                    </th>
                    <th scope="col" className="py-2 text-end">
                      {t("cash.totals.collectedTotal")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {report.data.byCourier.map((c) => (
                    <tr key={c.courierId ?? "none"} className="border-t border-line">
                      <th scope="row" className="py-2 text-start font-normal">
                        {c.courierName ? isolate(c.courierName) : "—"}
                      </th>
                      <td className="py-2 text-end">{c.orders}</td>
                      <td className="py-2 text-end">{money(c.collectedMillimes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </section>

      {open && (
        <CashDialog
          line={open.line}
          action={open.action}
          onDone={() => void done(open.line.order.publicCode)}
          onClose={() => setOpen(null)}
        />
      )}
      {fee && (
        <PickupFeeDialog
          order={fee.order}
          action={fee.action}
          onDone={() => void done(fee.order.publicCode)}
          onClose={() => setFee(null)}
        />
      )}
    </div>
  );
}

function ActionButton({
  label,
  code,
  primary,
  onClick,
}: {
  label: string;
  code: string;
  primary?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${label} ${code}`}
      className={buttonClass(primary ? "primary" : "secondary", "w-auto px-4 py-2 text-sm whitespace-nowrap")}
    >
      {label}
    </button>
  );
}
