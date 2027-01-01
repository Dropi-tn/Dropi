import { useQueryClient } from "@tanstack/react-query";
import {
  getGetPriceTableQueryKey,
  getListPriceTablesQueryKey,
  getListZonesQueryKey,
  useActivatePriceTable,
  useGetPriceTable,
  useListPriceTables,
  useListZones,
  useReplacePriceTablePrices,
  type ParcelSize,
  type PriceCell,
  type PriceTable,
  type WeightBracket,
} from "@workspace/api-client-react";
import { formatMillimes } from "@workspace/i18n";
import { Alert, Button, Loading, PageTitle, SegmentedTabs } from "@workspace/ui";
import { useMemo, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { useLang, useOpsT, type OpsMessageId } from "../../shared/i18n";
import { LoadError } from "../components/primitives";
import { errorText } from "../errors";
import {
  axisCodes,
  cellKey,
  diffCells,
  isDirty,
  missingCells,
  parseTnd,
  SIZES,
  toCells,
  toTexts,
  WEIGHTS,
  type Change,
  type MissingCell,
} from "../grid";
import { LIST_PARAMS, StatusBadge } from "./PriceTables";

// /ops/price-tables/:id (#141): the zone × zone grid of one table, per parcel size and
// weight bracket (#467). A table is activated only when every route it prices has a
// price for each size × weight (#466): the editor says which ones are missing first.
// Drafts are edited in TND (3 decimals) and saved whole (PUT …/prices); before
// activation, ops review the differences with the active table (#140 activates
// atomically and audits it). Other statuses are read-only.

export const SIZE_LABEL: Record<ParcelSize, OpsMessageId> = { small: "sizeSmall", medium: "sizeMedium", large: "sizeLarge" };
export const WEIGHT_LABEL: Record<WeightBracket, OpsMessageId> = {
  w2: "weightW2",
  w5: "weightW5",
  w10: "weightW10",
  w20: "weightW20",
};
const DIFF_ROWS = 200; // more changes than this are summarised

export default function PriceTableEditorPage() {
  const t = useOpsT();
  const { id = "" } = useParams<{ id: string }>();
  const table = useGetPriceTable(id, { query: { queryKey: getGetPriceTableQueryKey(id) } });

  if (table.isPending) return <Loading>{t("loading")}</Loading>;
  if (table.isError) {
    return (
      <section className="space-y-4">
        <BackLink />
        <LoadError query={table} />
      </section>
    );
  }
  // A new table or status (e.g. activated elsewhere) starts from the server's cells.
  return <Editor key={`${table.data.id}:${table.data.status}`} table={table.data} />;
}

function BackLink() {
  const t = useOpsT();
  return (
    <Link href="/price-tables" className="text-sm font-bold text-green underline underline-offset-4">
      {t("editorBack")}
    </Link>
  );
}

function Editor({ table }: { table: PriceTable }) {
  const t = useOpsT();
  const { lang } = useLang();
  const queryClient = useQueryClient();
  const zones = useListZones({ query: { queryKey: getListZonesQueryKey() } });
  const [size, setSize] = useState<ParcelSize>("small");
  const [weight, setWeight] = useState<WeightBracket>("w2");
  const [texts, setTexts] = useState(() => toTexts(table.prices));
  const [reviewing, setReviewing] = useState(false);
  const [saved, setSaved] = useState(false);
  const editable = table.status === "draft";

  const replace = useReplacePriceTablePrices({
    mutation: {
      onSuccess: (next) => {
        queryClient.setQueryData(getGetPriceTableQueryKey(next.id), next);
        void queryClient.invalidateQueries({ queryKey: getListPriceTablesQueryKey(LIST_PARAMS) });
        setSaved(true);
      },
    },
  });

  const { cells, invalid } = useMemo(() => toCells(texts), [texts]);
  const dirty = useMemo(() => isDirty(texts, table.prices), [texts, table.prices]);
  const names = useMemo(() => new Map((zones.data?.items ?? []).map((z) => [z.code, z.name[lang]])), [zones.data, lang]);
  const codes = useMemo(
    () =>
      axisCodes(
        (zones.data?.items ?? []).map((z) => z.code),
        table.prices,
      ),
    [zones.data, table.prices],
  );
  const zoneName = (code: string) => names.get(code) ?? t("zoneInactive", { code });
  const sizeName = (s: ParcelSize) => t(SIZE_LABEL[s]);
  const weightName = (w: WeightBracket) => t(WEIGHT_LABEL[w]);
  // Checked on the saved cells, the ones activation will use.
  const missing = useMemo(() => missingCells(table.prices), [table.prices]);
  const cellName = (m: MissingCell) =>
    t("cellLabel", { from: zoneName(m.from), to: zoneName(m.to), size: sizeName(m.size), weight: weightName(m.weightBracket) });

  const setCell = (key: string, value: string) => {
    setSaved(false);
    setReviewing(false);
    setTexts((prev) => new Map(prev).set(key, value));
  };
  const save = () => {
    if (invalid.length > 0) {
      document.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    replace.mutate({ id: table.id, data: { prices: cells } });
  };

  return (
    <div className="space-y-6">
      <BackLink />
      <header className="flex flex-wrap items-center gap-3">
        <PageTitle>{table.name}</PageTitle>
        <StatusBadge status={table.status} />
      </header>
      {!editable && <p className="max-w-3xl rounded-xl border border-line bg-paper-deep p-4 text-muted">{t("editorReadOnly")}</p>}

      <div className="flex max-w-3xl flex-wrap gap-3">
        <div className="w-full max-w-md">
          <SegmentedTabs
            label={t("sizeLabel")}
            value={size}
            options={SIZES.map((s) => ({ value: s, label: sizeName(s) }))}
            onChange={setSize}
          />
        </div>
        <div className="w-full max-w-xl">
          <SegmentedTabs
            label={t("weightLabel")}
            value={weight}
            options={WEIGHTS.map((w) => ({ value: w, label: weightName(w) }))}
            onChange={setWeight}
          />
        </div>
      </div>

      {zones.isPending ? (
        <Loading>{t("loading")}</Loading>
      ) : codes.length === 0 ? (
        <p className="text-muted">{t("noZones")}</p>
      ) : (
        // Both tab lists control this grid: the outer panel is the weight's, the inner one the size's.
        <div role="tabpanel" id={`panel-${weight}`} aria-labelledby={`tab-${weight}`} className="w-fit max-w-full">
          <div
            role="tabpanel"
            id={`panel-${size}`}
            aria-labelledby={`tab-${size}`}
            className="w-fit max-w-full overflow-x-auto rounded-xl border border-line bg-white"
          >
            <table className="text-sm">
              <caption className="p-3 text-start text-muted">
                {t("gridCaption", { size: sizeName(size), weight: weightName(weight) })}
              </caption>
              <thead className="bg-paper-deep">
                <tr>
                  <td className="sticky start-0 bg-paper-deep px-3 py-2 text-xs text-muted">{t("gridCorner")}</td>
                  {codes.map((to) => (
                    <th key={to} scope="col" className="min-w-28 px-3 py-2 text-start font-bold">
                      {zoneName(to)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {codes.map((from) => (
                  <tr key={from} className="border-t border-line">
                    <th scope="row" className="sticky start-0 bg-white px-3 py-2 text-start font-bold whitespace-nowrap">
                      {zoneName(from)}
                    </th>
                    {codes.map((to) => {
                      const key = cellKey(from, to, size, weight);
                      const text = texts.get(key) ?? "";
                      const bad = parseTnd(text) === "invalid";
                      const label = cellName({ from, to, size, weightBracket: weight });
                      return (
                        <td key={to} className="px-2 py-1.5">
                          {editable ? (
                            <input
                              type="text"
                              inputMode="decimal"
                              dir="ltr"
                              autoComplete="off"
                              aria-label={label}
                              aria-invalid={bad || undefined}
                              value={text}
                              onChange={(event) => setCell(key, event.target.value)}
                              className="w-24 rounded-lg border border-line px-2 py-1.5 text-end tabular-nums outline-none focus:border-green aria-invalid:border-coral aria-invalid:bg-coral-tint"
                            />
                          ) : (
                            <span aria-label={label} className="block px-2 py-1.5 text-end tabular-nums" dir="ltr">
                              {text || "—"}
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {editable && (
        <section className="space-y-4">
          {invalid.length > 0 && <Alert>{t("invalidCells", { n: invalid.length })}</Alert>}
          {!dirty && missing.length > 0 && <Alert>{t("incomplete", { n: missing.length, example: cellName(missing[0]) })}</Alert>}
          {replace.isError && <Alert>{errorText(t, replace.error)}</Alert>}
          {dirty ? (
            <p className="text-sm font-bold text-coral">{t("unsaved")}</p>
          ) : (
            saved && <Alert tone="status">{t("saved")}</Alert>
          )}
          <div className="flex flex-wrap gap-3">
            <div className="w-48">
              <Button onClick={save} disabled={!dirty || replace.isPending}>
                {replace.isPending ? t("saving") : t("save")}
              </Button>
            </div>
            <div className="w-56">
              <Button
                variant="secondary"
                onClick={() => setReviewing(true)}
                disabled={dirty || table.cellCount === 0 || missing.length > 0}
                aria-describedby="reviewHint"
              >
                {t("review")}
              </Button>
            </div>
          </div>
          <p id="reviewHint" className="text-sm text-muted">
            {dirty ? t("reviewNeedsSave") : table.cellCount === 0 ? t("emptyDraft") : ""}
          </p>
          {reviewing && !dirty && <Review table={table} onCancel={() => setReviewing(false)} zoneName={zoneName} />}
        </section>
      )}
    </div>
  );
}

function Review({ table, onCancel, zoneName }: { table: PriceTable; onCancel: () => void; zoneName: (code: string) => string }) {
  const t = useOpsT();
  const { lang } = useLang();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const list = useListPriceTables(LIST_PARAMS, { query: { queryKey: getListPriceTablesQueryKey(LIST_PARAMS) } });
  const activeId = list.data?.items.find((item) => item.status === "active")?.id ?? null;
  const active = useGetPriceTable(activeId ?? "", {
    query: { queryKey: getGetPriceTableQueryKey(activeId ?? ""), enabled: activeId !== null },
  });
  const activate = useActivatePriceTable({
    mutation: {
      onSuccess: (next) => {
        queryClient.setQueryData(getGetPriceTableQueryKey(next.id), next);
        void queryClient.invalidateQueries({ queryKey: getListPriceTablesQueryKey(LIST_PARAMS) });
        if (activeId) void queryClient.invalidateQueries({ queryKey: getGetPriceTableQueryKey(activeId) });
        navigate("/price-tables?activated=1");
      },
    },
  });

  if (list.isPending || (activeId !== null && active.isPending)) return <Loading>{t("loading")}</Loading>;
  if (list.isError || active.isError) return <LoadError query={list.isError ? list : active} />;

  const before: PriceCell[] = active.data?.prices ?? [];
  const changes = diffCells(before, table.prices);
  const count = (pick: (c: Change) => boolean) => changes.filter(pick).length;
  const money = (millimes: number | null) => (millimes === null ? t("diffNoPrice") : formatMillimes(millimes, lang));

  return (
    <section aria-labelledby="diffTitle" className="max-w-3xl space-y-4 rounded-xl border-2 border-green bg-white p-5">
      <h2 id="diffTitle" className="text-lg font-bold">
        {t("diffTitle")}
      </h2>
      <p>
        {activeId === null
          ? t("diffNoActive", { n: table.cellCount })
          : changes.length === 0
            ? t("diffNone")
            : t("diffSummary", {
                added: count((c) => c.before === null),
                changed: count((c) => c.before !== null && c.after !== null),
                removed: count((c) => c.after === null),
              })}
      </p>
      {activeId !== null && changes.length > 0 && (
        <div className="max-h-96 overflow-auto rounded-lg border border-line">
          <table className="w-full text-sm">
            <caption className="sr-only">{t("diffCaption")}</caption>
            <thead className="sticky top-0 bg-paper-deep">
              <tr>
                <th scope="col" className="px-3 py-2 text-start">
                  {t("diffColRoute")}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {t("diffColSize")}
                </th>
                <th scope="col" className="px-3 py-2 text-start">
                  {t("diffColWeight")}
                </th>
                <th scope="col" className="px-3 py-2 text-end">
                  {t("diffColBefore")}
                </th>
                <th scope="col" className="px-3 py-2 text-end">
                  {t("diffColAfter")}
                </th>
              </tr>
            </thead>
            <tbody>
              {changes.slice(0, DIFF_ROWS).map((c) => (
                <tr key={cellKey(c.from, c.to, c.size, c.weightBracket)} className="border-t border-line">
                  <td className="px-3 py-1.5">{t("diffRoute", { from: zoneName(c.from), to: zoneName(c.to) })}</td>
                  <td className="px-3 py-1.5">{t(SIZE_LABEL[c.size])}</td>
                  <td className="px-3 py-1.5">{t(WEIGHT_LABEL[c.weightBracket])}</td>
                  <td className="px-3 py-1.5 text-end text-muted tabular-nums">{money(c.before)}</td>
                  <td className="px-3 py-1.5 text-end font-bold tabular-nums">{money(c.after)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {changes.length > DIFF_ROWS && <p className="text-sm text-muted">{t("diffMore", { n: changes.length - DIFF_ROWS })}</p>}
      <p className="text-sm text-muted">{t("activateWarning")}</p>
      {activate.isError && <Alert>{errorText(t, activate.error)}</Alert>}
      <div className="flex flex-wrap gap-3">
        <div className="w-56">
          <Button onClick={() => activate.mutate({ id: table.id })} disabled={activate.isPending} aria-busy={activate.isPending}>
            {activate.isPending ? t("activating") : t("activate")}
          </Button>
        </div>
        <div className="w-40">
          <Button variant="secondary" onClick={onCancel} disabled={activate.isPending}>
            {t("cancel")}
          </Button>
        </div>
      </div>
    </section>
  );
}
