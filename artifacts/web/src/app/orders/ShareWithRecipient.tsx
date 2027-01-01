import { useMutation } from "@tanstack/react-query";
import { ApiRequestError, shareOrder, type Order, type OrderShare } from "@workspace/api-client-react";
import { ltr } from "@workspace/i18n";
import { Alert, buttonClass } from "@workspace/ui";
import { useRef, useState } from "react";
import { apiReason } from "../../shared/api";
import { useT } from "../../shared/i18n";
import { errorMessageId } from "../messages";
import { canShare, trackingLink, whatsappLink } from "./share";

// "Tell the recipient" (ADR 0024): the sender asks for the tracking link and a fresh
// delivery code, then sends them by WhatsApp (wa.me, opens their own app) or copies
// the message. The code is shown once and kept only in this component's state.
export function ShareWithRecipient({ order }: { order: Order }) {
  const t = useT();
  const [shared, setShared] = useState<OrderShare | null>(null);
  const [copied, setCopied] = useState<"done" | "failed" | null>(null);
  const inFlight = useRef(false);
  const share = useMutation({
    mutationFn: () => shareOrder(order.id),
    onSuccess: (data) => {
      setShared(data);
      setCopied(null);
    },
    onSettled: () => {
      inFlight.current = false;
    },
  });
  if (!canShare(order.status)) return null;

  const message =
    shared &&
    t("share.message", {
      name: order.delivery.recipientName,
      code: ltr(order.publicCode),
      link: trackingLink(window.location.origin, shared.trackingToken),
      deliveryCode: ltr(shared.deliveryCode),
    });
  const reason = apiReason(share.error);
  const problem = !share.isError
    ? null
    : !(share.error instanceof ApiRequestError)
      ? "network" // the request never got an answer (#673)
      : reason === "delivery_code_locked"
        ? "share.locked"
        : errorMessageId(reason);

  async function copy(text: string) {
    setCopied(null);
    try {
      await navigator.clipboard.writeText(text); // refused, or missing in some in-app browsers (#673)
      setCopied("done");
    } catch {
      setCopied("failed");
    }
  }

  return (
    <section aria-labelledby="share-title" className="space-y-3 rounded-xl border border-line bg-white p-4">
      <h2 id="share-title" className="text-lg font-bold">
        {t("share.title")}
      </h2>
      <p>{t("share.intro")}</p>
      {message && (
        <>
          <p className="whitespace-pre-wrap rounded-lg bg-paper p-3 text-sm" data-testid="share-message">
            {message}
          </p>
          <div className="flex flex-wrap gap-2">
            <a
              className={buttonClass("primary")}
              href={whatsappLink(order.delivery.recipientPhoneE164, message)}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("share.whatsapp")}
            </a>
            <button type="button" className={buttonClass("secondary")} onClick={() => void copy(message)}>
              {t("share.copy")}
            </button>
          </div>
          {copied === "failed" && <Alert>{t("share.copyFailed")}</Alert>}
          {copied === "done" && (
            <p role="status" className="text-sm">
              {t("share.copied")}
            </p>
          )}
          <p className="text-sm text-muted">{t("share.replaces")}</p>
        </>
      )}
      <button
        type="button"
        className={buttonClass(message ? "link" : "primary")}
        disabled={share.isPending}
        aria-busy={share.isPending}
        onClick={() => {
          if (inFlight.current) return; // a double tap would issue two codes
          inFlight.current = true;
          share.mutate();
        }}
      >
        {t(message ? "share.again" : "share.create")}
      </button>
      {problem && <Alert>{t(problem)}</Alert>}
    </section>
  );
}
