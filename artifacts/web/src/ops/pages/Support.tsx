import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  addOrderNote,
  getListOrderNotesQueryKey,
  getListSupportOrderEventsQueryKey,
  searchSupportOrders,
  useListOrderNotes,
  useListSupportOrderEvents,
  type OpsOrder,
  type OrderEvent,
  type SupportSearchInput,
} from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, isolate, ltr } from "@workspace/i18n";
import { VignetteView } from "@workspace/ui/iso/react";
import { Alert, buttonClass, cx, Label, Loading, PageTitle } from "@workspace/ui";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { apiReason } from "../../shared/api";
import { useLang, useOpsT, type OpsMessageId } from "../../shared/i18n";
import { LoadError } from "../components/primitives";
import { errorText } from "../errors";
import { OrderStatusBadge, STATUS_LABEL } from "../orders/StatusBadge";
import { RevealContactDialog } from "../support/RevealContactDialog";
import { readSupportHandoff, readSupportSearch } from "../support/logic";

// Support console (#186, epic #25): a caller gives an order code or a phone number; the
// agent finds the order, reads its timeline, reveals a contact only when needed (audited,
// #104) and writes what was agreed as an internal note. API: /v1/support (#185).

const NOTE_MAX = 1000;
const KNOWN_REASONS = new Set([
  "courier_called",
  "courier_unavailable",
  "customer_request",
  "dispatch",
  "ops_correction",
  "rebalance",
  "recipient_absent",
  "recipient_confirmed",
  "recipient_refused",
  "recipient_unreachable",
  "returned_to_sender",
  "second_attempt",
  "wrong_address",
]);
const ACTORS = new Set(["customer", "courier", "ops", "support", "admin", "system", "shop"]);

/** "Courier", "Support"…: who acted, by role (the API never names the person). */
function useActorLabel() {
  const t = useOpsT();
  return (role: string) => (ACTORS.has(role) ? t(`support.actor.${role}` as OpsMessageId) : role);
}

export default function SupportPage() {
  const t = useOpsT();
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [selected, setSelected] = useState<OpsOrder | null>(null);
  const search = useMutation({ mutationFn: (input: SupportSearchInput) => searchSupportOrders(input) });
  const results = search.data?.items;

  function run(query: string) {
    const input = readSupportSearch(query);
    setInvalid(input === null);
    if (!input) return;
    setSelected(null);
    search.mutate(input, {
      onSuccess: (found) => {
        if (found.items.length === 1) setSelected(found.items[0]!); // a code finds one order: open it
      },
    });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    run(text);
  }

  // A search started on the Today page arrives in history state (never in the URL): fill
  // the box and run it once, then forget it so a reload does not search again.
  const handedOff = useRef(false);
  useEffect(() => {
    if (handedOff.current) return;
    handedOff.current = true;
    const query = readSupportHandoff(window.history.state);
    if (!query) return;
    window.history.replaceState(null, "");
    setText(query);
    run(query);
    // Runs once on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="space-y-6">
      <PageTitle size="compact" scene={<VignetteView name="kiosk" />}>
        {t("support.title")}
      </PageTitle>
      <form onSubmit={submit} role="search" className="flex max-w-2xl flex-wrap items-end gap-3" noValidate>
        <div className="min-w-64 flex-1 space-y-1">
          <Label htmlFor="support-q">{t("support.searchLabel")}</Label>
          <input
            id="support-q"
            value={text}
            onChange={(e) => setText(e.target.value)}
            autoComplete="off"
            inputMode="text"
            dir="ltr"
            aria-describedby="support-q-hint"
            aria-invalid={invalid || undefined}
            className="w-full rounded-lg border border-line bg-white px-3 py-2"
          />
          <p id="support-q-hint" className="text-sm text-muted">
            {t("support.searchHint")}
          </p>
        </div>
        <button
          type="submit"
          disabled={search.isPending}
          aria-busy={search.isPending}
          className={buttonClass("primary", "w-auto px-6")}
        >
          {t("support.searchButton")}
        </button>
      </form>

      <div role="status" className="text-sm text-muted">
        {invalid
          ? t("support.searchInvalid")
          : search.isPending
            ? t("loading")
            : results
              ? t("support.resultCount", { n: results.length })
              : ""}
      </div>
      {search.isError && (
        <Alert>{apiReason(search.error) === "rate_limited" ? t("support.rateLimited") : errorText(t, search.error)}</Alert>
      )}

      {results && results.length === 0 && <p className="text-muted">{t("support.noResult")}</p>}
      {results && results.length > 0 && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <ul aria-label={t("support.resultsLabel")} className="space-y-2">
            {results.map((o) => (
              <li key={o.id}>
                <OrderChoice order={o} current={selected?.id === o.id} onPick={() => setSelected(o)} />
              </li>
            ))}
          </ul>
          {selected ? <OrderPanel key={selected.id} order={selected} /> : <p className="text-muted">{t("support.pick")}</p>}
        </div>
      )}
    </div>
  );
}

function OrderChoice({ order, current, onPick }: { order: OpsOrder; current: boolean; onPick: () => void }) {
  const t = useOpsT();
  const { lang } = useLang();
  return (
    <button
      type="button"
      onClick={onPick}
      aria-current={current || undefined}
      className={cx(
        "block w-full cursor-pointer rounded-xl border bg-white p-4 text-start",
        current ? "border-green ring-2 ring-green" : "border-line hover:border-green",
      )}
    >
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono font-bold" dir="ltr">
          {order.publicCode}
        </span>
        <OrderStatusBadge status={order.status} />
      </span>
      <span className="mt-1 block text-sm text-muted">
        <span dir="ltr">
          {order.pickupZoneCode} → {order.deliveryZoneCode}
        </span>{" "}
        ·{" "}
        {t("support.updated", {
          time: ltr(formatDateTime(new Date(order.updatedAt), lang, { dateStyle: "short", timeStyle: "short" })),
        })}
      </span>
    </button>
  );
}

function OrderPanel({ order }: { order: OpsOrder }) {
  const t = useOpsT();
  const { lang } = useLang();
  const [revealing, setRevealing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []); // keyboard and screen-reader users land on the order

  const whenRaw = (iso: string) => formatDateTime(new Date(iso), lang, { dateStyle: "short", timeStyle: "short" });
  const timeRaw = (iso: string) => formatDateTime(new Date(iso), lang, { timeStyle: "short" });
  const when = (iso: string) => ltr(whenRaw(iso));
  return (
    <section aria-labelledby="support-order" className="space-y-6 rounded-2xl border border-line bg-white p-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="support-order" ref={heading} tabIndex={-1} className="font-mono text-xl font-extrabold" dir="ltr">
          {order.publicCode}
        </h2>
        <OrderStatusBadge status={order.status} />
      </header>

      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        <Field label={t("support.sender")}>
          {isolate(order.pickup.recipientName)} · {ltr(order.pickup.recipientPhone)}
          <span className="block text-muted">{[order.pickup.area, order.pickup.governorate].filter(Boolean).join(", ")}</span>
        </Field>
        <Field label={t("support.recipient")}>
          {isolate(order.delivery.recipientName)} · {ltr(order.delivery.recipientPhone)}
          <span className="block text-muted">{[order.delivery.area, order.delivery.governorate].filter(Boolean).join(", ")}</span>
        </Field>
        {/* A slot never spans days: the end shows its time only (#589). */}
        <Field label={t("support.slot")}>
          {order.slot ? ltr(`${whenRaw(order.slot.startsAt)} – ${timeRaw(order.slot.endsAt)}`) : "—"}
        </Field>
        <Field label={t("support.cod")}>
          {order.amountDueMillimes > 0 ? ltr(formatMillimes(order.amountDueMillimes, lang)) : "—"}
        </Field>
        <Field label={t("support.created")}>{when(order.createdAt)}</Field>
        <Field label={t("support.courier")}>{order.courierId ? t("support.courierAssigned") : t("orders.noCourier")}</Field>
      </dl>

      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={() => setRevealing(true)} className={buttonClass("secondary", "w-auto px-4 py-2 text-sm")}>
          {t("support.reveal")}
        </button>
      </div>
      {/* No notification SMS in the pilot (ADR 0024): the sender shares the link again. */}
      <p className="text-sm text-muted">{t("support.shareHint")}</p>

      <Timeline orderId={order.id} />
      <Notes orderId={order.id} />

      {revealing && <RevealContactDialog order={order} onClose={() => setRevealing(false)} />}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="font-bold text-muted">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Timeline({ orderId }: { orderId: string }) {
  const t = useOpsT();
  const { lang } = useLang();
  const events = useListSupportOrderEvents(orderId, { query: { queryKey: getListSupportOrderEventsQueryKey(orderId) } });
  const actor = useActorLabel();
  const reason = (code: string) => (KNOWN_REASONS.has(code) ? t(`orders.reasons.${code}` as OpsMessageId) : code);
  return (
    <section aria-labelledby="support-timeline" className="space-y-3">
      <h3 id="support-timeline" className="text-lg font-extrabold">
        {t("support.timeline")}
      </h3>
      {events.isPending ? (
        <Loading>{t("loading")}</Loading>
      ) : events.isError ? (
        <LoadError query={events} />
      ) : events.data.items.length === 0 ? (
        <p className="text-muted">{t("support.noEvents")}</p>
      ) : (
        <ol className="space-y-2 border-s-2 border-line ps-4">
          {events.data.items.map((e: OrderEvent) => (
            <li key={e.seq}>
              <span className="font-bold">{t(STATUS_LABEL[e.toStatus])}</span>
              <span className="text-muted">
                {" "}
                · {actor(e.actorRole)}
                {e.reason ? ` · ${reason(e.reason)}` : ""} ·{" "}
                {ltr(formatDateTime(new Date(e.at), lang, { dateStyle: "short", timeStyle: "short" }))}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Notes({ orderId }: { orderId: string }) {
  const t = useOpsT();
  const { lang } = useLang();
  const queryClient = useQueryClient();
  const actor = useActorLabel();
  const [body, setBody] = useState("");
  const [saved, setSaved] = useState(false);
  const notes = useListOrderNotes(orderId, { query: { queryKey: getListOrderNotesQueryKey(orderId) } });
  const add = useMutation({
    mutationFn: (text: string) => addOrderNote(orderId, { body: text }),
    onSuccess: async () => {
      setBody("");
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: getListOrderNotesQueryKey(orderId) });
    },
  });
  const inFlight = useRef(false); // a double click must not save the note twice

  function submit(e: FormEvent) {
    e.preventDefault();
    const text = body.trim();
    if (!text || inFlight.current) return;
    inFlight.current = true;
    setSaved(false);
    add.mutate(text, { onSettled: () => (inFlight.current = false) });
  }

  return (
    <section aria-labelledby="support-notes" className="space-y-3">
      <h3 id="support-notes" className="text-lg font-extrabold">
        {t("support.notes")}
      </h3>
      {notes.isPending ? (
        <Loading>{t("loading")}</Loading>
      ) : notes.isError ? (
        <LoadError query={notes} />
      ) : notes.data.items.length === 0 ? (
        <p className="text-muted">{t("support.noNotes")}</p>
      ) : (
        <ul className="space-y-2">
          {notes.data.items.map((n) => (
            <li key={n.id} className="rounded-lg bg-paper-deep p-3">
              <p className="whitespace-pre-wrap">{n.body}</p>
              <p className="mt-1 text-xs text-muted">
                {t("support.noteBy", {
                  role: actor(n.authorRole),
                  time: ltr(formatDateTime(new Date(n.createdAt), lang, { dateStyle: "short", timeStyle: "short" })),
                })}
              </p>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={submit} className="space-y-2">
        <Label htmlFor="support-note">{t("support.noteLabel")}</Label>
        <textarea
          id="support-note"
          value={body}
          maxLength={NOTE_MAX}
          rows={3}
          onChange={(e) => {
            setBody(e.target.value);
            setSaved(false);
          }}
          aria-describedby="support-note-hint"
          className="w-full rounded-lg border border-line bg-white px-3 py-2"
        />
        <p id="support-note-hint" className="text-sm text-muted">
          {t("support.noteHint", { n: NOTE_MAX - body.length })}
        </p>
        <button type="submit" disabled={!body.trim() || add.isPending} className={buttonClass("primary", "w-auto px-6")}>
          {t("support.noteSave")}
        </button>
        <div role="status" className="text-sm">
          {saved && t("support.noteSaved")}
        </div>
        {add.isError && <Alert>{errorText(t, add.error)}</Alert>}
      </form>
    </section>
  );
}
