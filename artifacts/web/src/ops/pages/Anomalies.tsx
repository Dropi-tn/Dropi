import { getGetAnomalyReportQueryKey, useGetAnomalyReport, type Anomaly, type AnomalyType } from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, isolate, ltr } from "@workspace/i18n";
import { buttonClass, Label } from "@workspace/ui";
import { VignetteView } from "@workspace/ui/iso/react";
import { useState, type FormEvent } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useLang, useOpsT } from "../../shared/i18n";
import { groupByType, MAX_PERIOD_DAYS, periodError, periodFromSearch, type Period } from "../anomalies/logic";
import { EmptyState, LoadError, PageHeader, Skeleton } from "../components/primitives";
import { orderByCodePath, tunisToday } from "../orders/logic";

// /ops/anomalies (#597): the courier and cash anomalies of a period (API #397, #108/#402).
// Signals for a person to check, never a sanction: the copy says what was seen, not who is
// to blame. The period is checked here first, so the API's 400 is not the way to learn it.

// `relative`: keeps sr-only texts inside the scroll box (as on the orders page, #569).
const TABLE_BOX = "relative overflow-x-auto rounded-xl border border-line bg-white";

type Column = "order" | "courier" | "count" | "missing" | "toCollect" | "at";
const COLUMNS: Record<AnomalyType, readonly Column[]> = {
  cash_shortfall: ["order", "courier", "missing", "at"],
  cash_not_collected: ["order", "courier", "toCollect", "at"],
  courier_failure_rate: ["courier", "count", "at"],
  repeated_failed_attempts: ["order", "courier", "count", "at"],
};

export default function AnomaliesPage() {
  const t = useOpsT();
  const { lang } = useLang();
  const [, navigate] = useLocation();
  const today = tunisToday();
  const period = periodFromSearch(useSearch(), today);
  const urlError = periodError(period, today);
  const [draft, setDraft] = useState<Period>(period);
  const [draftError, setDraftError] = useState(urlError);
  const report = useGetAnomalyReport(period, {
    query: { queryKey: getGetAnomalyReportQueryKey(period), enabled: urlError === null },
  });
  const money = (m: number) => ltr(formatMillimes(m, lang));
  const when = (iso: string) =>
    ltr(formatDateTime(new Date(iso), lang, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }));
  const thresholds = report.data?.thresholds;
  const groups = groupByType(report.data?.items ?? []);

  function submit(event: FormEvent) {
    event.preventDefault();
    const error = periodError(draft, today);
    setDraftError(error);
    if (!error) navigate(`/anomalies?from=${draft.from}&to=${draft.to}`, { replace: true });
  }

  function cell(item: Anomaly, column: Column) {
    switch (column) {
      case "order":
        return item.orderCode ? (
          <Link href={orderByCodePath(item.orderCode)} className={buttonClass("link", "font-mono")}>
            {ltr(item.orderCode)}
          </Link>
        ) : (
          "—"
        );
      case "courier":
        // Isolated: a Latin name in Arabic text keeps its own direction (no ".Sami T").
        return item.courierName ? isolate(item.courierName) : "—";
      case "count":
        return item.count ?? "—";
      case "missing":
      case "toCollect":
        return item.amountMillimes === null ? "—" : <span className="font-bold text-coral">{money(item.amountMillimes)}</span>;
      case "at":
        return when(item.at);
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader title={t("anomalies.title")} intro={t("anomalies.intro")} scene={<VignetteView name="roadblock" />} />

      <form onSubmit={submit} noValidate className="flex flex-wrap items-end gap-4" aria-label={t("anomalies.periodLabel")}>
        <div className="space-y-1">
          <Label htmlFor="anomalies-from">{t("anomalies.from")}</Label>
          <input
            id="anomalies-from"
            type="date"
            value={draft.from}
            max={today}
            aria-invalid={draftError ? true : undefined}
            aria-describedby={draftError ? "anomalies-period-error" : undefined}
            onChange={(e) => setDraft({ ...draft, from: e.target.value })}
            className="rounded-lg border border-line bg-white px-3 py-2"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="anomalies-to">{t("anomalies.to")}</Label>
          <input
            id="anomalies-to"
            type="date"
            value={draft.to}
            max={today}
            aria-invalid={draftError ? true : undefined}
            aria-describedby={draftError ? "anomalies-period-error" : undefined}
            onChange={(e) => setDraft({ ...draft, to: e.target.value })}
            className="rounded-lg border border-line bg-white px-3 py-2"
          />
        </div>
        <button type="submit" className={buttonClass("secondary", "w-auto! px-5")}>
          {t("anomalies.show")}
        </button>
        {draftError && (
          <p id="anomalies-period-error" role="alert" className="basis-full text-sm font-bold text-coral">
            {t(`anomalies.periodError.${draftError}`, { max: MAX_PERIOD_DAYS })}
          </p>
        )}
      </form>

      {urlError ? null : report.isPending ? (
        <div className="space-y-3">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : report.isError ? (
        <LoadError query={report} />
      ) : groups.length === 0 ? (
        <EmptyState scene={<VignetteView name="allClear" className="h-16 w-auto" />}>{t("anomalies.empty")}</EmptyState>
      ) : (
        groups.map(({ type, items }) => (
          <section key={type} aria-labelledby={`anomaly-${type}`} className="space-y-3">
            <div className="space-y-1">
              <h2 id={`anomaly-${type}`} className="text-xl font-extrabold">
                {t(`anomalies.type.${type}`)}
                <span className="ms-2 inline-block rounded-full bg-coral-tint px-2 py-0.5 align-middle text-sm text-coral">
                  {items.length}
                </span>
              </h2>
              {thresholds && (
                <p className="max-w-3xl text-sm text-muted">
                  {t(`anomalies.rule.${type}`, {
                    attempts: thresholds.orderFailedAttempts,
                    courierAttempts: thresholds.courierFailedAttempts,
                    percent: thresholds.courierFailurePercent,
                    hours: thresholds.uncollectedAfterHours,
                  })}
                </p>
              )}
            </div>
            {/* Focusable, so a keyboard can scroll a table with no link in it (axe scrollable-region-focusable). */}
            <div className={TABLE_BOX} tabIndex={0} aria-labelledby={`anomaly-${type}`}>
              <table className="w-full min-w-[36rem] text-sm">
                <thead className="text-muted">
                  <tr>
                    {COLUMNS[type].map((column) => (
                      <th key={column} scope="col" className="px-4 py-3 text-start whitespace-nowrap">
                        {t(`anomalies.column.${column}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {items.map((item, index) => (
                    <tr key={`${item.orderId ?? item.courierId ?? ""}-${index}`} className="border-t border-line">
                      {COLUMNS[type].map((column) => (
                        <td key={column} className="px-4 py-3 whitespace-nowrap">
                          {cell(item, column)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}
    </div>
  );
}
