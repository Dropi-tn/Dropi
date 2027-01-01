import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ApiRequestError,
  exportShopStatement,
  getGetShopStatementQueryKey,
  getListOpsShopsQueryKey,
  recordShopPayout,
  useGetShopStatement,
  useListOpsShops,
  type ShopPayout,
} from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, isolate, ltr } from "@workspace/i18n";
import { Alert, buttonClass, Dialog, Label, Loading } from "@workspace/ui";
import { useState, type FormEvent } from "react";
import { Link, useLocation, useParams, useSearch } from "wouter";
import { apiReason } from "../../shared/api";
import { useLang, useOpsT } from "../../shared/i18n";
import { BackIcon } from "../components/icons";
import { EmptyState, LoadError, Skeleton } from "../components/primitives";
import { errorText } from "../errors";
import { tunisToday } from "../orders/logic";
import {
  isPayoutReference,
  isStatementKind,
  MAX_STATEMENT_DAYS,
  parsePayout,
  statementPeriod,
  statementPeriodError,
} from "../shops/logic";

// /ops/shops/:id (#605): one shop's statement for a period (API #192: opening, one line per
// ledger journal, closing), its CSV, and recording a payout made outside the app. A payout
// is never above what is owed now; the API checks it again (409 amount_above_balance).

const TABLE_BOX = "relative overflow-x-auto rounded-xl border border-line bg-white";

export default function ShopPage() {
  const t = useOpsT();
  const { lang } = useLang();
  const { id = "" } = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const today = tunisToday();
  const period = statementPeriod(useSearch(), today);
  const urlError = statementPeriodError(period, today);
  const [draft, setDraft] = useState(period);
  const [draftError, setDraftError] = useState(urlError);
  const shops = useListOpsShops({ query: { queryKey: getListOpsShopsQueryKey() } });
  const shop = shops.data?.items.find((s) => s.id === id);
  const params = { shopId: id, ...period };
  const statement = useGetShopStatement(params, {
    query: { queryKey: getGetShopStatementQueryKey(params), enabled: urlError === null },
  });
  const [paying, setPaying] = useState(false);
  const [paid, setPaid] = useState<ShopPayout | null>(null);
  const [csvError, setCsvError] = useState(false);
  const money = (m: number) => ltr(formatMillimes(m, lang));
  const signed = (m: number) => ltr(`${m > 0 ? "+" : m < 0 ? "−" : ""}${formatMillimes(Math.abs(m), lang)}`);
  const dayText = (d: string) =>
    ltr(formatDateTime(new Date(`${d}T12:00:00Z`), lang, { day: "numeric", month: "short", year: "numeric" }));

  function show(event: FormEvent) {
    event.preventDefault();
    const error = statementPeriodError(draft, today);
    setDraftError(error);
    if (!error) navigate(`/shops/${id}?from=${draft.from}&to=${draft.to}`, { replace: true });
  }

  async function downloadCsv() {
    setCsvError(false);
    try {
      // The export needs the bearer token, so it is fetched, not linked.
      const csv = await exportShopStatement(params, { responseType: "text" });
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `dropi-${(shop?.name ?? "shop").replace(/[^\p{L}\p{N}]+/gu, "-")}-${period.from}-${period.to}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setCsvError(true);
    }
  }

  const back = (
    <Link href="/shops" className="inline-flex min-h-11 items-center gap-2 font-bold text-green no-underline">
      <BackIcon />
      {t("shops.back")}
    </Link>
  );
  if (shops.isPending) return <Loading>{t("loading")}</Loading>;
  if (shops.isError) return <LoadError query={shops} />;
  if (!shop)
    return (
      <div className="space-y-4">
        {back}
        <EmptyState>{t("shops.notFound")}</EmptyState>
      </div>
    );

  const s = statement.data;
  return (
    <div className="space-y-8">
      {back}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-2">
          <h1 className="font-serif text-4xl tracking-tight">{shop.name}</h1>
          <p className="text-lg">
            {t("shops.owedNow")} <strong className="font-extrabold">{money(shop.owedMillimes)}</strong>
          </p>
        </div>
        <button
          type="button"
          className={buttonClass("primary", "w-auto! px-5")}
          disabled={shop.owedMillimes <= 0}
          aria-describedby={shop.owedMillimes <= 0 ? "nothing-owed" : undefined}
          onClick={() => {
            setPaid(null);
            setPaying(true);
          }}
        >
          {t("shops.recordPayout")}
        </button>
      </header>
      {shop.owedMillimes <= 0 && (
        <p id="nothing-owed" className="-mt-6 text-sm text-muted">
          {t("shops.nothingOwed")}
        </p>
      )}
      <div role="status" className="font-bold">
        {paid && t("shops.payoutSaved", { amount: money(paid.amountMillimes), left: money(paid.owedAfterMillimes) })}
      </div>

      <section aria-labelledby="statement-title" className="space-y-4">
        <h2 id="statement-title" className="text-xl font-extrabold">
          {t("shops.statement")}
        </h2>
        <form onSubmit={show} noValidate className="flex flex-wrap items-end gap-4" aria-label={t("shops.periodLabel")}>
          {(["from", "to"] as const).map((key) => (
            <div key={key} className="space-y-1">
              <Label htmlFor={`statement-${key}`}>{t(`shops.${key}`)}</Label>
              <input
                id={`statement-${key}`}
                type="date"
                value={draft[key]}
                max={today}
                aria-invalid={draftError ? true : undefined}
                aria-describedby={draftError ? "statement-period-error" : undefined}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                className="rounded-lg border border-line bg-white px-3 py-2"
              />
            </div>
          ))}
          <button type="submit" className={buttonClass("secondary", "w-auto! px-5")}>
            {t("shops.show")}
          </button>
          <button
            type="button"
            className={buttonClass("secondary", "w-auto! px-5")}
            disabled={!s}
            onClick={() => void downloadCsv()}
          >
            {t("shops.csv")}
          </button>
          {draftError && (
            <p id="statement-period-error" role="alert" className="basis-full text-sm font-bold text-coral">
              {t(`shops.periodError.${draftError}`, { max: MAX_STATEMENT_DAYS })}
            </p>
          )}
          {csvError && (
            <p role="alert" className="basis-full text-sm font-bold text-coral">
              {t("shops.csvFailed")}
            </p>
          )}
        </form>

        {urlError ? null : statement.isPending ? (
          <Skeleton className="h-40" />
        ) : statement.isError ? (
          <LoadError query={statement} />
        ) : s ? (
          <>
            <dl className="grid gap-3 sm:grid-cols-4">
              {(
                [
                  ["opening", s.openingMillimes],
                  ["credited", s.creditedMillimes],
                  ["paid", s.paidMillimes],
                  ["closing", s.closingMillimes],
                ] as const
              ).map(([key, value]) => (
                <div key={key} className="rounded-xl border border-line bg-white p-4">
                  <dt className="text-sm text-muted">{t(`shops.total.${key}`)}</dt>
                  <dd className="text-xl font-extrabold">{money(value)}</dd>
                </div>
              ))}
            </dl>
            {s.lines.length === 0 ? (
              <EmptyState>{t("shops.noLines")}</EmptyState>
            ) : (
              <div className={TABLE_BOX} tabIndex={0} aria-labelledby="statement-title">
                <table className="w-full min-w-[30rem] text-sm">
                  <thead className="text-muted">
                    <tr>
                      <th scope="col" className="px-4 py-3 text-start">
                        {t("shops.column.date")}
                      </th>
                      <th scope="col" className="px-4 py-3 text-start">
                        {t("shops.column.kind")}
                      </th>
                      <th scope="col" className="px-4 py-3 text-start">
                        {t("shops.column.order")}
                      </th>
                      <th scope="col" className="px-4 py-3 text-end">
                        {t("shops.column.amount")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.lines.map((line) => (
                      <tr key={line.journalId} className="border-t border-line">
                        <td className="px-4 py-3 whitespace-nowrap">{dayText(line.businessDate)}</td>
                        <td className="px-4 py-3">
                          {isStatementKind(line.kind) ? t(`shops.kind.${line.kind}`) : ltr(line.kind)}
                        </td>
                        <td className="px-4 py-3 font-mono">{line.orderCode ? ltr(line.orderCode) : "—"}</td>
                        <td
                          className={`px-4 py-3 text-end font-bold whitespace-nowrap ${line.amountMillimes < 0 ? "text-coral" : ""}`}
                        >
                          {signed(line.amountMillimes)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : null}
      </section>

      {paying && (
        <PayoutDialog
          shopId={shop.id}
          shopName={shop.name}
          owedMillimes={shop.owedMillimes}
          onClose={() => setPaying(false)}
          onDone={async (payout) => {
            setPaying(false);
            setPaid(payout);
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: getListOpsShopsQueryKey() }),
              queryClient.invalidateQueries({ queryKey: getGetShopStatementQueryKey(params) }),
            ]);
          }}
        />
      )}
    </div>
  );
}

function PayoutDialog({
  shopId,
  shopName,
  owedMillimes,
  onClose,
  onDone,
}: {
  shopId: string;
  shopName: string;
  owedMillimes: number;
  onClose: () => void;
  onDone: (payout: ShopPayout) => Promise<void>;
}) {
  const t = useOpsT();
  const { lang } = useLang();
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [errors, setErrors] = useState<{ amount?: string; reference?: string }>({});
  // One key per dialog: a retry after a lost answer is the same payout (ADR 0006).
  const [key] = useState(() => crypto.randomUUID());
  const money = (m: number) => ltr(formatMillimes(m, lang));
  const pay = useMutation({
    mutationFn: (input: { amountMillimes: number; reference: string }) =>
      recordShopPayout(shopId, input, { headers: { "Idempotency-Key": key } }),
    onSuccess: onDone,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const millimes = parsePayout(amount);
    const next: typeof errors = {};
    if (millimes === null) next.amount = t("shops.amountInvalid");
    else if (millimes > owedMillimes) next.amount = t("shops.amountAboveOwed", { owed: money(owedMillimes) });
    if (!isPayoutReference(reference)) next.reference = t("shops.referenceInvalid");
    setErrors(next);
    if (millimes !== null && Object.keys(next).length === 0)
      pay.mutate({ amountMillimes: millimes, reference: reference.trim() });
  }

  const reason = apiReason(pay.error);
  const owedNow =
    pay.error instanceof ApiRequestError
      ? (pay.error.data as { details?: { owedMillimes?: unknown } } | null)?.details?.owedMillimes
      : undefined;
  const serverError =
    reason === "amount_above_balance" && typeof owedNow === "number"
      ? t("shops.amountAboveOwed", { owed: money(owedNow) })
      : reason === "day_closed"
        ? t("shops.dayClosed")
        : reason === "payouts_disabled"
          ? t("shops.payoutsDisabled")
          : pay.isError
            ? null
            : undefined;

  return (
    <Dialog title={t("shops.payoutTitle", { name: isolate(shopName) })} busy={pay.isPending} onClose={onClose}>
      <form className="space-y-4" noValidate onSubmit={submit}>
        <p>{t("shops.payoutBody", { owed: money(owedMillimes) })}</p>
        <div className="space-y-2">
          <Label htmlFor="payout-amount">{t("shops.amountLabel")}</Label>
          <input
            id="payout-amount"
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            dir="ltr"
            aria-invalid={errors.amount ? true : undefined}
            aria-describedby={errors.amount ? "payout-amount-error" : "payout-amount-hint"}
            onChange={(e) => setAmount(e.target.value)}
            className="block min-h-11 w-full rounded-lg border border-line bg-white px-3 text-end"
          />
          {errors.amount ? (
            <p id="payout-amount-error" className="text-sm text-coral">
              {errors.amount}
            </p>
          ) : (
            <p id="payout-amount-hint" className="text-sm text-muted">
              {t("shops.amountHint")}
            </p>
          )}
        </div>
        <div className="space-y-2">
          <Label htmlFor="payout-reference">{t("shops.referenceLabel")}</Label>
          <input
            id="payout-reference"
            autoComplete="off"
            value={reference}
            dir="ltr"
            aria-invalid={errors.reference ? true : undefined}
            aria-describedby={errors.reference ? "payout-reference-error" : "payout-reference-hint"}
            onChange={(e) => setReference(e.target.value)}
            className="block min-h-11 w-full rounded-lg border border-line bg-white px-3"
          />
          {errors.reference ? (
            <p id="payout-reference-error" className="text-sm text-coral">
              {errors.reference}
            </p>
          ) : (
            <p id="payout-reference-hint" className="text-sm text-muted">
              {t("shops.referenceHint")}
            </p>
          )}
        </div>
        {serverError !== undefined && <Alert>{serverError ?? errorText(t, pay.error)}</Alert>}
        <div className="flex flex-wrap justify-end gap-3">
          <button type="button" className={buttonClass("secondary", "w-auto! px-5")} onClick={onClose}>
            {t("cancel")}
          </button>
          <button
            type="submit"
            className={buttonClass("primary", "w-auto! px-5")}
            disabled={pay.isPending}
            aria-busy={pay.isPending}
          >
            {t("shops.payoutConfirm")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
