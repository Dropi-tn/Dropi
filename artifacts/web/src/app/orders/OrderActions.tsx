import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ApiRequestError,
  cancelOrder,
  getGetConfigQueryKey,
  getGetOrderQueryKey,
  getGetOrdersSummaryQueryKey,
  getListOrderEventsQueryKey,
  getListSlotsQueryKey,
  rescheduleOrder,
  type Order,
  type Slot,
} from "@workspace/api-client-react";
import { formatDateTime, ltr } from "@workspace/i18n";
import { Alert, buttonClass, cx, Dialog } from "@workspace/ui";
import { useEffect, useRef, useState } from "react";
import { apiReason } from "../../shared/api";
import { useClientConfig } from "../../shared/config";
import { useLang, useT } from "../../shared/i18n";
import { createKeyRing, tunisDays } from "../book/logic";
import { SlotPicker } from "../components/SlotPicker";
import { errorMessageId, type MessageId } from "../messages";
import { orderChanges, slotRefusal } from "./changes";
import { ORDERS_QUERY_KEY, useSlotRange } from "./list";

const SLOTS_QUERY_KEY = [getListSlotsQueryKey()[0]]; // every zone and day

type Change = { kind: "cancel" } | { kind: "reschedule"; slot: Slot };

/** Re-renders often enough for the actions to close by themselves at the cutoff. */
function useNow(everyMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/**
 * Cancel or move one's own order before pickup (#154): the deadline is always shown, each
 * action asks for confirmation, and a disabled action says why (shown only while the other is possible, #566). The server decides (#153);
 * every refusal refreshes the order, so the screen explains the new state.
 */
export function OrderActions({ order }: { order: Order }) {
  const t = useT();
  const { lang } = useLang();
  const slotRange = useSlotRange();
  const queryClient = useQueryClient();
  const cutoffMinutes = useClientConfig()!.changeCutoffMinutes; // BookingGate waits for it
  const now = useNow();

  const [open, setOpen] = useState<Change["kind"] | null>(null);
  const [done, setDone] = useState<MessageId | null>(null);
  const [error, setError] = useState<MessageId | null>(null);
  const [tooLateFor, setTooLateFor] = useState<string | null>(null); // slot the server refused to change
  const [slot, setSlot] = useState<Slot | null>(null); // chosen in the reschedule dialog
  const [full, setFull] = useState<readonly string[]>([]); // refused by the server; the slots list may be cached
  const status = useRef<HTMLDivElement>(null);
  // Same key when a lost request is retried; a new one after the server's answer, which it would replay.
  const keyFor = useRef(createKeyRing());
  const inFlight = useRef(false); // a double tap lands before React re-renders with isPending

  useEffect(() => {
    if (done) status.current?.focus(); // the button that had focus may be gone
  }, [done]);

  const change = useMutation({
    mutationFn: (c: Change) => {
      const headers = { "Idempotency-Key": keyFor.current({ ...c, id: order.id, version: order.version }) };
      return c.kind === "cancel"
        ? cancelOrder(order.id, { version: order.version }, { headers })
        : rescheduleOrder(order.id, { version: order.version, slotId: c.slot.id }, { headers });
    },
    onSuccess: async (updated, c) => {
      const queryKey = getGetOrderQueryKey(order.id);
      await queryClient.cancelQueries({ queryKey }); // a poll in flight may carry the old order
      queryClient.setQueryData(queryKey, updated);
      setOpen(null);
      setDone(c.kind === "cancel" ? "orderChange.cancelled" : "orderChange.rescheduled");
      void queryClient.invalidateQueries({ queryKey: getListOrderEventsQueryKey(order.id) });
      void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: getGetOrdersSummaryQueryKey() });
      void queryClient.invalidateQueries({ queryKey: SLOTS_QUERY_KEY });
    },
    onError: async (err, c) => {
      if (!(err instanceof ApiRequestError)) return setError("network");
      const reason = apiReason(err);
      if (err.status < 500 && reason !== "idempotency_in_progress") keyFor.current = createKeyRing();
      switch (reason) {
        case "slot_full":
          if (c.kind === "reschedule") setFull((ids) => [...ids, c.slot.id]);
          setSlot(null);
          setError("book.slot.justFull");
          return queryClient.invalidateQueries({ queryKey: SLOTS_QUERY_KEY });
        case "slot_too_soon":
          setSlot(null);
          setError("orderChange.tooSoon");
          return queryClient.invalidateQueries({ queryKey: getGetConfigQueryKey() });
        case "cutoff_passed":
          setTooLateFor(order.slot?.id ?? null);
          return queryClient.invalidateQueries({ queryKey: getGetConfigQueryKey() });
        case "stale_version":
        case "transition_not_allowed":
        case "not_reschedulable":
          setError("orderChange.changed");
          return queryClient.invalidateQueries({ queryKey: getGetOrderQueryKey(order.id) });
        default:
          return setError(errorMessageId(reason));
      }
    },
    onSettled: () => {
      inFlight.current = false;
    },
  });

  const refused = tooLateFor !== null && tooLateFor === order.slot?.id;
  const changes = orderChanges(order, cutoffMinutes, now, refused);
  const date = changes?.deadline ? ltr(formatDateTime(changes.deadline, lang, { dateStyle: "medium", timeStyle: "short" })) : "";
  // An action that stops being possible while its dialog is open closes the dialog.
  const dialog = open && changes?.[open] ? open : null;
  useEffect(() => {
    if (open && !dialog) setOpen(null); // and it stays closed if the action comes back
  }, [open, dialog]);

  function start(kind: Change["kind"]) {
    setDone(null);
    setError(null);
    setSlot(null);
    setFull([]);
    setOpen(kind);
  }
  function submit(c: Change) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    change.mutate(c);
  }

  if (!changes && !done && !error) return null;
  return (
    <section aria-labelledby={changes ? "order-change" : undefined} className="space-y-3">
      {changes && (
        <h2 id="order-change" className="text-lg font-bold">
          {t("orderChange.title")}
        </h2>
      )}
      {done && (
        <div ref={status} tabIndex={-1} className="outline-none">
          <Alert tone="status">{t(done)}</Alert>
        </div>
      )}
      {error && !dialog && <Alert>{t(error)}</Alert>}
      {changes && (
        <>
          <div id="order-change-why" className="space-y-1 text-sm text-muted">
            {changes.reason && (refused ? <Alert>{t(changes.reason, { date })}</Alert> : <p>{t(changes.reason, { date })}</p>)}
            {changes.cancel && changes.deadline && (
              <p>{t(changes.reschedule ? "orderChange.until" : "orderChange.cancelUntil", { date })}</p>
            )}
          </div>
          {/* A disabled action says why while the other one is still possible; with neither, the
              reason alone stands: two buttons that do nothing are noise (#566). */}
          {(changes.reschedule || changes.cancel) && (
            <div className="flex flex-col gap-3 sm:flex-row">
              {(["reschedule", "cancel"] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  disabled={!changes[kind]}
                  aria-describedby="order-change-why"
                  onClick={() => start(kind)}
                  className={buttonClass("secondary", cx("disabled:cursor-not-allowed!", kind === "cancel" && "text-coral"))}
                >
                  {t(`orderChange.${kind}`)}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {dialog === "cancel" && (
        <Dialog title={t("orderChange.cancelTitle")} busy={change.isPending} onClose={() => setOpen(null)}>
          <p>{t("orderChange.cancelBody")}</p>
          {order.slot && <p className="text-sm text-muted">{t("orderChange.currentSlot", { slot: slotRange(order.slot) })}</p>}
          {error && <Alert>{t(error)}</Alert>}
          <div className="flex flex-col gap-3">
            <button type="button" disabled={change.isPending} onClick={() => setOpen(null)} className={buttonClass("primary")}>
              {t("orderChange.cancelKeep")}
            </button>
            <button
              type="button"
              disabled={change.isPending}
              aria-busy={change.isPending}
              onClick={() => submit({ kind: "cancel" })}
              className={buttonClass("secondary", "text-coral")}
            >
              {t(change.isPending ? "orderChange.cancelling" : "orderChange.cancelConfirm")}
            </button>
          </div>
        </Dialog>
      )}
      {dialog === "reschedule" && (
        <RescheduleDialog
          order={order}
          error={error}
          pending={change.isPending}
          failed={error === "network" || error === "genericError"}
          slot={slot}
          onSlotChange={(s) => {
            setSlot(s);
            setError(null);
          }}
          refusal={(s) =>
            slotRefusal(s, order.slot?.id, cutoffMinutes, now) ?? (full.includes(s.id) ? ("book.slot.full" as const) : null)
          }
          onClose={() => setOpen(null)}
          onConfirm={() => slot && submit({ kind: "reschedule", slot })}
        />
      )}
    </section>
  );
}

function RescheduleDialog({
  order,
  slot,
  onSlotChange,
  refusal,
  error,
  pending,
  failed,
  onClose,
  onConfirm,
}: {
  order: Order;
  slot: Slot | null;
  onSlotChange: (slot: Slot | null) => void;
  refusal: (slot: Slot) => MessageId | null;
  error: MessageId | null;
  pending: boolean;
  failed: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  const slotRange = useSlotRange();
  // Opens on the day of the current slot when the picker shows it (today to +6 days).
  const [day, setDay] = useState(() => {
    const days = tunisDays(new Date());
    const current = order.slot && tunisDays(new Date(order.slot.startsAt), 1)[0];
    return current && days.includes(current) ? current : days[0];
  });

  return (
    <Dialog title={t("orderChange.rescheduleTitle")} busy={pending} onClose={onClose}>
      {order.slot && <p className="text-sm text-muted">{t("orderChange.currentSlot", { slot: slotRange(order.slot) })}</p>}
      <fieldset disabled={pending} className="min-w-0 space-y-3">
        <legend className="sr-only">{t("orderChange.rescheduleTitle")}</legend>
        <SlotPicker
          zone={order.pickupZoneCode}
          day={day}
          onDayChange={setDay}
          value={slot}
          onChange={onSlotChange}
          refusal={refusal}
        />
      </fieldset>
      {error && <Alert>{t(error)}</Alert>}
      {slot && (
        <p role="status" className="font-bold">
          {t("orderChange.newSlot", { slot: slotRange(slot) })}
        </p>
      )}
      <div className="flex flex-col gap-3">
        <button
          type="button"
          disabled={!slot || pending}
          aria-busy={pending}
          onClick={onConfirm}
          className={buttonClass("primary")}
        >
          {t(pending ? "orderChange.rescheduling" : failed ? "retry" : "orderChange.rescheduleConfirm")}
        </button>
        <button type="button" disabled={pending} onClick={onClose} className={buttonClass("secondary")}>
          {t("orderChange.back")}
        </button>
      </div>
    </Dialog>
  );
}
