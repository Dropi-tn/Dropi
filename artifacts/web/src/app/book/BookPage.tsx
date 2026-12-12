import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createOrder,
  createQuote,
  getGetConfigQueryKey,
  getListAddressesQueryKey,
  getListSlotsQueryKey,
  listSlots,
  useListAddresses,
  type Address,
  type ParcelSize,
  type Quote,
  type Slot,
} from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, ltr } from "@workspace/i18n";
import { Alert, buttonClass, cx, Input, Label, Loading, Notice, PageTitle } from "@workspace/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, Redirect, useLocation } from "wouter";
import { apiReason } from "../../shared/api";
import { useClientConfigQuery } from "../../shared/config";
import { useLang, useT } from "../../shared/i18n";
import { LIST_PARAMS, sendHome } from "../addresses/AddressesPage";
import { governorateMessage } from "../addresses/governorates";
import { errorMessageId, type MessageId } from "../messages";
import { ORDERS_QUERY_KEY } from "../orders/OrdersPage";
import { createKeyRing, dayAsDate, parseDinars, quoteStale, STEPS, tunisDays, type Step } from "./logic";

// Booking flow (#151), following docs/ux/booking-flow.md: addresses -> size -> slot
// -> price -> cash on delivery -> confirm. Prices, capacity and the COD cap are the
// server's; every refusal of POST /v1/orders maps to a state here (spec "States").

const SIZES: ParcelSize[] = ["small", "medium", "large"];
const SIZE_LABEL: Record<ParcelSize, MessageId> = { small: "orderSizeSmall", medium: "orderSizeMedium", large: "orderSizeLarge" };
const SIZE_HINT: Record<ParcelSize, MessageId> = {
  small: "book.size.smallHint",
  medium: "book.size.mediumHint",
  large: "book.size.largeHint",
};
const STEP_LABEL: Record<Step, MessageId> = {
  addresses: "book.step.addresses",
  size: "book.step.size",
  slot: "book.step.slot",
  price: "book.step.price",
  cod: "book.step.cod",
  confirm: "book.step.confirm",
};

export function BookPage() {
  const t = useT();
  const { lang } = useLang();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const config = useClientConfigQuery().data!; // BookingGate waits for it
  const addresses = useListAddresses(LIST_PARAMS, { query: { queryKey: getListAddressesQueryKey(LIST_PARAMS) } });

  const [step, setStep] = useState<Step>("addresses");
  const [fromId, setFromId] = useState<string | null>(null);
  const [toId, setToId] = useState<string | null>(null);
  const [size, setSize] = useState<ParcelSize | null>(null);
  const days = useMemo(() => tunisDays(new Date()), []);
  const [day, setDay] = useState(days[0]);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [codOn, setCodOn] = useState(false);
  const [codText, setCodText] = useState("");
  const [terms, setTerms] = useState(false);
  const [notice, setNotice] = useState<MessageId | null>(null);
  const [priceChange, setPriceChange] = useState<{ old: number; now: number } | null>(null);
  const keyFor = useRef(createKeyRing()).current;
  // A double tap lands before React re-renders with isPending: this ref blocks the second one.
  const inFlight = useRef(false);
  const retried = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => heading.current?.focus(), [step]);

  const list = addresses.data?.items ?? [];
  const from = list.find((a) => a.id === fromId) ?? null;
  const to = list.find((a) => a.id === toId) ?? null;

  // One quote per size, so the size cards show their price (spec principle 3).
  const quoteKey = (s: ParcelSize) => ["book", "quote", fromId, toId, s] as const;
  const quotes = useQueries({
    queries: SIZES.map((s) => ({
      queryKey: quoteKey(s),
      queryFn: () => createQuote({ pickupAddressId: fromId!, deliveryAddressId: toId!, size: s }),
      enabled: Boolean(from && to && step !== "addresses"),
      staleTime: Infinity,
      retry: false,
    })),
  });
  const quoteOf = (s: ParcelSize | null): Quote | undefined => (s ? quotes[SIZES.indexOf(s)]?.data : undefined);
  const quote = quoteOf(size);
  const requote = (s: ParcelSize) =>
    queryClient.fetchQuery({
      queryKey: quoteKey(s),
      queryFn: () => createQuote({ pickupAddressId: fromId!, deliveryAddressId: toId!, size: s }),
      staleTime: 0,
    });

  // A quote close to expiry is renewed before it is shown or used (one request at a time).
  const renewing = useRef(false);
  useEffect(() => {
    if (!size || !quote || renewing.current || (step !== "price" && step !== "confirm") || !quoteStale(quote.expiresAt)) return;
    renewing.current = true;
    void requote(size).finally(() => {
      renewing.current = false;
    });
  });

  const slotParams = { zone: from?.zoneCode ?? "", date: day };
  const slots = useQuery({
    queryKey: getListSlotsQueryKey(slotParams),
    queryFn: () => listSlots(slotParams),
    enabled: step === "slot" && Boolean(from?.zoneCode),
  });

  const codMillimes = codOn ? parseDinars(codText) : 0;
  const codError: MessageId | null = !codOn
    ? null
    : codMillimes === null
      ? "book.cod.invalid"
      : codMillimes > config.maxCodMillimes
        ? "book.cod.tooHigh"
        : null;

  const book = useMutation({
    mutationFn: (body: Parameters<typeof createOrder>[0]) => createOrder(body, { headers: { "Idempotency-Key": keyFor(body) } }),
    onSettled: () => {
      inFlight.current = false;
    },
    onSuccess: async (order) => {
      await queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      navigate(`/orders/${order.id}?booked=1`);
    },
    onError: async (err) => {
      inFlight.current = false; // before onSettled: a renewed quote is submitted from here
      const reason = apiReason(err);
      if (reason === "slot_full") {
        setSlot(null);
        await queryClient.invalidateQueries({ queryKey: getListSlotsQueryKey(slotParams) });
        go("slot", "book.slot.justFull");
      } else if (reason === "quote_expired" || reason === "quote_used" || reason === "quote_mismatch") {
        const old = quote?.totalMillimes;
        let fresh: Quote;
        try {
          fresh = await requote(size!);
        } catch {
          return; // the error stays on screen with "retry"
        }
        // Never book at a new price without asking (spec "States"); rebook by itself once only.
        if (old !== undefined && fresh.totalMillimes !== old) setPriceChange({ old, now: fresh.totalMillimes });
        else if (!retried.current) {
          retried.current = true;
          submit(fresh);
        }
      } else if (reason === "terms_outdated") {
        setTerms(false);
        await queryClient.invalidateQueries({ queryKey: getGetConfigQueryKey() });
        setNotice("book.termsChanged");
      } else if (reason === "cod_too_high") {
        go("cod", "book.cod.tooHigh");
      } else if (reason === "out_of_area") {
        go("addresses", "book.notServed");
      }
    },
  });

  function go(next: Step, message: MessageId | null = null) {
    setNotice(message);
    setPriceChange(null);
    book.reset();
    setStep(next);
  }
  function submit(q: Quote | undefined = quote) {
    if (!q || !slot || !from || !to || codError || inFlight.current) return;
    inFlight.current = true;
    setPriceChange(null);
    book.mutate({
      quoteId: q.id,
      pickupAddressId: from.id,
      deliveryAddressId: to.id,
      slotId: slot.id,
      termsVersion: config.termsVersion,
      ...(codOn && codMillimes ? { codMillimes } : {}),
    });
  }

  if (addresses.error && sendHome(addresses.error)) return <Redirect to="/" replace />;
  if (apiReason(book.error) === "booking_disabled") {
    return (
      <section className="space-y-4">
        <PageTitle>{t("book.closed")}</PageTitle>
        <Link href="/" className={buttonClass("link")}>
          {t("backHome")}
        </Link>
      </section>
    );
  }

  const idx = STEPS.indexOf(step);
  const canNext =
    (step === "addresses" && Boolean(from && to) && fromId !== toId) ||
    (step === "size" && Boolean(quote)) ||
    (step === "slot" && Boolean(slot)) ||
    (step === "price" && Boolean(quote)) ||
    (step === "cod" && !codError);
  const title = (id: MessageId) => (
    <h2 ref={heading} tabIndex={-1} className="text-xl font-bold outline-none">
      {t(id)}
    </h2>
  );
  const place = (a: Address) => {
    const gov = governorateMessage(a.governorate);
    return [a.area, gov ? t(gov) : a.governorate].filter(Boolean).join(", ");
  };
  const money = (m: number) => ltr(formatMillimes(m, lang));
  const time = (iso: string) => ltr(formatDateTime(new Date(iso), lang, { timeStyle: "short" }));

  return (
    <section className="space-y-6">
      <PageTitle>{t("book.cta")}</PageTitle>
      <ol className="flex gap-1" aria-label={t("book.progress", { n: idx + 1, total: STEPS.length })}>
        {STEPS.map((s, i) => (
          <li key={s} className={cx("h-1.5 flex-1 rounded-full", i <= idx ? "bg-green" : "bg-line")}>
            <span className="sr-only">
              {t(STEP_LABEL[s])}
              {i === idx ? ` (${t("book.current")})` : ""}
            </span>
          </li>
        ))}
      </ol>
      {notice && <Alert>{t(notice, { max: money(config.maxCodMillimes) })}</Alert>}

      {step === "addresses" && (
        <div className="space-y-4">
          <div id="from-title">{title("book.from")}</div>
          {addresses.isPending ? (
            <Loading>{t("loading")}</Loading>
          ) : addresses.isError ? (
            <Alert>{t(errorMessageId(apiReason(addresses.error)))}</Alert>
          ) : list.length < 2 ? (
            <Notice>{t("book.needAddresses")}</Notice>
          ) : (
            <>
              <Choices
                name="from"
                value={fromId}
                onChange={setFromId}
                items={list}
                label={place}
                notServed={t("book.notServed")}
              />
              <h3 id="to-title" className="pt-2 text-xl font-bold">
                {t("book.to")}
              </h3>
              <Choices name="to" value={toId} onChange={setToId} items={list} label={place} notServed={t("book.notServed")} />
              {fromId && fromId === toId && <Alert>{t("book.sameAddress")}</Alert>}
            </>
          )}
          <Link href="/addresses/new" className={buttonClass("link")}>
            {t("book.newAddress")}
          </Link>
        </div>
      )}

      {step === "size" && (
        <fieldset className="space-y-3">
          <legend>{title("book.step.size")}</legend>
          {SIZES.map((s, i) => {
            const q = quotes[i];
            const unavailable = q.isError;
            return (
              <label
                key={s}
                className={cx(
                  "flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border bg-white p-4",
                  size === s ? "border-green ring-2 ring-green" : "border-line",
                  unavailable && "cursor-not-allowed opacity-60",
                )}
              >
                <input
                  type="radio"
                  name="size"
                  className="sr-only"
                  disabled={unavailable || !q.data}
                  checked={size === s}
                  onChange={() => setSize(s)}
                />
                <span className="flex-1">
                  <span className="block font-bold">{t(SIZE_LABEL[s])}</span>
                  <span className="block text-sm text-muted">{t(SIZE_HINT[s])}</span>
                </span>
                <span className="font-bold">
                  {q.isPending ? (
                    <Loading>{t("loading")}</Loading>
                  ) : q.data ? (
                    money(q.data.totalMillimes)
                  ) : (
                    t("book.size.unavailable")
                  )}
                </span>
              </label>
            );
          })}
          {quotes.every((q) => q.isError) && (
            <Alert>
              {t(apiReason(quotes[0].error) === "out_of_area" ? "book.notServed" : errorMessageId(apiReason(quotes[0].error)))}
            </Alert>
          )}
        </fieldset>
      )}

      {step === "slot" && (
        <fieldset className="space-y-3">
          <legend>{title("book.step.slot")}</legend>
          <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label={t("book.day")}>
            {days.map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={d === day}
                onClick={() => {
                  setDay(d);
                  setSlot(null);
                }}
                className="shrink-0 cursor-pointer rounded-full border border-line px-3 py-2 text-sm font-bold aria-pressed:bg-green aria-pressed:text-paper"
              >
                {formatDateTime(dayAsDate(d), lang, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}
              </button>
            ))}
          </div>
          {slots.isPending ? (
            <Loading>{t("loading")}</Loading>
          ) : slots.isError ? (
            <Alert>{t(errorMessageId(apiReason(slots.error)))}</Alert>
          ) : slots.data.items.length === 0 ? (
            <Notice>{t("book.slot.none")}</Notice>
          ) : (
            slots.data.items.map((s) => {
              const full = s.remaining === 0;
              return (
                <label
                  key={s.id}
                  className={cx(
                    "flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl border bg-white p-4",
                    slot?.id === s.id ? "border-green ring-2 ring-green" : "border-line",
                    full && "cursor-not-allowed opacity-60",
                  )}
                >
                  <input
                    type="radio"
                    name="slot"
                    className="sr-only"
                    disabled={full}
                    checked={slot?.id === s.id}
                    onChange={() => setSlot(s)}
                  />
                  <span className="font-bold">
                    {time(s.startsAt)} – {time(s.endsAt)}
                  </span>
                  <span className="text-sm text-muted">
                    {full ? t("book.slot.full") : s.remaining <= 3 ? t("book.slot.fewLeft", { n: s.remaining }) : ""}
                  </span>
                </label>
              );
            })
          )}
        </fieldset>
      )}

      {step === "price" && (
        <div className="space-y-3">
          {title("book.step.price")}
          {quote ? (
            <>
              <dl className="space-y-2 rounded-xl border border-line bg-white p-4">
                <div className="flex justify-between gap-4 font-bold">
                  <dt>{t("book.price.total")}</dt>
                  <dd>{money(quote.totalMillimes)}</dd>
                </div>
              </dl>
              <p className="text-sm text-muted">{t("book.price.until", { time: time(quote.expiresAt) })}</p>
            </>
          ) : (
            <Loading>{t("loading")}</Loading>
          )}
        </div>
      )}

      {step === "cod" && (
        <fieldset className="space-y-4">
          <legend>{title("book.cod.question")}</legend>
          <div className="flex gap-2" role="group">
            <button
              type="button"
              aria-pressed={!codOn}
              onClick={() => setCodOn(false)}
              className={buttonClass(!codOn ? "primary" : "secondary")}
            >
              {t("book.cod.no")}
            </button>
            <button
              type="button"
              aria-pressed={codOn}
              onClick={() => setCodOn(true)}
              className={buttonClass(codOn ? "primary" : "secondary")}
            >
              {t("book.cod.yes")}
            </button>
          </div>
          {codOn && (
            <div className="space-y-1">
              <Label htmlFor="cod">{t("book.cod.amount")}</Label>
              <Input
                id="cod"
                dir="ltr"
                inputMode="decimal"
                autoComplete="off"
                value={codText}
                aria-invalid={codText !== "" && codError !== null}
                aria-describedby="cod-help"
                onChange={(e) => setCodText(e.target.value)}
              />
              {codText !== "" && codError && <Alert>{t(codError, { max: money(config.maxCodMillimes) })}</Alert>}
              <p id="cod-help" className="text-sm text-muted">
                {t("book.cod.help")} {t("book.cod.max", { max: money(config.maxCodMillimes) })}
              </p>
            </div>
          )}
        </fieldset>
      )}

      {step === "confirm" && from && to && size && slot && (
        <div className="space-y-4">
          {title("book.step.confirm")}
          <dl className="space-y-3 rounded-xl border border-line bg-white p-4">
            <Summary label={t("book.step.addresses")} onEdit={() => go("addresses")} edit={t("book.edit")}>
              {t("orderRoute", { from: from.label ?? place(from), to: to.label ?? place(to), arrow: lang === "ar" ? "←" : "→" })}
            </Summary>
            <Summary label={t("book.step.size")} onEdit={() => go("size")} edit={t("book.edit")}>
              {t(SIZE_LABEL[size])}
            </Summary>
            <Summary label={t("book.step.slot")} onEdit={() => go("slot")} edit={t("book.edit")}>
              {ltr(formatDateTime(new Date(slot.startsAt), lang, { dateStyle: "medium" }))},{" "}
              <span dir="ltr">
                {time(slot.startsAt)} – {time(slot.endsAt)}
              </span>
            </Summary>
            <Summary label={t("book.price.total")} onEdit={() => go("size")} edit={t("book.edit")}>
              {quote ? money(quote.totalMillimes) : "…"}
            </Summary>
            <Summary label={t("orderCod")} onEdit={() => go("cod")} edit={t("book.edit")}>
              {codOn && codMillimes ? money(codMillimes) : t("orderCodNone")}
            </Summary>
          </dl>
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} className="size-5" />
            <span>
              {t("book.terms")}{" "}
              <a href="/terms" target="_blank" rel="noopener" className="font-bold text-green underline">
                {t("book.termsLink")}
              </a>
            </span>
          </label>
          {priceChange && (
            <Alert>
              {t("book.priceChanged", {
                old: money(priceChange.old),
                new: money(priceChange.now),
                arrow: lang === "ar" ? "←" : "→",
              })}
            </Alert>
          )}
          {book.isError && !priceChange && !notice && (
            <div className="space-y-2">
              <Alert>{t(errorMessageId(apiReason(book.error)))}</Alert>
              <p className="text-sm text-muted">{t("book.offline")}</p>
            </div>
          )}
        </div>
      )}

      <div className="flex gap-3 border-t border-line pt-4">
        {idx > 0 && (
          <button type="button" onClick={() => go(STEPS[idx - 1])} className={buttonClass("secondary")}>
            {t("book.back")}
          </button>
        )}
        {step === "confirm" ? (
          <button
            type="button"
            disabled={!terms || !quote || book.isPending}
            aria-busy={book.isPending}
            onClick={() => submit()}
            className={buttonClass("primary", "flex-1")}
          >
            {book.isPending
              ? t("book.confirming")
              : priceChange
                ? t("book.confirmNewPrice")
                : book.isError
                  ? t("retry")
                  : t("book.confirm")}
          </button>
        ) : (
          <button
            type="button"
            disabled={!canNext}
            onClick={() => go(STEPS[idx + 1])}
            className={buttonClass("primary", "flex-1")}
          >
            {t("book.next")}
          </button>
        )}
      </div>
    </section>
  );
}

function Choices({
  name,
  value,
  onChange,
  items,
  label,
  notServed,
}: {
  name: string;
  value: string | null;
  onChange: (id: string) => void;
  items: Address[];
  label: (a: Address) => string;
  notServed: string;
}) {
  return (
    <div role="radiogroup" aria-labelledby={`${name}-title`} className="space-y-2">
      {items.map((a) => {
        const served = Boolean(a.zoneCode);
        return (
          <label
            key={a.id}
            className={cx(
              "flex min-h-11 cursor-pointer flex-col rounded-xl border bg-white p-4",
              value === a.id ? "border-green ring-2 ring-green" : "border-line",
              !served && "cursor-not-allowed opacity-60",
            )}
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              disabled={!served}
              checked={value === a.id}
              onChange={() => onChange(a.id)}
            />
            <span className="font-bold">
              {a.label ?? label(a)} · {a.recipientName}
            </span>
            <span className="text-sm text-muted">{served ? label(a) : notServed}</span>
          </label>
        );
      })}
    </div>
  );
}

function Summary({ label, children, onEdit, edit }: { label: string; children: ReactNode; onEdit: () => void; edit: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <dt className="text-muted">{label}</dt>
      <dd className="flex flex-1 flex-wrap items-center justify-end gap-x-3">
        <span>{children}</span>
        <button type="button" onClick={onEdit} className={buttonClass("link")}>
          {edit}
          <span className="sr-only"> {label}</span>
        </button>
      </dd>
    </div>
  );
}
