import { useMutation } from "@tanstack/react-query";
import { recordPickupFee, reversePickupFee, type OrderCash } from "@workspace/api-client-react";
import { formatMillimes, ltr } from "@workspace/i18n";
import { Alert, buttonClass, Dialog, Label } from "@workspace/ui";
import { useState, type FormEvent } from "react";
import { apiReason } from "../../shared/api";
import { useLang, useOpsT } from "../../shared/i18n";
import { errorText } from "../errors";
import { isPickupFeeError, PICKUP_FEE_ERRORS, PICKUP_FEE_REVERSAL_REASONS, type PickupFeeReversalReason } from "./logic";

export type PickupFeeAction = "record" | "reverse";

/**
 * The delivery price the sender paid at pickup (ADR 0025, API #464), on the courier's behalf:
 * record it (the amount is the order's price, computed by the server: nothing to type), or
 * reverse one recorded by mistake, with a reason code. Audited by the API. One
 * Idempotency-Key per dialog, so pressing again after an error never records twice.
 */
export function PickupFeeDialog({
  order,
  action,
  onDone,
  onClose,
}: {
  order: OrderCash;
  action: PickupFeeAction;
  onDone: () => void;
  onClose: () => void;
}) {
  const t = useOpsT();
  const { lang } = useLang();
  const [reason, setReason] = useState<PickupFeeReversalReason | "">("");
  const [reasonError, setReasonError] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const save = useMutation({
    mutationFn: () =>
      action === "record"
        ? recordPickupFee(order.orderId, { headers: { "Idempotency-Key": key } })
        : reversePickupFee(order.orderId, { reason: reason as PickupFeeReversalReason }, { headers: { "Idempotency-Key": key } }),
    onSuccess: onDone,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (save.isPending) return;
    if (action === "reverse" && !reason) {
      setReasonError(true);
      return;
    }
    save.mutate();
  }

  const known = apiReason(save.error);
  const title = t(action === "record" ? "cash.fee.recordTitle" : "cash.fee.reverseTitle", { code: order.publicCode });
  return (
    <Dialog title={title} busy={save.isPending} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <p>
          {t(action === "record" ? "cash.fee.recordBody" : "cash.fee.reverseBody", {
            amount: ltr(formatMillimes(order.pickupFeeMillimes, lang)),
          })}
        </p>
        {action === "reverse" && (
          <div className="space-y-1">
            <Label htmlFor="fee-reason">{t("cash.dialog.reason")}</Label>
            <select
              id="fee-reason"
              value={reason}
              aria-invalid={reasonError || undefined}
              aria-describedby={reasonError ? "fee-reason-error" : undefined}
              onChange={(e) => {
                setReason(e.target.value as PickupFeeReversalReason | "");
                setReasonError(false);
              }}
              className="w-full rounded-lg border border-line bg-white px-3 py-2"
            >
              <option value="">{t("cash.dialog.reasonPick")}</option>
              {PICKUP_FEE_REVERSAL_REASONS.map((r) => (
                <option key={r} value={r}>
                  {t(`cash.fee.reason.${r}`)}
                </option>
              ))}
            </select>
            {reasonError && (
              <p id="fee-reason-error" className="text-sm text-coral">
                {t("cash.fee.reasonRequired")}
              </p>
            )}
          </div>
        )}
        {save.isError && <Alert>{isPickupFeeError(known) ? t(PICKUP_FEE_ERRORS[known]) : errorText(t, save.error)}</Alert>}
        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            disabled={save.isPending}
            aria-busy={save.isPending}
            className={buttonClass("primary", "w-auto px-6")}
          >
            {t(action === "record" ? "cash.fee.recordSave" : "cash.fee.reverseSave")}
          </button>
          <button type="button" onClick={onClose} disabled={save.isPending} className={buttonClass("link")}>
            {t("cash.dialog.cancel")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
