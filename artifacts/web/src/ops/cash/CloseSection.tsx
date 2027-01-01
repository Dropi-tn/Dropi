import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  confirmCashClose,
  declareCashClose,
  getListCashClosesQueryKey,
  useListCashCloses,
  type CashCloseDayItemsItem,
} from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, ltr } from "@workspace/i18n";
import { Alert, buttonClass, cx, Dialog, Label, Loading } from "@workspace/ui";
import { useRef, useState, type FormEvent } from "react";
import { createKeyRing } from "../../app/book/logic";
import { apiReason } from "../../shared/api";
import { useLang, useOpsT, type OpsMessageId } from "../../shared/i18n";
import { LoadError } from "../components/primitives";
import { errorText } from "../errors";
import { formatTnd } from "../grid";
import { closeState, parseCollected, type CloseState } from "./logic";

// Daily close per courier (#451, API #180, runbook pilot-ops §5a). Shown only while the
// `courier_cash` setting is on (the API answers 503 `cash_disabled` otherwise). One person
// declares the cash handed over, a second person counts again and confirms the same amount.

const STATE_STYLE: Record<CloseState, string> = {
  open: "bg-coral-tint text-coral",
  declared: "bg-lime text-ink",
  confirmed: "bg-paper-deep text-ink",
};
/** API refusals with their own explanation; anything else is the generic error. */
const KNOWN = new Set(["same_person", "counts_differ", "already_confirmed", "not_declared", "ledger_day_closed"]);

export function CloseSection({ date }: { date: string }) {
  const t = useOpsT();
  const { lang } = useLang();
  const closes = useListCashCloses({ date }, { query: { queryKey: getListCashClosesQueryKey({ date }), retry: false } });
  const [open, setOpen] = useState<{ item: CashCloseDayItemsItem; action: "declare" | "confirm" } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const money = (m: number) => ltr(formatMillimes(m, lang));

  if (apiReason(closes.error) === "cash_disabled") return null; // the ledger and closes are not on yet

  const items = closes.data?.items ?? [];
  return (
    <section aria-labelledby="cash-closes" className="space-y-3">
      <h2 id="cash-closes" className="text-xl font-extrabold">
        {t("cash.close.title")}
      </h2>
      <p className="max-w-3xl text-sm text-muted">{t("cash.close.intro")}</p>
      <div role="status" className="text-sm text-muted">
        {saved && t("cash.close.saved", { name: saved })}
      </div>
      {closes.isPending ? (
        <Loading>{t("loading")}</Loading>
      ) : closes.isError ? (
        <LoadError query={closes} />
      ) : items.length === 0 ? (
        <p className="text-muted">{t("cash.close.none")}</p>
      ) : (
        <ul aria-labelledby="cash-closes" className="grid gap-3 md:grid-cols-2">
          {items.map((item) => {
            const state = closeState(item.close);
            const c = item.close;
            return (
              <li
                key={item.courierId}
                aria-label={item.courierName}
                className="space-y-3 rounded-2xl border border-line bg-white p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h3 className="font-bold">{item.courierName}</h3>
                  <span className={cx("rounded-full px-2.5 py-0.5 text-xs font-bold whitespace-nowrap", STATE_STYLE[state])}>
                    {t(`cash.close.state.${state}` as OpsMessageId)}
                  </span>
                </div>
                <dl className="grid grid-cols-3 gap-2 text-sm">
                  <div>
                    <dt className="text-muted">{t("cash.close.holding")}</dt>
                    <dd className="font-bold">{money(c?.expectedMillimes ?? item.holdingMillimes)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">{t("cash.close.counted")}</dt>
                    <dd className="font-bold">{c ? money(c.declaredMillimes) : "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">{t("cash.close.discrepancy")}</dt>
                    <dd className={cx("font-bold", c?.discrepancyMillimes ? "text-coral" : "")}>
                      {c?.discrepancyMillimes === null || c?.discrepancyMillimes === undefined
                        ? "—"
                        : money(c.discrepancyMillimes)}
                    </dd>
                  </div>
                </dl>
                {c && (
                  <p className="text-xs text-muted">
                    {t(c.declaredByRole === "courier" ? "cash.close.declaredByCourier" : "cash.close.declaredByStaff", {
                      time: ltr(formatDateTime(new Date(c.declaredAt), lang, { timeStyle: "short" })),
                    })}
                  </p>
                )}
                {state === "confirmed" && c?.discrepancyMillimes ? (
                  <p className="text-sm font-bold text-coral">{t("cash.close.discrepancyNote")}</p>
                ) : null}
                {state !== "confirmed" && (
                  <div className="flex flex-wrap gap-2">
                    {state === "declared" && (
                      <button
                        type="button"
                        onClick={() => setOpen({ item, action: "confirm" })}
                        aria-label={`${t("cash.close.confirm")} ${item.courierName}`}
                        className={buttonClass("primary", "w-auto px-4 py-2 text-sm whitespace-nowrap")}
                      >
                        {t("cash.close.confirm")}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setOpen({ item, action: "declare" })}
                      aria-label={`${t(state === "open" ? "cash.close.declare" : "cash.close.declareAgain")} ${item.courierName}`}
                      className={buttonClass(
                        state === "open" ? "primary" : "secondary",
                        "w-auto px-4 py-2 text-sm whitespace-nowrap",
                      )}
                    >
                      {t(state === "open" ? "cash.close.declare" : "cash.close.declareAgain")}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {open && (
        <CloseDialog
          item={open.item}
          action={open.action}
          date={date}
          onClose={() => setOpen(null)}
          onDone={async () => {
            setSaved(open.item.courierName);
            setOpen(null);
            await queryClient.invalidateQueries({ queryKey: getListCashClosesQueryKey({ date }) });
          }}
        />
      )}
    </section>
  );
}

function CloseDialog({
  item,
  action,
  date,
  onClose,
  onDone,
}: {
  item: CashCloseDayItemsItem;
  action: "declare" | "confirm";
  date: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useOpsT();
  const { lang } = useLang();
  // Confirming is a second, independent count: never prefilled.
  const [amount, setAmount] = useState(action === "declare" ? formatTnd(item.holdingMillimes) : "");
  const [invalid, setInvalid] = useState(false);
  const keys = useRef(createKeyRing());
  const parsed = parseCollected(amount);
  const save = useMutation({
    mutationFn: () => {
      const body = { countedMillimes: parsed! };
      const headers = { "Idempotency-Key": keys.current({ ...body, action, courier: item.courierId, date }) };
      return action === "declare"
        ? declareCashClose(item.courierId, date, body, { headers })
        : confirmCashClose(item.courierId, date, body, { headers });
    },
    onSuccess: onDone,
  });
  const reason = apiReason(save.error);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (save.isPending) return;
    setInvalid(parsed === null);
    if (parsed !== null) save.mutate();
  }

  const title = t(`cash.close.${action}Title` as OpsMessageId, { name: item.courierName });
  return (
    <Dialog title={title} busy={save.isPending} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <h2 className="text-xl font-extrabold">{title}</h2>
        <p className="text-sm text-muted">
          {action === "declare"
            ? t("cash.close.declareText", { holding: ltr(formatMillimes(item.holdingMillimes, lang)) })
            : t("cash.close.confirmText")}
        </p>
        <div className="space-y-1">
          <Label htmlFor="close-amount">{t("cash.close.amount")}</Label>
          <input
            id="close-amount"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            dir="ltr"
            autoComplete="off"
            aria-invalid={(invalid && parsed === null) || undefined}
            className="w-full rounded-lg border border-line bg-white px-3 py-2"
          />
        </div>
        <div role="status" className="text-sm">
          {invalid && parsed === null && t("cash.dialog.invalid")}
        </div>
        {save.isError && (
          <Alert>
            {reason && KNOWN.has(reason) ? t(`cash.close.errors.${reason}` as OpsMessageId) : errorText(t, save.error)}
          </Alert>
        )}
        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            disabled={save.isPending}
            aria-busy={save.isPending}
            className={buttonClass("primary", "w-auto px-6")}
          >
            {t(action === "declare" ? "cash.close.declare" : "cash.close.confirm")}
          </button>
          <button type="button" onClick={onClose} disabled={save.isPending} className={buttonClass("link")}>
            {t("cash.dialog.cancel")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
