import { useQuery } from "@tanstack/react-query";
import type { Order } from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, isolate, ltr } from "@workspace/i18n";
import { buttonClass, cx, Skeleton } from "@workspace/ui";
import type { ReactNode } from "react";
import { Link } from "wouter";
import { apiReason } from "../../shared/api";
import { useLang, useT } from "../../shared/i18n";
import { errorMessageId } from "../messages";
import { ordersSummaryQuery, useRouteLabel } from "../orders/list";
import { StatusChip } from "../orders/StatusChip";

// The home dashboard's dense parts (#645): the sender's figures at a glance, and the orders
// still moving as a table on wide screens (cards stay on phones, in Home.tsx).

/**
 * One figure: label above, value below; `tone="alert"` when it needs the sender. `row`: on phones it
 * takes a full row, label and value side by side, so a large amount is never cut off (#687).
 */
function Figure({
  label,
  value,
  sub,
  tone,
  row,
  pending,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: "alert";
  row?: boolean;
  pending: boolean;
}) {
  return (
    <div
      className={cx(
        "flex min-w-0 flex-col gap-1 p-4",
        row && "max-md:col-span-2 max-md:grid max-md:grid-cols-[1fr_auto] max-md:items-baseline max-md:gap-x-3",
        tone === "alert" ? "bg-coral-tint text-coral" : "bg-white",
      )}
    >
      <dt className={cx("text-sm hyphens-auto [overflow-wrap:anywhere]", tone === "alert" ? "font-bold" : "text-muted")}>
        {label}
      </dt>
      <dd className="text-2xl font-extrabold tabular-nums sm:text-3xl">{pending ? <Skeleton className="h-8 w-16" /> : value}</dd>
      {sub && !pending && <dd className={cx("text-sm", row && "max-md:col-span-2")}>{sub}</dd>}
    </div>
  );
}

/** In progress, missed deliveries, delivered in 30 days and cash on delivery: one strip, hairline dividers. */
export function Figures() {
  const t = useT();
  const { lang } = useLang();
  const summary = useQuery(ordersSummaryQuery());
  const money = (millimes: number) => ltr(formatMillimes(millimes, lang));
  if (summary.isError && !summary.data) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 text-sm">
        <p role="alert" className="text-coral">
          {t("dashboard.figures.error", { reason: t(errorMessageId(apiReason(summary.error))) })}
        </p>
        <button type="button" onClick={() => void summary.refetch()} className={buttonClass("link", "min-h-11")}>
          {t("retry")}
        </button>
      </div>
    );
  }
  const s = summary.data;
  const pending = !s;
  const missed = s?.needsAttention ?? 0;
  return (
    <section aria-labelledby="home-figures">
      <h2 id="home-figures" className="sr-only">
        {t("dashboard.figures.title")}
      </h2>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-line bg-line lg:grid-cols-4">
        <Figure pending={pending} label={t("dashboard.figures.inProgress")} value={s?.inProgress} />
        <Figure
          pending={pending}
          label={t("dashboard.figures.needsAttention")}
          value={missed}
          tone={missed > 0 ? "alert" : undefined}
          sub={
            missed > 0 ? (
              <Link href="/orders?view=attention" className="font-bold text-coral underline">
                {t("dashboard.figures.needsAttentionCta")}
              </Link>
            ) : undefined
          }
        />
        <Figure row pending={pending} label={t("dashboard.figures.delivered30")} value={s?.deliveredLast30Days} />
        <Figure
          row
          pending={pending}
          label={t("dashboard.figures.codOut")}
          value={
            s ? <span className="text-xl whitespace-nowrap sm:text-2xl lg:text-xl">{money(s.codInProgressMillimes)}</span> : null
          }
          sub={
            s && s.codDeliveredLast30DaysMillimes > 0 ? (
              <span className="text-muted">
                {t("dashboard.figures.codDelivered30", { amount: money(s.codDeliveredLast30DaysMillimes) })}
              </span>
            ) : undefined
          }
        />
      </dl>
    </section>
  );
}

function Row({ order }: { order: Order }) {
  const t = useT();
  const { lang } = useLang();
  const cell = "px-3 py-2.5";
  return (
    <tr className="transition hover:bg-paper">
      <th scope="row" className={cx(cell, "text-start font-normal")}>
        <Link
          href={`/orders/${order.id}`}
          className="font-mono font-bold whitespace-nowrap text-green underline-offset-4 hover:underline"
          dir="ltr"
        >
          {order.publicCode}
        </Link>
      </th>
      <td className={cx(cell, "wrap-anywhere")}>{isolate(order.delivery.recipientName)}</td>
      <td className={cell}>{useRouteLabel(order)}</td>
      <td className={cell}>
        <StatusChip status={order.status} />
      </td>
      <td className={cx(cell, "text-muted")}>
        {order.slot
          ? ltr(formatDateTime(new Date(order.slot.startsAt), lang, { dateStyle: "medium", timeStyle: "short" }))
          : t("dashboard.table.noSlot")}
      </td>
      <td className={cx(cell, "text-end whitespace-nowrap tabular-nums")}>
        {order.codMillimes > 0 ? (
          ltr(formatMillimes(order.codMillimes, lang))
        ) : (
          <span className="text-muted">{t("dashboard.table.none")}</span>
        )}
      </td>
    </tr>
  );
}

/** The orders still moving as one dense table: code (link), recipient (#620), route, status, pickup slot, cash on delivery. */
export function ActiveOrdersTable({
  orders,
  labelledBy,
  className,
}: {
  orders: Order[];
  labelledBy: string;
  className?: string;
}) {
  const t = useT();
  const head = "px-3 py-2 text-start text-xs font-bold text-muted";
  return (
    <div className={cx("overflow-x-auto rounded-2xl border border-line bg-white", className)}>
      <table aria-labelledby={labelledBy} className="w-full border-collapse text-sm">
        <thead className="border-b border-line bg-paper">
          <tr>
            <th scope="col" className={head}>
              {t("dashboard.table.code")}
            </th>
            <th scope="col" className={head}>
              {t("dashboard.table.recipient")}
            </th>
            <th scope="col" className={head}>
              {t("dashboard.table.route")}
            </th>
            <th scope="col" className={head}>
              {t("dashboard.table.status")}
            </th>
            <th scope="col" className={head}>
              {t("dashboard.table.pickup")}
            </th>
            <th scope="col" className={cx(head, "text-end")}>
              {t("dashboard.table.cod")}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {orders.map((o) => (
            <Row key={o.id} order={o} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
