import { useQuery } from "@tanstack/react-query";
import {
  getListOpsCouriersQueryKey,
  getListZonesQueryKey,
  listOpsOrders,
  useListOpsCouriers,
  useListZones,
  type ListOpsOrdersParams,
  type OpsOrder,
  type OrderPayer,
  type OrderStatus,
} from "@workspace/api-client-react";
import { formatDateTime, formatMillimes, isolate, ltr } from "@workspace/i18n";
import { Alert, buttonClass, cx, Label, Loading, PageTitle } from "@workspace/ui";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useLang, useOpsT } from "../../shared/i18n";
import { errorText } from "../errors";
import { OrderActionsDialog } from "../orders/OrderActionsDialog";
import { OrderStatusBadge, STATUS_LABEL } from "../orders/StatusBadge";
import {
  mergeOrders,
  orderByCodePath,
  readOrderCode,
  readOrderHandoff,
  sortOrders,
  stillMatches,
  tunisToday,
  type SortDir,
  type SortKey,
} from "../orders/logic";
import { SIZE_LABEL, WEIGHT_LABEL } from "./PriceTableEditor";

// /ops/orders (#159): every order of a day, filterable, refreshed live without
// reordering, with assign and status actions (#158) in a dialog. Contacts are masked
// by the API (#156); full details only through the audited contact reveal.

const PAGE = 100;
// `relative`: the sr-only texts in the table are absolutely positioned; without it they
// escape the scroll box and the whole page scrolls sideways on phones.
const TABLE_BOX = "relative overflow-x-auto rounded-xl border border-line bg-white";
const LIVE_MS = 20_000; // the issue asks for 15-30 s
const STATUSES: readonly OrderStatus[] = [
  "booked",
  "assigned",
  "picked_up",
  "in_transit",
  "failed_attempt",
  "delivered",
  "returned",
  "cancelled",
];

const PAYERS: readonly OrderPayer[] = ["sender", "recipient"];

/**
 * Filters live in the URL, so a view can be shared and survives a reload. `?code=` shows that
 * one order whatever its day or status (#636): the other filters don't apply to it.
 */
function useFilters() {
  const search = new URLSearchParams(useSearch());
  const [, navigate] = useLocation();
  const status = search.get("status");
  const payer = search.get("payer");
  const code = readOrderCode(search.get("code") ?? "");
  const dayFilters: ListOpsOrdersParams = {
    date: search.get("date") ?? tunisToday(),
    ...(status && (STATUSES as readonly string[]).includes(status) ? { status: status as OrderStatus } : {}),
    ...(payer && (PAYERS as readonly string[]).includes(payer) ? { payer: payer as OrderPayer } : {}),
    ...(search.get("zone") ? { zone: search.get("zone")! } : {}),
  };
  const set = (key: "status" | "zone" | "payer" | "date", value: string) => {
    const next = new URLSearchParams(search);
    if (value) next.set(key, value);
    else next.delete(key);
    navigate(`/orders${next.size ? `?${next}` : ""}`, { replace: true });
  };
  return { filters: code ? { code } : dayFilters, code, set };
}

export default function OrdersPage() {
  const t = useOpsT();
  const { lang } = useLang();
  const { filters, code, set } = useFilters();
  const key = JSON.stringify(filters);
  const zones = useListZones({ query: { queryKey: getListZonesQueryKey(), staleTime: 10 * 60_000 } });
  const couriers = useListOpsCouriers({ query: { queryKey: getListOpsCouriersQueryKey(), staleTime: 60_000 } });
  const courierName = useMemo(() => new Map((couriers.data?.items ?? []).map((c) => [c.id, c.name])), [couriers.data]);

  const first = useQuery({
    queryKey: ["ops", "orders", key],
    queryFn: () => listOpsOrders({ ...filters, limit: PAGE }),
    refetchOnWindowFocus: false,
  });

  // The rows on screen: set from the first page, then only merged into (no reordering).
  const [rows, setRows] = useState<OpsOrder[]>([]);
  const [changed, setChanged] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const asOf = useRef<string | null>(null);
  useEffect(() => {
    if (!first.data) return;
    setRows(first.data.items);
    setChanged(new Set());
    setCursor(first.data.nextCursor);
    asOf.current = first.data.asOf;
    setUpdatedAt(new Date());
  }, [first.data]);

  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir } | null>(null);
  const [live, setLive] = useState(true);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const refreshing = useRef(false);

  /**
   * Orders changed since the last refresh (every page of them), merged in place. Asked without
   * the status and day filters, so a row that no longer matches them is updated too (#632).
   */
  const refresh = useCallback(async () => {
    if (refreshing.current || !asOf.current) return;
    refreshing.current = true;
    const { status, date, ...lasting } = filters;
    try {
      let page = await listOpsOrders({ ...lasting, updatedSince: asOf.current, limit: PAGE });
      const nextAsOf = page.asOf;
      const incoming = [...page.items];
      while (page.nextCursor) {
        page = await listOpsOrders({ ...lasting, updatedSince: asOf.current, limit: PAGE, cursor: page.nextCursor });
        incoming.push(...page.items);
      }
      asOf.current = nextAsOf;
      setRows((current) => {
        const merged = mergeOrders(current, incoming, (o) => stillMatches(o, { status, date }));
        setChanged(merged.changed);
        return merged.rows;
      });
      setRefreshError(null);
      setUpdatedAt(new Date());
    } catch (err) {
      setRefreshError(err);
    } finally {
      refreshing.current = false;
    }
    // `key` stands for `filters` (a new object each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh(); // never while the tab is hidden
    }, LIVE_MS);
    return () => clearInterval(timer);
  }, [live, refresh]);

  const more = useQuery({
    queryKey: ["ops", "orders", key, "more", cursor],
    queryFn: () => listOpsOrders({ ...filters, limit: PAGE, cursor: cursor! }),
    enabled: false,
  });
  async function loadMore() {
    const result = await more.refetch();
    if (!result.data) return;
    setRows((current) => mergeOrders(current, result.data.items).rows);
    setCursor(result.data.nextCursor);
  }

  const [acting, setActing] = useState<OpsOrder | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // An order opened from the Today list (#626): its actions show once the list is up to date,
  // unless it left the list meanwhile. Used once, so a reload does not open it again.
  const handedOver = useRef(readOrderHandoff(window.history.state));
  useEffect(() => {
    if (!handedOver.current || !first.data || first.isFetching) return;
    const order = first.data.items.find((o) => o.id === handedOver.current);
    handedOver.current = null;
    window.history.replaceState(null, "");
    if (order) setActing(order);
  }, [first.data, first.isFetching]);
  const shown = sort ? sortOrders(rows, sort.key, sort.dir) : rows;
  const time = (iso: string) => ltr(formatDateTime(new Date(iso), lang, { timeStyle: "short" }));

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <PageTitle>{t("orders.title")}</PageTitle>
        <p className="max-w-3xl text-muted">{t("orders.intro")}</p>
      </header>

      <CodeSearch code={code} />
      {/* One order found by its code: the day's filters would not apply to it. */}
      <form
        hidden={code !== null}
        className={cx("flex-wrap items-end gap-4", code === null && "flex")}
        onSubmit={(e) => e.preventDefault()}
        aria-label={t("orders.filters")}
      >
        <div className="space-y-1">
          <Label htmlFor="f-date">{t("orders.filterDate")}</Label>
          <input
            id="f-date"
            type="date"
            value={filters.date}
            onChange={(e) => set("date", e.target.value)}
            className="rounded-lg border border-line bg-white px-3 py-2"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="f-status">{t("orders.filterStatus")}</Label>
          <select
            id="f-status"
            value={filters.status ?? ""}
            onChange={(e) => set("status", e.target.value)}
            className="rounded-lg border border-line bg-white px-3 py-2"
          >
            <option value="">{t("orders.filterAll")}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(STATUS_LABEL[s])}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="f-zone">{t("orders.filterZone")}</Label>
          <select
            id="f-zone"
            value={filters.zone ?? ""}
            onChange={(e) => set("zone", e.target.value)}
            className="rounded-lg border border-line bg-white px-3 py-2"
          >
            <option value="">{t("orders.filterAll")}</option>
            {(zones.data?.items ?? []).map((z) => (
              <option key={z.code} value={z.code}>
                {z.name[lang]} ({z.code})
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="f-payer">{t("orders.colPayer")}</Label>
          <select
            id="f-payer"
            value={filters.payer ?? ""}
            onChange={(e) => set("payer", e.target.value)}
            className="rounded-lg border border-line bg-white px-3 py-2"
          >
            <option value="">{t("orders.filterAll")}</option>
            {PAYERS.map((p) => (
              <option key={p} value={p}>
                {t(`orders.payer.${p}`)}
              </option>
            ))}
          </select>
        </div>
        <label className="flex min-h-11 cursor-pointer items-center gap-2 font-bold">
          <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} className="size-5" />
          {t("orders.live")}
        </label>
        <button type="button" onClick={() => void refresh()} className={buttonClass("link")}>
          {t("orders.refreshNow")}
        </button>
      </form>

      {/* Announced politely; the table itself never moves under the reader. */}
      <p role="status" className="text-sm text-muted">
        {done ??
          (updatedAt ? t("orders.updatedAt", { time: ltr(formatDateTime(updatedAt, lang, { timeStyle: "medium" })) }) : "")}
        {changed.size > 0 && ` · ${t("orders.changedCount", { n: changed.size })}`}
      </p>
      {refreshError !== null && <Alert>{t("orders.refreshFailed")}</Alert>}

      {first.isPending ? (
        <Loading>{t("loading")}</Loading>
      ) : first.isError ? (
        <section className="space-y-3">
          <Alert>{errorText(t, first.error)}</Alert>
          <button type="button" onClick={() => void first.refetch()} className={buttonClass("link")}>
            {t("retry")}
          </button>
        </section>
      ) : rows.length === 0 ? (
        <p className="text-muted">{code ? t("orders.codeNotFound", { code: ltr(code) }) : t("orders.empty")}</p>
      ) : (
        <div className={TABLE_BOX}>
          {/* A minimum width, like Slots: on a phone the box scrolls sideways instead of squeezing
              nine columns into the screen, which wrapped every cell word by word (#568). */}
          <table className="w-full min-w-[60rem] text-sm">
            <caption className="sr-only">{t("orders.caption")}</caption>
            <thead className="bg-paper-deep text-muted">
              <tr>
                <SortHeader label={t("orders.colCode")} k="code" sort={sort} setSort={setSort} />
                <SortHeader label={t("orders.colStatus")} k="status" sort={sort} setSort={setSort} />
                <SortHeader label={t("orders.colSlot")} k="slot" sort={sort} setSort={setSort} />
                <th scope="col" className="px-4 py-3 text-start font-bold">
                  {t("orders.colRoute")}
                </th>
                <th scope="col" className="px-4 py-3 text-start font-bold">
                  {t("orders.colCourier")}
                </th>
                <th scope="col" className="px-4 py-3 text-start font-bold">
                  {t("orders.colPayer")}
                </th>
                <th scope="col" className="min-w-36 px-4 py-3 text-end font-bold">
                  {t("orders.colCod")}
                </th>
                <SortHeader label={t("orders.colUpdated")} k="updated" sort={sort} setSort={setSort} />
                <th scope="col" className="px-4 py-3 text-start font-bold">
                  <span className="sr-only">{t("orders.colActions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((o) => (
                <tr key={o.id} className={cx("border-t border-line", changed.has(o.id) && "bg-lime/30")}>
                  <th scope="row" className="px-4 py-3 text-start font-mono font-bold whitespace-nowrap" dir="ltr">
                    {o.publicCode}
                    {changed.has(o.id) && <span className="sr-only"> ({t("orders.changed")})</span>}
                  </th>
                  <td className="px-4 py-3">
                    <OrderStatusBadge status={o.status} />
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    {o.slot ? `${time(o.slot.startsAt)} – ${time(o.slot.endsAt)}` : "—"}
                  </td>
                  <td className="min-w-56 px-4 py-3">
                    <span dir="ltr" className="whitespace-nowrap">
                      {o.pickupZoneCode} → {o.deliveryZoneCode}
                    </span>
                    <span className="block text-xs text-muted">
                      {isolate(o.pickup.recipientName)} · {ltr(o.pickup.recipientPhone)}
                    </span>
                    {/* What was booked: the courier checks the parcel against it at pickup (#540). */}
                    <span className="block text-xs text-muted">
                      {t(SIZE_LABEL[o.size])} · {t(WEIGHT_LABEL[o.weightBracket])}
                    </span>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    {o.courierId ? isolate(courierName.get(o.courierId) ?? "…") : t("orders.noCourier")}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{t(`orders.payer.${o.payer}`)}</td>
                  <td className="px-4 py-3 text-end whitespace-nowrap">
                    {o.amountDueMillimes > 0 ? ltr(formatMillimes(o.amountDueMillimes, lang)) : "—"}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{time(o.updatedAt)}</td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => {
                        setDone(null);
                        setActing(o);
                      }}
                      className={buttonClass("secondary", "w-auto px-4 py-2 text-sm whitespace-nowrap")}
                      aria-label={t("orders.actionsFor", { code: o.publicCode })}
                    >
                      {t("orders.actions")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cursor && (
        <button
          type="button"
          disabled={more.isFetching}
          onClick={() => void loadMore()}
          className={buttonClass("secondary", "w-auto")}
        >
          {t("orders.loadMore")}
        </button>
      )}

      {acting && (
        <OrderActionsDialog
          order={acting}
          couriers={couriers.data?.items ?? []}
          onClose={() => setActing(null)}
          onChanged={(change, message) => {
            setRows((current) => current.map((o) => (o.id === change.id ? { ...o, ...change } : o)));
            setChanged(new Set([change.id]));
            setDone(message);
            setActing(null);
          }}
          onStale={() => void refresh()}
        />
      )}
    </div>
  );
}

/** Finds one order by its code, whatever its day (#636). */
function CodeSearch({ code }: { code: string | null }) {
  const t = useOpsT();
  const [, navigate] = useLocation();
  const [text, setText] = useState(code ?? "");
  const [invalid, setInvalid] = useState(false);
  // Follows the URL (a link here, Back, "show the day's orders") without remounting: the focus stays.
  useEffect(() => {
    setText(code ?? "");
    setInvalid(false);
  }, [code]);
  function submit(e: FormEvent) {
    e.preventDefault();
    const typed = readOrderCode(text);
    setInvalid(typed === null);
    if (typed) navigate(orderByCodePath(typed));
  }
  return (
    <form onSubmit={submit} role="search" noValidate className="max-w-xl space-y-1">
      <Label htmlFor="f-code">{t("orders.codeLabel")}</Label>
      <div className="flex flex-wrap items-center gap-3">
        <input
          id="f-code"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setInvalid(false);
          }}
          dir="ltr"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="DRP-7K3M9Q"
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? "f-code-error" : undefined}
          className="min-h-11 min-w-0 flex-1 basis-40 rounded-lg border border-line bg-white px-3 py-2 font-mono aria-invalid:border-coral"
        />
        <button type="submit" className={buttonClass("secondary", "w-auto! px-5")}>
          {t("orders.codeFind")}
        </button>
        {code && (
          <Link href="/orders" className={buttonClass("link", "inline-flex min-h-11 items-center")}>
            {t("orders.codeClear")}
          </Link>
        )}
      </div>
      {invalid && (
        <p id="f-code-error" role="alert" className="text-sm font-bold text-coral">
          {t("orders.codeInvalid")}
        </p>
      )}
    </form>
  );
}

function SortHeader({
  label,
  k,
  sort,
  setSort,
}: {
  label: string;
  k: SortKey;
  sort: { key: SortKey; dir: SortDir } | null;
  setSort: (s: { key: SortKey; dir: SortDir }) => void;
}) {
  const active = sort?.key === k;
  return (
    <th scope="col" aria-sort={active ? sort.dir : "none"} className="px-4 py-3 text-start font-bold">
      <button
        type="button"
        onClick={() => setSort({ key: k, dir: active && sort.dir === "ascending" ? "descending" : "ascending" })}
        className="inline-flex cursor-pointer items-center gap-1 font-bold"
      >
        {label}
        <span aria-hidden="true">{active ? (sort.dir === "ascending" ? "▲" : "▼") : "↕"}</span>
      </button>
    </th>
  );
}
