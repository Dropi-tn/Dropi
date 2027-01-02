import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import {
  getGetCashReportQueryKey,
  getGetMeQueryKey,
  getListCashOrdersQueryKey,
  getListOpsSlotsQueryKey,
  getListZonesQueryKey,
  listOpsOrders,
  useGetCashReport,
  useGetMe,
  useListCashOrders,
  useListOpsSlots,
  useListZones,
  type CashOrderDay,
  type CashReport,
  type OpsOrder,
  type OpsSlotList,
} from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, ltr } from "@workspace/i18n";
import { buttonClass, ChevronIcon, cx, Label, Loading } from "@workspace/ui";
import { ShapeView, VignetteView } from "@workspace/ui/iso/react";
import { useState, type FormEvent } from "react";
import { cityBoard } from "@workspace/ui/iso";
import { Link, useLocation } from "wouter";
import { apiReason } from "../../shared/api";
import { useLang, useOpsT } from "../../shared/i18n";
import { consoleAreas } from "../../shared/roles";
import { SearchIcon, ShieldIcon } from "../components/icons";
import {
  EmptyState,
  LoadError,
  PageHeader,
  Section,
  SectionLink,
  Skeleton,
  StatTile,
  TileError,
  TileSkeleton,
} from "../components/primitives";
import { errorText } from "../errors";
import { orderHandoff, tunisToday } from "../orders/logic";
import { readSupportSearch, supportHandoff } from "../support/logic";
import {
  cashToRecord,
  collectPages,
  MAX_ORDER_PAGES,
  ORDERS_PAGE,
  slotUsage,
  summarizeOrders,
  usagePercent,
  waitingForCourier,
  zoneLoads,
  type ZoneLoad,
} from "../today/logic";

// /ops/ — "Today": the console's start page, by role. Ops and admin see the day's
// figures (from the same list endpoints as the pages, so contacts stay masked) and the
// orders still waiting for a courier; support sees the search box first. Each figure
// loads, fails and retries on its own: one failing endpoint never blanks the page.

const REFRESH_MS = 60_000; // modest: the orders page itself refreshes every 20 s
const live = { refetchInterval: REFRESH_MS, refetchIntervalInBackground: false } as const;
/** Every order whose pickup slot starts on `date`, as far as `collectPages` goes. */
const ordersOfDay = (date: string) =>
  collectPages<OpsOrder>((cursor) => listOpsOrders({ date, limit: ORDERS_PAGE, ...(cursor ? { cursor } : {}) }));

export default function TodayPage() {
  const t = useOpsT();
  const { lang } = useLang();
  const me = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  if (!me.data) return <Loading>{t("loading")}</Loading>;
  const areas = consoleAreas(me.data);
  const date = formatDateTime(new Date(), lang, { dateStyle: "full" });

  return (
    <div className="space-y-10">
      <PageHeader title={t("today.title")} intro={areas.ops ? t("today.intro", { date }) : t("today.introSupport")} />
      {areas.support && <SupportSearch prominent={!areas.ops} />}
      {areas.ops && <OpsToday />}
    </div>
  );
}

function OpsToday() {
  const t = useOpsT();
  const { lang } = useLang();
  const date = tunisToday();
  const orders = useQuery({ queryKey: ["ops", "today", "orders", date], queryFn: () => ordersOfDay(date), ...live });
  const slots = useListOpsSlots({ date }, { query: { queryKey: getListOpsSlotsQueryKey({ date }), ...live } });
  const cashOrders = useListCashOrders({ date }, { query: { queryKey: getListCashOrdersQueryKey({ date }), ...live } });
  const report = useGetCashReport({ date }, { query: { queryKey: getGetCashReportQueryKey({ date }), ...live } });
  // Zone names in the console's language for the waiting list (review #530); the code,
  // isolated left-to-right, while the list loads or for a zone no longer listed.
  const zones = useListZones({ query: { queryKey: getListZonesQueryKey() } });
  const zoneNames = new Map((zones.data?.items ?? []).map((z) => [z.code, z.name[lang]]));
  const zoneName = (code: string) => zoneNames.get(code) ?? ltr(code);

  const summary = orders.data ? summarizeOrders(orders.data.items) : null;
  const waiting = orders.data ? waitingForCourier(orders.data.items, 5) : [];
  const time = (iso: string) => formatDateTime(new Date(iso), lang, { timeStyle: "short" });

  return (
    <>
      <Section
        id="today-orders"
        title={t("today.ordersTitle")}
        action={<SectionLink href="/orders">{t("today.allOrders")}</SectionLink>}
      >
        <p className="text-sm text-muted">{t("today.ordersNote")}</p>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
          {orders.isPending ? (
            Array.from({ length: 5 }, (_, i) => <TileSkeleton key={i} />)
          ) : !summary ? (
            <div className="col-span-2 lg:col-span-3 xl:col-span-5">
              <TileError
                label={t("today.ordersTitle")}
                message={errorText(t, orders.error)}
                onRetry={() => void orders.refetch()}
              />
            </div>
          ) : (
            <>
              <StatTile
                label={t("today.tile.waiting")}
                value={summary.waiting}
                hint={t("today.tile.waitingHint")}
                href="/orders?status=booked"
                tone={summary.waiting > 0 ? "attention" : "neutral"}
              />
              <StatTile
                label={t("today.tile.assigned")}
                value={summary.assigned}
                hint={t("today.tile.assignedHint")}
                href="/orders?status=assigned"
              />
              <StatTile label={t("today.tile.onTheRoad")} value={summary.onTheRoad} hint={t("today.tile.onTheRoadHint")} />
              <StatTile
                label={t("today.tile.failed")}
                value={summary.failed}
                hint={t("today.tile.failedHint")}
                href="/orders?status=failed_attempt"
                tone={summary.failed > 0 ? "attention" : "neutral"}
              />
              <StatTile
                label={t("today.tile.delivered")}
                value={summary.delivered}
                hint={t("today.tile.deliveredHint", { n: summary.total })}
                href="/orders?status=delivered"
              />
            </>
          )}
        </div>
        {orders.data?.truncated && (
          <p className="text-sm text-muted">{t("today.ordersTruncated", { n: ORDERS_PAGE * MAX_ORDER_PAGES })}</p>
        )}
      </Section>

      <Section id="today-zones" title={t("today.zonesTitle")}>
        <p className="text-sm text-muted">{t("today.zonesNote")}</p>
        {orders.isPending ? (
          <Skeleton className="h-56 w-full rounded-2xl" />
        ) : orders.data ? (
          <ZoneBoard loads={zoneLoads(orders.data.items)} date={date} zoneName={zoneName} />
        ) : null}
      </Section>

      <Section id="today-capacity" title={t("today.capacityTitle")}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <SlotsTile date={date} query={slots} />
          <CashTile date={date} orders={cashOrders} report={report} />
        </div>
      </Section>

      <Section
        id="today-waiting"
        title={t("today.waitingTitle")}
        action={
          summary && summary.waiting > 0 ? (
            <SectionLink href="/orders?status=booked">{t("today.assignAll")}</SectionLink>
          ) : undefined
        }
      >
        {orders.isPending ? (
          <div className="space-y-2" aria-hidden="true">
            {Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} className="h-14 w-full rounded-xl" />
            ))}
          </div>
        ) : orders.isError && !orders.data ? (
          <LoadError query={orders} message={t("today.waitingError")} />
        ) : waiting.length === 0 ? (
          <EmptyState scene={<VignetteView name="allClear" className="h-16 w-auto" />}>{t("today.waitingEmpty")}</EmptyState>
        ) : (
          <ol className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-white">
            {waiting.map((o) => (
              <li key={o.id}>
                {/* Opens this order's actions on the orders page, to assign it (#626). */}
                <Link
                  href="/orders?status=booked"
                  state={orderHandoff(o.id)}
                  className="flex min-h-11 items-center gap-3 px-4 py-3 text-ink no-underline transition hover:bg-paper-deep focus-visible:-outline-offset-2"
                >
                  <span className="grid min-w-0 flex-1 items-center gap-x-4 gap-y-0.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                    <span className="font-mono font-bold whitespace-nowrap">{ltr(o.publicCode)}</span>
                    <span className="text-sm text-muted">
                      {o.slot ? ltr(`${time(o.slot.startsAt)} – ${time(o.slot.endsAt)}`) : t("today.noSlot")}
                    </span>
                    <span className="text-sm sm:text-end">
                      {t("today.route", { from: zoneName(o.pickupZoneCode), to: zoneName(o.deliveryZoneCode) })}
                    </span>
                  </span>
                  <ChevronIcon className="size-5 shrink-0 text-muted" />
                </Link>
              </li>
            ))}
          </ol>
        )}
      </Section>
    </>
  );
}

/**
 * The city board (#669): the drawing (hidden from assistive tech) beside the list that says the
 * same thing in words and numbers, each zone linking to its orders of the day.
 */
function ZoneBoard({ loads, date, zoneName }: { loads: ZoneLoad[]; date: string; zoneName: (code: string) => string }) {
  const t = useOpsT();
  if (loads.length === 0) return <EmptyState>{t("today.zonesEmpty")}</EmptyState>;
  return (
    <div
      data-zone-board=""
      className="grid items-center gap-4 rounded-2xl border border-line bg-white p-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
    >
      <div className="overflow-hidden rounded-xl bg-paper-deep px-2 py-3">
        <ShapeView shape={cityBoard(loads, "mx-auto block h-auto max-h-44 w-full sm:max-h-64")} />
      </div>
      <ol className="divide-y divide-line text-sm">
        {loads.map((zone) => (
          <li key={zone.code} className="flex items-center justify-between gap-3 py-2">
            <Link
              href={`/orders?zone=${encodeURIComponent(zone.code)}&date=${date}`}
              className="font-bold text-green underline-offset-4 hover:underline"
            >
              {zoneName(zone.code)}
            </Link>
            <span className="flex items-center gap-2 tabular-nums">
              <span data-parcels={zone.parcels}>{t("today.zoneParcels", { n: zone.parcels })}</span>
              {zone.failed > 0 && (
                <span data-missed={zone.failed} className="rounded-full bg-coral/10 px-2 py-0.5 text-xs font-bold text-coral">
                  {t("today.zoneFailed", { n: zone.failed })}
                </span>
              )}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function SlotsTile({ date, query }: { date: string; query: UseQueryResult<OpsSlotList> }) {
  const t = useOpsT();
  const label = t("today.tile.slots");
  if (query.isPending) return <TileSkeleton />;
  if (!query.data) return <TileError label={label} message={errorText(t, query.error)} onRetry={() => void query.refetch()} />;
  const usage = slotUsage(query.data.items);
  const percent = usagePercent(usage);
  return (
    <StatTile
      label={label}
      value={percent === null ? "—" : `${percent} %`}
      hint={
        usage.slots === 0
          ? t("today.tile.slotsNone")
          : t("today.tile.slotsHint", { booked: usage.booked, capacity: usage.capacity, full: usage.full })
      }
      href={`/slots?date=${date}`}
      tone={usage.slots === 0 ? "attention" : "neutral"}
    />
  );
}

function CashTile({
  date,
  orders,
  report,
}: {
  date: string;
  orders: UseQueryResult<CashOrderDay>;
  report: UseQueryResult<CashReport>;
}) {
  const t = useOpsT();
  const { lang } = useLang();
  const label = t("today.tile.cash");
  const href = `/cash?date=${date}`;
  // The pilot cash setting is off: not an error, just nothing to do here.
  if (apiReason(orders.error) === "cash_disabled" || apiReason(report.error) === "cash_disabled") {
    return <StatTile label={label} value="—" hint={t("today.tile.cashOff")} href={href} />;
  }
  if (orders.isPending || report.isPending) return <TileSkeleton />;
  if (!orders.data || !report.data) {
    const failed = orders.isError ? orders : report;
    return (
      <TileError
        label={label}
        message={errorText(t, failed.error)}
        onRetry={() => void Promise.all([orders.refetch(), report.refetch()])}
      />
    );
  }
  const left = cashToRecord(orders.data.items);
  return (
    <StatTile
      label={label}
      value={left}
      hint={t("today.tile.cashHint", { amount: ltr(formatMillimes(report.data.totals.collectedMillimes, lang)) })}
      href={href}
      tone={left > 0 ? "attention" : "neutral"}
    />
  );
}

/** The support search box: goes to the support page with the text (in history state, not the URL). */
function SupportSearch({ prominent }: { prominent: boolean }) {
  const t = useOpsT();
  const [, navigate] = useLocation();
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!readSupportSearch(text)) {
      setInvalid(true);
      return;
    }
    navigate("/support", { state: supportHandoff(text) });
  }

  return (
    <Section
      id="today-support"
      title={t("today.supportTitle")}
      action={<SectionLink href="/support">{t("today.openSupport")}</SectionLink>}
    >
      <div className={cx("grid gap-4", prominent && "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]")}>
        <form
          onSubmit={submit}
          role="search"
          noValidate
          className={cx("space-y-3 rounded-2xl border border-line bg-white", prominent ? "p-6" : "p-4")}
        >
          <Label htmlFor="today-q">{t("support.searchLabel")}</Label>
          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              id="today-q"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setInvalid(false);
              }}
              autoComplete="off"
              dir="ltr"
              aria-describedby="today-q-hint"
              aria-invalid={invalid || undefined}
              className={cx(
                "min-h-11 min-w-0 flex-1 rounded-lg border border-line bg-white px-3 py-2 aria-invalid:border-coral",
                prominent && "text-lg",
              )}
            />
            <button type="submit" className={buttonClass("primary", "shrink-0 px-6 sm:w-auto")}>
              <SearchIcon />
              {t("support.searchButton")}
            </button>
          </div>
          <p id="today-q-hint" className={cx("text-sm", invalid ? "text-coral" : "text-muted")}>
            {invalid ? t("support.searchInvalid") : t("support.searchHint")}
          </p>
        </form>
        {prominent && (
          <aside className="flex gap-3 self-start rounded-2xl border border-line bg-paper-deep/60 p-5 text-sm">
            <ShieldIcon className="mt-0.5 text-green" />
            <div className="space-y-2">
              <h3 className="font-bold">{t("today.privacyTitle")}</h3>
              <p className="text-muted">{t("today.privacyText")}</p>
            </div>
          </aside>
        )}
      </div>
    </Section>
  );
}
