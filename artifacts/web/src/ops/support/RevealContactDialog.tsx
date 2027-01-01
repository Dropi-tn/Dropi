import { useMutation } from "@tanstack/react-query";
import { revealOrderContact, RevealContactInputReason, type AddressSnapshot, type OpsOrder } from "@workspace/api-client-react";
import { ltr } from "@workspace/i18n";
import { Alert, buttonClass, Dialog, Label } from "@workspace/ui";
import { useState } from "react";
import { apiReason } from "../../shared/api";
import { useOpsT, type OpsMessageId } from "../../shared/i18n";
import { errorText } from "../errors";

const REASONS = Object.values(RevealContactInputReason);
const selectClass = "w-full rounded-lg border border-line bg-white px-3 py-2";

/**
 * Show an order's full contact details (#104) for the support page (#186). The API
 * records who revealed them and why (the reason code only), so the reason is asked
 * every time; nothing is cached once the dialog closes.
 */
export function RevealContactDialog({ order, onClose }: { order: OpsOrder; onClose: () => void }) {
  const t = useOpsT();
  const [reason, setReason] = useState<RevealContactInputReason>("customer_support");
  const reveal = useMutation({ mutationFn: () => revealOrderContact(order.id, { reason }) });

  return (
    <Dialog title={t("support.revealTitle", { code: order.publicCode })} busy={reveal.isPending} onClose={onClose}>
      <div className="space-y-4">
        {reveal.data ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Contact title={t("support.sender")} who={reveal.data.pickup} />
            <Contact title={t("support.recipient")} who={reveal.data.delivery} />
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!reveal.isPending) reveal.mutate();
            }}
            className="space-y-3"
          >
            <p className="text-sm text-muted">{t("support.revealText")}</p>
            <Label htmlFor="reveal-reason">{t("support.revealReason")}</Label>
            <select
              id="reveal-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value as RevealContactInputReason)}
              className={selectClass}
            >
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {t(`support.revealReasons.${r}` as OpsMessageId)}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={reveal.isPending}
              aria-busy={reveal.isPending}
              className={buttonClass("primary", "w-auto px-6")}
            >
              {t("support.revealButton")}
            </button>
            {reveal.isError && (
              <Alert>{apiReason(reveal.error) === "rate_limited" ? t("support.rateLimited") : errorText(t, reveal.error)}</Alert>
            )}
          </form>
        )}
        <button type="button" onClick={onClose} disabled={reveal.isPending} className={buttonClass("link")}>
          {t("support.close")}
        </button>
      </div>
    </Dialog>
  );
}

function Contact({ title, who }: { title: string; who: AddressSnapshot }) {
  const place = [who.street, who.area, who.delegation, who.governorate].filter(Boolean).join(", ");
  return (
    <section className="space-y-1 rounded-lg bg-paper-deep p-3 text-sm">
      <h3 className="font-bold text-muted">{title}</h3>
      <p className="font-bold">{who.recipientName}</p>
      <p>
        <a href={`tel:${who.recipientPhoneE164}`} dir="ltr">
          {ltr(who.recipientPhoneE164)}
        </a>
      </p>
      <p>{place}</p>
      <p className="text-muted">{who.landmark}</p>
    </section>
  );
}
