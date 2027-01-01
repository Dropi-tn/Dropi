import { useMutation } from "@tanstack/react-query";
import { recordCashCollection, recordCashRemittance, type CashOrderDayItemsItem } from "@workspace/api-client-react";
import { formatMillimes, ltr } from "@workspace/i18n";
import { Alert, buttonClass, Dialog, Label } from "@workspace/ui";
import { useRef, useState, type FormEvent } from "react";
import { createKeyRing } from "../../app/book/logic";
import { useLang, useOpsT, type OpsMessageId } from "../../shared/i18n";
import { errorText } from "../errors";
import { formatTnd } from "../grid";
import { CORRECTION_REASONS, isRemittanceRef, parseCollected } from "./logic";

export type CashAction = "collect" | "correct" | "remit";
const inputClass = "w-full rounded-lg border border-line bg-white px-3 py-2";

/**
 * Record the cash collected for an order, correct it with a reason, or record the
 * payment to the sender (#449, API #169). Every change is audited by the API; a paid
 * order is final. Each request carries an Idempotency-Key, kept while the body is the same.
 */
export function CashDialog({
  line,
  action,
  onDone,
  onClose,
}: {
  line: CashOrderDayItemsItem;
  action: CashAction;
  onDone: () => void;
  onClose: () => void;
}) {
  const t = useOpsT();
  const { lang } = useLang();
  const order = line.order;
  const [amount, setAmount] = useState(formatTnd(order.cashCollectedMillimes ?? order.amountDueMillimes));
  const [reason, setReason] = useState("");
  const [reference, setReference] = useState("");
  const [differenceOk, setDifferenceOk] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const keys = useRef(createKeyRing());
  const money = (m: number) => ltr(formatMillimes(m, lang));

  const parsed = parseCollected(amount);
  const differs = parsed !== null && parsed !== order.amountDueMillimes;
  const save = useMutation({
    mutationFn: async () => {
      if (action === "remit") {
        const body = { reference: reference.trim() };
        return recordCashRemittance(order.orderId, body, { headers: { "Idempotency-Key": keys.current({ ...body, action }) } });
      }
      const body = { amountMillimes: parsed!, ...(action === "correct" ? { reason } : {}) };
      return recordCashCollection(order.orderId, body, {
        headers: { "Idempotency-Key": keys.current({ ...body, action, id: order.orderId }) },
      });
    },
    onSuccess: onDone,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (save.isPending) return;
    const ok =
      action === "remit"
        ? isRemittanceRef(reference)
        : parsed !== null && (!differs || differenceOk) && (action !== "correct" || reason !== "");
    setInvalid(!ok);
    if (ok) save.mutate();
  }

  const title = t(`cash.dialog.${action}Title` as OpsMessageId, { code: order.publicCode });
  return (
    <Dialog title={title} busy={save.isPending} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <h2 className="text-xl font-extrabold">{title}</h2>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-muted">{t("cash.toCollect")}</dt>
          <dd className="font-bold">{money(order.amountDueMillimes)}</dd>
          {order.cashCollectedMillimes !== null && (
            <>
              <dt className="text-muted">{t("cash.collected")}</dt>
              <dd className="font-bold">{money(order.cashCollectedMillimes)}</dd>
              <dt className="text-muted">{t("cash.dueToSender")}</dt>
              <dd className="font-bold">{money(order.dueToSenderMillimes ?? 0)}</dd>
            </>
          )}
        </dl>

        {action === "remit" ? (
          <div className="space-y-1">
            <Label htmlFor="cash-ref">{t("cash.dialog.reference")}</Label>
            <input
              id="cash-ref"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              dir="ltr"
              autoComplete="off"
              aria-describedby="cash-ref-hint"
              aria-invalid={(invalid && !isRemittanceRef(reference)) || undefined}
              className={inputClass}
            />
            <p id="cash-ref-hint" className="text-sm text-muted">
              {t("cash.dialog.referenceHint")}
            </p>
          </div>
        ) : (
          <>
            <div className="space-y-1">
              <Label htmlFor="cash-amount">{t("cash.dialog.amount")}</Label>
              <input
                id="cash-amount"
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  setDifferenceOk(false);
                }}
                inputMode="decimal"
                dir="ltr"
                autoComplete="off"
                aria-describedby="cash-amount-hint"
                aria-invalid={(invalid && parsed === null) || undefined}
                className={inputClass}
              />
              <p id="cash-amount-hint" className="text-sm text-muted">
                {t("cash.dialog.amountHint")}
              </p>
            </div>
            {differs && (
              <label className="flex items-start gap-2 rounded-lg bg-paper-deep p-3 text-sm">
                <input
                  type="checkbox"
                  checked={differenceOk}
                  onChange={(e) => setDifferenceOk(e.target.checked)}
                  className="mt-1"
                />
                <span>{t("cash.dialog.differs", { diff: money(Math.abs(order.amountDueMillimes - parsed!)) })}</span>
              </label>
            )}
            {action === "correct" && (
              <div className="space-y-1">
                <Label htmlFor="cash-reason">{t("cash.dialog.reason")}</Label>
                <select id="cash-reason" value={reason} onChange={(e) => setReason(e.target.value)} className={inputClass}>
                  <option value="">{t("cash.dialog.reasonPick")}</option>
                  {CORRECTION_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {t(`cash.reasons.${r}` as OpsMessageId)}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </>
        )}

        <div role="status" className="text-sm">
          {invalid && t("cash.dialog.invalid")}
        </div>
        {save.isError && <Alert>{errorText(t, save.error)}</Alert>}
        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            disabled={save.isPending}
            aria-busy={save.isPending}
            className={buttonClass("primary", "w-auto px-6")}
          >
            {t(`cash.dialog.${action}Save` as OpsMessageId)}
          </button>
          <button type="button" onClick={onClose} disabled={save.isPending} className={buttonClass("link")}>
            {t("cash.dialog.cancel")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
