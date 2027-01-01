import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import {
  ApiRequestError,
  createOrder,
  createQuote,
  getGetConfigQueryKey,
  getGetMeQueryKey,
  getGetOrdersSummaryQueryKey,
  getListAddressesQueryKey,
  getListSlotsQueryKey,
  getGetOrderQueryKey,
  getListZonesQueryKey,
  useGetMe,
  useGetOrder,
  useListAddresses,
  useListZones,
  type Address,
  type OrderPayer,
  type ParcelSize,
  type Quote,
  type Slot,
  type WeightBracket,
} from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, formatPhone, ltr, nationalDigits } from "@workspace/i18n";
import {
  Alert,
  buttonClass,
  CloseIcon,
  cx,
  Hint,
  Input,
  inputClass,
  Label,
  Loading,
  navIconClass,
  Notice,
  PageTitle,
} from "@workspace/ui";
import { BackLink } from "../components/BackLink";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Redirect, useLocation, useRoute } from "wouter";
import { apiReason } from "../../shared/api";
import { useClientConfigQuery } from "../../shared/config";
import { useLang, useT } from "../../shared/i18n";
import { revealTo, trackTaps } from "../../shared/reveal";
import { NameSection } from "../account/NameSection";
import { AddressForm } from "../addresses/AddressFormPage";
import { LIST_PARAMS, sendHome } from "../addresses/AddressesPage";
import { GOVERNORATES, governorateMessage } from "../addresses/governorates";
import { SlotPicker } from "../components/SlotPicker";
import { errorMessageId, WEIGHT_LABEL, type MessageId } from "../messages";
import { ORDERS_QUERY_KEY } from "../orders/list";
import { LoadError } from "../components/LoadError";
import { PrivacyLink } from "../components/PrivacyLink";
import { readAgain } from "./again";
import {
  allSizesNotServedMessage,
  amountsFor,
  createKeyRing,
  defaultPickup,
  parseDinars,
  quoteStale,
  reachableStep,
  stepOf,
  STEPS,
  tunisDays,
  type Step,
} from "./logic";
import {
  EMPTY_RECIPIENT,
  recipientServerErrors,
  recipientOf,
  toDropoff,
  validateRecipient,
  withGovernorate,
  withoutServerError,
  zonesFor,
  type RecipientErrors,
  type RecipientField,
  type RecipientValues,
} from "./recipient";
import { VignetteView } from "@workspace/ui/iso/react";
import type { Vignette } from "@workspace/ui/iso";

/** The scene beside the title at each step (#664). Decorative: the step heading says where you are. */
const STEP_SCENE: Record<Step, Vignette> = {
  addresses: "houses",
  size: "parcels",
  slot: "clock",
  payer: "cash",
  confirm: "home",
};

// Booking flow (#151), following docs/ux/booking-flow.md: addresses -> size and
// weight (#467) -> slot -> who pays -> confirm. Prices, capacity and the COD cap are the
// server's; every refusal of POST /v1/orders maps to a state here (spec "States").
// The pickup is one of the sender's own addresses; the recipient is typed for this
// order and never saved to the address book (#463, ADR 0025). The sender must say who
// pays the delivery (no default); amounts are shown as one total per person (#465).
// Each step has its own route, /app/book/<step> (#502), so the browser and Android back
// buttons go one step back. The draft is this component's state only: never in the URL,
// browser storage or analytics (it holds the recipient's name, phone and address).

const SIZES: ParcelSize[] = ["small", "medium", "large"];
const SIZE_LABEL: Record<ParcelSize, MessageId> = { small: "orderSizeSmall", medium: "orderSizeMedium", large: "orderSizeLarge" };
const SIZE_HINT: Record<ParcelSize, MessageId> = {
  small: "book.size.smallHint",
  medium: "book.size.mediumHint",
  large: "book.size.largeHint",
};
// The size limits (#198, decided 2026-12-30), shown under the familiar object (#508). Each
// familiar object fits its own limit only (a cabin suitcase, about 55 × 40 × 20 cm, is `large`).
const SIZE_DIMS: Record<ParcelSize, string> = { small: "30 × 20 × 10", medium: "40 × 30 × 20", large: "60 × 40 × 40" };
// Weight brackets (#466): the price depends on size, weight and route. Over 20 kg is
// a choice too, so the sender learns it is not accepted instead of guessing a bracket.
const WEIGHTS: WeightBracket[] = ["w2", "w5", "w10", "w20"];
type WeightChoice = WeightBracket | "over";
const STEP_LABEL: Record<Step, MessageId> = {
  addresses: "book.step.addresses",
  // The progress bar names the whole step; the size cards keep "What size?" (#467 review).
  size: "book.step.weightAndSize",
  slot: "book.step.slot",
  payer: "book.step.payment",
  confirm: "book.step.confirm",
};

const PAYERS: OrderPayer[] = ["sender", "recipient"];
const PAYER_LABEL: Record<OrderPayer, MessageId> = { sender: "book.payer.sender", recipient: "book.payer.recipient" };
const PAYER_HINT: Record<OrderPayer, MessageId> = { sender: "book.payer.senderHint", recipient: "book.payer.recipientHint" };

export function BookPage() {
  const t = useT();
  const { lang } = useLang();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const config = useClientConfigQuery().data!; // BookingGate waits for it
  const addresses = useListAddresses(LIST_PARAMS, { query: { queryKey: getListAddressesQueryKey(LIST_PARAMS) } });
  // The courier asks for the sender by name (#496): asked once, here, if the account has none.
  const me = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const needsName = me.data !== undefined && !me.data.name;

  const [, params] = useRoute<{ step: string }>("/book/:step");
  const urlStep = stepOf(params?.step);
  const step: Step = urlStep ?? "addresses";
  const [fromId, setFromId] = useState<string | null>(null);
  // Adding a pickup address inline keeps the booking (recipient and all) as it is (#491).
  const [addingAddress, setAddingAddress] = useState(false);
  const addAddressButton = useRef<HTMLButtonElement>(null);
  const closeAddAddress = () => {
    setAddingAddress(false);
    requestAnimationFrame(() => addAddressButton.current?.focus());
  };
  const [recipient, setRecipient] = useState<RecipientValues>(EMPTY_RECIPIENT);
  const [showRecipientErrors, setShowRecipientErrors] = useState(false);
  const [serverRecipientErrors, setServerRecipientErrors] = useState<RecipientErrors>({});
  const zones = useListZones({ query: { queryKey: getListZonesQueryKey() } });
  // "Send again" from a finished order (#622): its recipient fills the empty form, once.
  const [againId] = useState(() => readAgain(window.history.state));
  const againOrder = useGetOrder(againId ?? "", {
    query: { queryKey: getGetOrderQueryKey(againId ?? ""), enabled: againId !== null },
  });
  const [filledFrom, setFilledFrom] = useState<string | null>(null); // that order's code
  const againDone = useRef(false);
  useEffect(() => {
    if (againDone.current || !againOrder.data || !zones.data) return;
    againDone.current = true;
    if (Object.values(recipient).some((v) => v.trim())) return; // never over what was typed meanwhile
    setRecipient(recipientOf(againOrder.data, zones.data.items));
    setFilledFrom(againOrder.data.publicCode);
  }, [againOrder.data, zones.data, recipient]);
  const [pickedSize, setSize] = useState<ParcelSize | null>(null);
  const [weight, setWeight] = useState<WeightChoice | null>(null);
  const bracket = weight === null || weight === "over" ? null : weight;
  const [day, setDay] = useState(() => tunisDays(new Date())[0]);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [payer, setPayer] = useState<OrderPayer | null>(null); // required, no default (ADR 0025)
  const [codOn, setCodOn] = useState(false);
  const [codText, setCodText] = useState("");
  const [terms, setTerms] = useState(false);
  // A notice belongs to the step it was shown on; going to another step clears it.
  const [notice, setNotice] = useState<{ step: Step; id: MessageId } | null>(null);
  const [priceChange, setPriceChange] = useState<{ old: number; now: number } | null>(null);
  const keyFor = useRef(createKeyRing()).current;
  // A double tap lands before React re-renders with isPending: this ref blocks the second one.
  const inFlight = useRef(false);
  const retried = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => heading.current?.focus(), [step]);
  useEffect(trackTaps, []); // where the circle reveal starts once booked (#651)

  const list = addresses.data?.items ?? [];
  const from = list.find((a) => a.id === fromId) ?? null;
  // Start from the sender's own address (#562); choosing another stays one tap away.
  const ownPickup = defaultPickup(list);
  useEffect(() => {
    if (fromId === null && ownPickup !== null) setFromId(ownPickup);
  }, [fromId, ownPickup]);
  const recipientErrors = validateRecipient(recipient);
  const recipientReady = Object.keys(recipientErrors).length === 0;
  const toZone = recipient.zoneCode;

  // One quote per size for the chosen weight, so the size cards show their price
  // (spec principle 3) and change with the weight.
  const quoteKey = (s: ParcelSize) => ["book", "quote", fromId, toZone, s, bracket] as const;
  const quotes = useQueries({
    queries: SIZES.map((s) => ({
      queryKey: quoteKey(s),
      queryFn: () => createQuote({ pickupAddressId: fromId!, deliveryZoneCode: toZone, size: s, weightBracket: bracket! }),
      enabled: Boolean(from && recipientReady && bracket && step !== "addresses"),
      staleTime: Infinity,
      retry: false,
    })),
  });
  const quoteOf = (s: ParcelSize | null): Quote | undefined => (s ? quotes[SIZES.indexOf(s)]?.data : undefined);
  // A size with no price for the chosen weight isn't a choice any more: its card is unchecked (#467).
  const pickedQuote = quotes[SIZES.indexOf(pickedSize ?? "small")];
  const size = pickedSize && pickedQuote.isError && !pickedQuote.data ? null : pickedSize;
  const quote = quoteOf(size);
  const requote = (s: ParcelSize) =>
    queryClient.fetchQuery({
      queryKey: quoteKey(s),
      queryFn: () => createQuote({ pickupAddressId: fromId!, deliveryZoneCode: toZone, size: s, weightBracket: bracket! }),
      staleTime: 0,
    });

  // A quote close to expiry is renewed before it is shown or used (one request at a time).
  const renewing = useRef(false);
  useEffect(() => {
    if (!size || !quote || renewing.current || (step !== "payer" && step !== "confirm") || !quoteStale(quote.expiresAt)) return;
    renewing.current = true;
    void requote(size).finally(() => {
      renewing.current = false;
    });
  });

  const slotParams = { zone: from?.zoneCode ?? "", date: day };

  const codMillimes = codOn ? parseDinars(codText) : 0;
  const codError: MessageId | null = !codOn
    ? null
    : codMillimes === null
      ? "book.value.invalid"
      : codMillimes > config.maxCodMillimes
        ? "book.value.tooHigh"
        : null;
  const amounts = payer && quote && !codError ? amountsFor(payer, quote.totalMillimes, codMillimes ?? 0) : null;

  const book = useMutation({
    mutationFn: (body: Parameters<typeof createOrder>[0]) => createOrder(body, { headers: { "Idempotency-Key": keyFor(body) } }),
    onSettled: () => {
      inFlight.current = false;
    },
    onSuccess: async (order) => {
      await queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: getGetOrdersSummaryQueryKey() });
      // Booked: the order grows as a circle from the Confirm button (#651).
      revealTo(() => navigate(`/orders/${order.id}?booked=1`));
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
        setNotice({ step: "confirm", id: "book.termsChanged" });
      } else if (reason === "cod_too_high") {
        go("payer", "book.value.tooHigh");
      } else if (reason === "out_of_area") {
        go("addresses", "book.notServed");
      } else if (reason === "validation_failed") {
        const invalid =
          err instanceof ApiRequestError ? (err.data as { details?: { invalid?: unknown } } | null)?.details?.invalid : undefined;
        const fields = recipientServerErrors(invalid);
        // A zone/governorate refusal means the zone list shown may be out of date (#490).
        if (fields.governorate) void queryClient.invalidateQueries({ queryKey: getListZonesQueryKey() });
        if (Object.keys(fields).length) {
          setServerRecipientErrors(fields);
          setShowRecipientErrors(true);
          go("addresses");
        }
      }
    },
  });

  // Whatever moves between steps (buttons, browser Back and Forward): what was about this step goes.
  useEffect(() => {
    setNotice((n) => (n?.step === step ? n : null));
    setPriceChange(null);
    book.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on a step change only; book.reset is stable
  }, [step]);

  /** Forward, or to a step to edit: a new history entry, so Back returns here. Its state is a step id, never the draft. */
  function go(next: Step, message: MessageId | null = null) {
    setNotice(message && { step: next, id: message });
    navigate(`/book/${next}`, { state: { bookFrom: step } });
  }
  /** "Retour" does what the browser's Back does when the entry before is the previous step. */
  function back(prev: Step) {
    if ((window.history.state as { bookFrom?: unknown } | null)?.bookFrom === prev) window.history.back();
    else navigate(`/book/${prev}`, { replace: true });
  }
  function submit(q: Quote | undefined = quote) {
    if (!q || !slot || !from || !recipientReady || !payer || codError || inFlight.current) return;
    inFlight.current = true;
    setPriceChange(null);
    book.mutate({
      quoteId: q.id,
      pickupAddressId: from.id,
      dropoff: toDropoff(recipient),
      slotId: slot.id,
      termsVersion: config.termsVersion,
      payer,
      ...(codOn && codMillimes ? { codMillimes } : {}),
    });
  }

  if (addresses.error && sendHome(addresses.error)) return <Redirect to="/" replace />;
  if (apiReason(book.error) === "booking_disabled") {
    return (
      <section className="space-y-4">
        <BackLink href="/">{t("backHome")}</BackLink>
        <PageTitle>{t("book.closed")}</PageTitle>
      </section>
    );
  }

  // A reload or a link to a later step lands on the first step whose data is missing (#502).
  const target = reachableStep(urlStep, {
    addresses: Boolean(from) && recipientReady && !addingAddress && !needsName,
    // The weight can change after the size was chosen: without a price, Forward stops here (#467).
    size: Boolean(size && bracket && quote),
    slot: Boolean(slot),
    payer: Boolean(payer) && !codError,
  });
  if (target !== urlStep) return <Redirect to={`/book/${target}`} replace />;

  const idx = STEPS.indexOf(step);
  const canNext =
    // Not while the inline address form is open: its input would be lost silently (#491 review).
    (step === "addresses" && Boolean(from) && !addingAddress && !needsName) ||
    (step === "size" && Boolean(bracket && quote)) ||
    (step === "slot" && Boolean(slot)) ||
    (step === "payer" && Boolean(amounts));
  const title = (id: MessageId) => (
    <h2 ref={heading} tabIndex={-1} className="text-xl font-bold outline-none">
      {t(id)}
    </h2>
  );
  const placeOf = (area: string | null, governorate: string) => {
    const gov = governorateMessage(governorate);
    return [area?.trim(), gov ? t(gov) : governorate].filter(Boolean).join(t("listSeparator"));
  };
  const place = (a: Address) => placeOf(a.area, a.governorate);
  const money = (m: number) => ltr(formatMillimes(m, lang));
  const time = (iso: string) => ltr(formatDateTime(new Date(iso), lang, { timeStyle: "short" }));

  return (
    <section className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        {/* Each step has its scene (#664), replayed when the step changes. */}
        <PageTitle scene={<VignetteView key={step} name={STEP_SCENE[step]} />}>{t("book.cta")}</PageTitle>
        {/* The way out of the flow, with the tab bar hidden here (#564). */}
        <Link href="/" aria-label={t("book.leave")} className="group mt-1 rounded-full">
          <span className={navIconClass}>
            <CloseIcon className="size-5" />
          </span>
        </Link>
      </div>
      <div className="space-y-2">
        {/* Seen, not read twice: the list below announces the same with each step's name. */}
        <p aria-hidden="true" className="text-sm font-bold text-muted">
          {t("book.progress", { n: idx + 1, total: STEPS.length })}
        </p>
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
      </div>
      {notice?.step === step && <Alert>{t(notice.id, { max: money(config.maxCodMillimes) })}</Alert>}

      {step === "addresses" && (
        <div className="space-y-4">
          {needsName && (
            <div className="space-y-2">
              <Notice>{t("book.needName")}</Notice>
              <NameSection saved={null} compact />
            </div>
          )}
          <div id="from-title">{title("book.from")}</div>
          {addresses.isPending ? (
            <Loading>{t("loading")}</Loading>
          ) : addresses.isError ? (
            <LoadError error={addresses.error} onRetry={addresses.refetch} />
          ) : list.length === 0 ? (
            <Notice>{t("book.needAddress")}</Notice>
          ) : (
            <Choices name="from" value={fromId} onChange={setFromId} items={list} label={place} notServed={t("book.notServed")} />
          )}
          {addingAddress ? (
            <div className="rounded-xl border border-line bg-white p-4">
              <AddressForm
                inline={{
                  onSaved: (saved) => {
                    closeAddAddress();
                    // Selected at once when Dropi serves its zone; otherwise its card shows why not.
                    if (saved.zoneCode) setFromId(saved.id);
                  },
                  onCancel: closeAddAddress,
                }}
              />
            </div>
          ) : (
            <button ref={addAddressButton} type="button" onClick={() => setAddingAddress(true)} className={buttonClass("link")}>
              {t("book.newAddress")}
            </button>
          )}
          <h3 id="to-title" className="pt-2 text-xl font-bold">
            {t("book.to")}
          </h3>
          {filledFrom && <Notice>{t("book.again.filled", { code: ltr(filledFrom) })}</Notice>}
          {againOrder.isError && <Alert>{t("book.again.failed")}</Alert>}
          <RecipientFields
            values={recipient}
            errors={showRecipientErrors ? { ...recipientErrors, ...serverRecipientErrors } : {}}
            zones={zones.data?.items ?? []}
            zonesStatus={
              zones.isPending ? (
                <Loading>{t("loading")}</Loading>
              ) : zones.isError ? (
                <LoadError error={zones.error} onRetry={zones.refetch} />
              ) : null
            }
            onChange={(field, value) => {
              setServerRecipientErrors((errors) => withoutServerError(errors, field));
              setRecipient((r) =>
                field === "governorate" ? withGovernorate(r, value, zones.data?.items ?? []) : { ...r, [field]: value },
              );
            }}
          />
        </div>
      )}

      {step === "size" && (
        <div className="space-y-6">
          <fieldset className="space-y-3" aria-describedby="weight-hint">
            <legend>{title("book.weight.legend")}</legend>
            <p id="weight-hint" className="text-sm text-muted">
              {t("book.weight.hint")}
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {[...WEIGHTS, "over" as const].map((w) => (
                <label
                  key={w}
                  className={cx(
                    "flex min-h-11 cursor-pointer items-center justify-center rounded-xl border bg-white px-3 py-2 text-center font-bold has-focus-visible:outline-2 has-focus-visible:outline-green",
                    weight === w ? "border-green ring-2 ring-green" : "border-line",
                  )}
                >
                  <input type="radio" name="weight" className="sr-only" checked={weight === w} onChange={() => setWeight(w)} />
                  {t(w === "over" ? "book.weight.over" : WEIGHT_LABEL[w])}
                </label>
              ))}
            </div>
            {weight === "over" && <Alert>{t("book.weight.overNotice")}</Alert>}
          </fieldset>
          <fieldset className="space-y-3">
            <legend>
              <h3 className="text-xl font-bold">{t("book.step.size")}</h3>
            </legend>
            {!bracket ? (
              weight === null && <Notice>{t("book.weight.first")}</Notice>
            ) : (
              <>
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
                      <span className="min-w-0 flex-1">
                        <span className="block font-bold">{t(SIZE_LABEL[s])}</span>
                        <span className="block text-sm text-muted">{t(SIZE_HINT[s])}</span>
                        <span className="block text-xs text-muted">{t("book.size.dims", { dims: ltr(SIZE_DIMS[s]) })}</span>
                        {/* Under the description, not beside it: a narrow card keeps the description readable (#614). */}
                        {unavailable && <span className="mt-1 block text-sm font-bold">{t("book.size.unavailable")}</span>}
                      </span>
                      {!unavailable && (
                        <span className="shrink-0 font-bold">
                          {q.isPending ? <Loading>{t("loading")}</Loading> : q.data ? money(q.data.totalMillimes) : null}
                        </span>
                      )}
                    </label>
                  );
                })}
                {quotes.every((q) => q.isError) && (
                  <Alert>
                    {t(
                      apiReason(quotes[0].error) === "out_of_area"
                        ? allSizesNotServedMessage(bracket)
                        : errorMessageId(apiReason(quotes[0].error)),
                    )}
                  </Alert>
                )}
              </>
            )}
          </fieldset>
        </div>
      )}

      {step === "slot" && (
        <fieldset className="space-y-3">
          <legend>{title("book.step.slot")}</legend>
          <SlotPicker zone={slotParams.zone} day={day} onDayChange={setDay} value={slot} onChange={setSlot} />
        </fieldset>
      )}

      {step === "payer" && (
        <div className="space-y-4">
          {title("book.step.payer")}
          {quote ? (
            <p className="flex justify-between gap-4 font-bold">
              <span>{t("book.price.delivery")}</span>
              <span>{money(quote.totalMillimes)}</span>
            </p>
          ) : (
            <Loading>{t("loading")}</Loading>
          )}
          <p id="payer-same" className="text-sm text-muted">
            {t("book.payer.samePrice")}
          </p>
          <div role="radiogroup" aria-label={t("book.step.payer")} aria-describedby="payer-same" className="space-y-2">
            {PAYERS.map((p) => (
              <label
                key={p}
                className={cx(
                  "flex min-h-11 cursor-pointer flex-col rounded-xl border bg-white p-4",
                  payer === p ? "border-green ring-2 ring-green" : "border-line",
                )}
              >
                <input type="radio" name="payer" className="sr-only" checked={payer === p} onChange={() => setPayer(p)} />
                <span className="font-bold">{t(PAYER_LABEL[p])}</span>
                <span className="text-sm text-muted">{t(PAYER_HINT[p])}</span>
              </label>
            ))}
          </div>
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" checked={codOn} onChange={(e) => setCodOn(e.target.checked)} className="size-5" />
            <span>{t("book.value.on")}</span>
          </label>
          {codOn && (
            <div className="space-y-1">
              <Label htmlFor="cod">{t("book.value.amount")}</Label>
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
                {t("book.value.help")} {t("book.value.max", { max: money(config.maxCodMillimes) })}
              </p>
            </div>
          )}
          <div aria-live="polite">{amounts && <Amounts amounts={amounts} money={money} />}</div>
        </div>
      )}

      {step === "confirm" && from && recipientReady && size && slot && payer && (
        <div className="space-y-4">
          {title("book.step.confirm")}
          <dl className="space-y-3 rounded-xl border border-line bg-white p-4">
            <Summary label={t("book.step.addresses")} onEdit={() => go("addresses")} edit={t("book.edit")}>
              {t("orderRoute", {
                from: from.label ?? place(from),
                to: placeOf(recipient.area, recipient.governorate),
                arrow: lang === "ar" ? "←" : "→",
              })}
            </Summary>
            <Summary label={t("book.recipient.summary")} onEdit={() => go("addresses")} edit={t("book.edit")}>
              <span className="block">
                {recipient.name.trim()} ·{" "}
                <span className="whitespace-nowrap">
                  {ltr(formatPhone(nationalDigits(recipient.phone) ?? recipient.phone.trim()))}
                </span>
              </span>
              <span className="block text-muted">{recipient.landmark.trim()}</span>
            </Summary>
            <Summary label={t("book.step.size")} onEdit={() => go("size")} edit={t("book.edit")}>
              {t(SIZE_LABEL[size])}
            </Summary>
            {bracket && (
              <Summary label={t("orderWeight")} onEdit={() => go("size")} edit={t("book.edit")}>
                {t(WEIGHT_LABEL[bracket])}
              </Summary>
            )}
            <Summary label={t("book.step.slot")} onEdit={() => go("slot")} edit={t("book.edit")}>
              {ltr(formatDateTime(new Date(slot.startsAt), lang, { dateStyle: "medium" }))}
              {t("listSeparator")}
              <span dir="ltr">
                {time(slot.startsAt)} – {time(slot.endsAt)}
              </span>
            </Summary>
            <Summary label={t("book.step.payer")} onEdit={() => go("payer")} edit={t("book.edit")}>
              {t(PAYER_LABEL[payer])}
            </Summary>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">{t("book.price.delivery")}</dt>
              <dd>{quote ? money(quote.totalMillimes) : "…"}</dd>
            </div>
          </dl>
          {amounts && <Amounts amounts={amounts} money={money} />}
          {quote && <p className="text-sm text-muted">{t("book.price.until", { time: time(quote.expiresAt) })}</p>}
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} className="size-5" />
            <span>
              {t("book.terms")}{" "}
              <a href="/terms" target="_blank" rel="noopener" className="font-bold text-green underline">
                {t("book.termsLink")}
              </a>
            </span>
          </label>
          <p>
            <PrivacyLink />
          </p>
          {priceChange && (
            <Alert>
              {t("book.priceChanged", {
                old: money(priceChange.old),
                new: money(priceChange.now),
                arrow: lang === "ar" ? "←" : "→",
              })}
            </Alert>
          )}
          {book.isError && !priceChange && notice?.step !== step && (
            <div className="space-y-2">
              <Alert>{t(errorMessageId(apiReason(book.error)))}</Alert>
              <p className="text-sm text-muted">{t("book.offline")}</p>
            </div>
          )}
        </div>
      )}

      <div className="flex gap-3 border-t border-line pt-4">
        {idx > 0 && (
          // Back takes its own width, the main action the rest: with `w-full` on both, Back won the
          // flex row and squeezed Confirm onto two lines (#572).
          <button type="button" onClick={() => back(STEPS[idx - 1])} className={buttonClass("secondary", "w-auto shrink-0 px-6")}>
            {t("book.back")}
          </button>
        )}
        {step === "confirm" ? (
          <button
            type="button"
            disabled={!terms || !quote || book.isPending}
            aria-busy={book.isPending}
            onClick={() => submit()}
            className={buttonClass("primary", "min-w-0 flex-1 text-center")}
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
            onClick={() => {
              // The recipient form shows its errors on the first try, then focuses the first one.
              if (step === "addresses" && (!recipientReady || Object.values(serverRecipientErrors).some(Boolean))) {
                setShowRecipientErrors(true);
                const first = (Object.keys(EMPTY_RECIPIENT) as RecipientField[]).find(
                  (f) => recipientErrors[f] || serverRecipientErrors[f],
                );
                if (first) document.getElementById(`recipient-${first}`)?.focus();
                return;
              }
              go(STEPS[idx + 1]);
            }}
            className={buttonClass("primary", "min-w-0 flex-1 text-center")}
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
            <span className="font-bold">{a.label ?? label(a)}</span>
            <span className="text-sm text-muted">{served ? label(a) : notServed}</span>
          </label>
        );
      })}
    </div>
  );
}

/** Who pays what, one amount per person: the recipient's is never split (ADR 0025). */
function Amounts({ amounts, money }: { amounts: { sender: number; recipient: number }; money: (millimes: number) => string }) {
  const t = useT();
  return (
    <dl className="space-y-2 rounded-xl border border-line bg-white p-4">
      {amounts.sender > 0 && (
        <div className="flex items-baseline justify-between gap-4">
          <dt>{t("book.pay.sender")}</dt>
          <dd className="shrink-0 text-lg font-bold">{money(amounts.sender)}</dd>
        </div>
      )}
      <div className="flex items-baseline justify-between gap-4">
        <dt>{t("book.pay.recipient")}</dt>
        <dd className="shrink-0 text-lg font-bold">{amounts.recipient > 0 ? money(amounts.recipient) : t("book.pay.nothing")}</dd>
      </div>
    </dl>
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

/** The recipient typed for this booking (#463): never saved to the sender's addresses. */
function RecipientFields({
  values,
  errors,
  zones,
  zonesStatus,
  onChange,
}: {
  values: RecipientValues;
  errors: RecipientErrors;
  zones: { code: string; name: Record<"fr" | "ar" | "en", string>; governorates: string[] }[];
  /** Shown instead of the zone list while it loads or after it failed. */
  zonesStatus: ReactNode;
  onChange: (field: RecipientField, value: string) => void;
}) {
  const t = useT();
  const { lang } = useLang();
  const described = (field: RecipientField, hint?: boolean) =>
    [hint && `recipient-${field}-hint`, errors[field] && `recipient-${field}-error`].filter(Boolean).join(" ") || undefined;
  const error = (field: RecipientField) =>
    errors[field] ? (
      <p id={`recipient-${field}-error`} className="text-sm text-coral">
        {t(errors[field]!)}
      </p>
    ) : null;
  // A separate autofill section, so the browser never fills in the sender's own details.
  const autofill: Partial<Record<RecipientField, string>> = {
    name: "section-recipient name",
    phone: "section-recipient tel-national",
    street: "section-recipient address-line1",
    governorate: "section-recipient address-level1",
  };
  const text = (field: RecipientField, label: MessageId, opts: { hint?: MessageId; tel?: boolean; multiline?: boolean } = {}) => {
    const common = {
      id: `recipient-${field}`,
      value: values[field],
      "aria-invalid": errors[field] ? true : undefined,
      "aria-describedby": described(field, Boolean(opts.hint)),
      className: inputClass,
    };
    return (
      <div className="space-y-2">
        <Label htmlFor={`recipient-${field}`}>{t(label)}</Label>
        {opts.hint && <Hint id={`recipient-${field}-hint`}>{t(opts.hint)}</Hint>}
        {opts.multiline ? (
          <textarea rows={2} autoComplete="off" {...common} onChange={(e) => onChange(field, e.target.value)} />
        ) : (
          <input
            type={opts.tel ? "tel" : "text"}
            inputMode={opts.tel ? "tel" : undefined}
            dir={opts.tel ? "ltr" : undefined}
            autoComplete={autofill[field] ?? "off"}
            {...common}
            onChange={(e) => onChange(field, e.target.value)}
          />
        )}
        {error(field)}
      </div>
    );
  };
  return (
    <div className="space-y-4">
      <Notice>{t("book.recipient.notSaved")}</Notice>
      {text("name", "book.recipient.name")}
      {text("phone", "book.recipient.phone", { hint: "phoneHint", tel: true })}
      <div className="space-y-2">
        <Label htmlFor="recipient-governorate">{t("addressGovernorate")}</Label>
        <select
          id="recipient-governorate"
          autoComplete={autofill.governorate}
          value={values.governorate}
          aria-invalid={errors.governorate ? true : undefined}
          aria-describedby={described("governorate")}
          className={inputClass}
          onChange={(e) => onChange("governorate", e.target.value)}
        >
          <option value="">{t("addressGovernoratePick")}</option>
          {GOVERNORATES.map(([key, name]) => (
            <option key={key} value={name}>
              {t(`gov.${key}` as MessageId)}
            </option>
          ))}
        </select>
        {error("governorate")}
      </div>
      {text("delegation", "addressDelegation")}
      {text("area", "addressArea")}
      {text("street", "addressStreet")}
      {text("landmark", "addressLandmark", { hint: "addressLandmarkHint", multiline: true })}
      <div className="space-y-2">
        <Label htmlFor="recipient-zoneCode">{t("addressZone")}</Label>
        <Hint id="recipient-zoneCode-hint">{t("book.recipient.zoneHint")}</Hint>
        {zonesStatus}
        <select
          id="recipient-zoneCode"
          value={values.zoneCode}
          aria-invalid={errors.zoneCode ? true : undefined}
          aria-describedby={described("zoneCode", true)}
          className={inputClass}
          onChange={(e) => onChange("zoneCode", e.target.value)}
        >
          <option value="">{t("book.recipient.zonePick")}</option>
          {zonesFor(zones, values.governorate).map((z) => (
            <option key={z.code} value={z.code}>
              {z.name[lang]}
            </option>
          ))}
        </select>
        {error("zoneCode")}
      </div>
    </div>
  );
}
