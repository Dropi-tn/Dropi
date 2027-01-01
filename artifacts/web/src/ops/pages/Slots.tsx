import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ApiRequestError,
  generateSlots,
  getListOpsSlotsQueryKey,
  getListZonesQueryKey,
  updateSlot,
  useListOpsSlots,
  useListZones,
  type GenerateSlotsResult,
  type OpsSlot,
  type UpdateSlotInput,
} from "@workspace/api-client-react";
import { formatDateTime, ltr } from "@workspace/i18n";
import { VignetteView } from "@workspace/ui/iso/react";
import { Alert, buttonClass, cx, Label, Loading, PageTitle } from "@workspace/ui";
import { useState } from "react";
import { useLocation, useSearch } from "wouter";
import { apiReason } from "../../shared/api";
import { useLang, useOpsT } from "../../shared/i18n";
import { LoadError } from "../components/primitives";
import { errorText } from "../errors";
import { tunisToday } from "../orders/logic";

// Pickup slots page (#492, ADR 0025 §6 and its amendment): ops generate the standard slots
// for the next 14 days, read a day's slots per zone, and close a slot or change its
// capacity (never below the places booked). Every action is audited by the API (#469).

/** How many days the Generate button creates (the runbook's two weeks). */
export const GENERATE_DAYS = 14;
/** The API's bound on a slot's capacity (`UpdateSlotInput.capacity`, `pickup_slot_capacity`). */
export const MAX_CAPACITY = 10_000;

export default function SlotsPage() {
  const t = useOpsT();
  const { lang } = useLang();
  const search = new URLSearchParams(useSearch());
  const [, navigate] = useLocation();
  const date = search.get("date") ?? tunisToday();
  const zone = search.get("zone") ?? "";
  const params = { date, ...(zone ? { zone } : {}) };
  const queryClient = useQueryClient();
  const slots = useListOpsSlots(params, { query: { queryKey: getListOpsSlotsQueryKey(params) } });
  const zones = useListZones({ query: { queryKey: getListZonesQueryKey() } });
  const [status, setStatus] = useState<string>("");

  const refresh = () => queryClient.invalidateQueries({ queryKey: getListOpsSlotsQueryKey(params) });
  const generate = useMutation({
    // A new key per press: the generator is idempotent, and a press after a settings change must run again.
    mutationFn: () => generateSlots({ days: GENERATE_DAYS }, { headers: { "Idempotency-Key": crypto.randomUUID() } }),
    onSuccess: async (r: GenerateSlotsResult) => {
      setStatus(t("slots.generated", { created: r.created, closed: r.closed, removed: r.removed, adjusted: r.adjusted }));
      await refresh();
    },
  });

  const time = (iso: string) => formatDateTime(new Date(iso), lang, { timeStyle: "short" });
  const windowOf = (s: OpsSlot) => ltr(`${time(s.startsAt)} – ${time(s.endsAt)}`);
  const setQuery = (next: { date?: string; zone?: string }) => {
    const q = new URLSearchParams({ date: next.date ?? date, ...((next.zone ?? zone) ? { zone: next.zone ?? zone } : {}) });
    navigate(`/slots?${q.toString()}`, { replace: true });
  };

  const items = slots.data?.items ?? [];
  const byZone = new Map<string, OpsSlot[]>();
  for (const s of items) byZone.set(s.zoneCode, [...(byZone.get(s.zoneCode) ?? []), s]);
  const zoneName = (code: string) => zones.data?.items.find((z) => z.code === code)?.name[lang] ?? code;

  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <PageTitle size="compact" scene={<VignetteView name="calendar" />}>
          {t("slots.title")}
        </PageTitle>
        <p className="max-w-3xl text-muted">{t("slots.intro")}</p>
      </header>

      <div className="space-y-2">
        <button
          type="button"
          disabled={generate.isPending}
          aria-busy={generate.isPending}
          onClick={() => {
            setStatus("");
            generate.mutate();
          }}
          className={buttonClass("primary", "w-auto px-5")}
        >
          {t("slots.generate", { days: GENERATE_DAYS })}
        </button>
        {generate.isError && <Alert>{errorText(t, generate.error)}</Alert>}
      </div>
      <div role="status" className="text-sm text-muted">
        {status}
      </div>

      <div className="flex flex-wrap gap-4">
        <div className="space-y-1">
          <Label htmlFor="slots-date">{t("slots.date")}</Label>
          <input
            id="slots-date"
            type="date"
            value={date}
            onChange={(e) => e.target.value && setQuery({ date: e.target.value })}
            className="rounded-lg border border-line bg-white px-3 py-2"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="slots-zone">{t("slots.zone")}</Label>
          <select
            id="slots-zone"
            value={zone}
            onChange={(e) => setQuery({ zone: e.target.value })}
            className="rounded-lg border border-line bg-white px-3 py-2"
          >
            <option value="">{t("slots.allZones")}</option>
            {zones.data?.items.map((z) => (
              <option key={z.code} value={z.code}>
                {z.name[lang]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {slots.isPending ? (
        <Loading>{t("loading")}</Loading>
      ) : slots.isError ? (
        <LoadError query={slots} />
      ) : items.length === 0 ? (
        <p className="text-muted">{t("slots.none")}</p>
      ) : (
        [...byZone].map(([code, list]) => (
          <section key={code} aria-labelledby={`zone-${code}`} className="space-y-3">
            <h2 id={`zone-${code}`} className="text-xl font-extrabold">
              {zoneName(code)}
            </h2>
            {/* On a phone each slot is a stacked block, so every control is on screen (#596). The explicit
                roles keep the table semantics that `display: block/grid` can drop. */}
            <div className="max-w-3xl overflow-x-auto">
              <table role="table" className="w-full text-sm max-sm:block sm:min-w-[34rem]">
                <thead role="rowgroup" className="text-muted max-sm:sr-only">
                  <tr role="row">
                    <th role="columnheader" scope="col" className="py-2 text-start">
                      {t("slots.colWindow")}
                    </th>
                    <th role="columnheader" scope="col" className="py-2 text-end">
                      {t("slots.colBooked")}
                    </th>
                    <th role="columnheader" scope="col" className="py-2 text-start ps-4">
                      {t("slots.colCapacity")}
                    </th>
                    <th role="columnheader" scope="col" className="py-2 text-start">
                      {t("slots.colState")}
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup" className="max-sm:block">
                  {list.map((s) => (
                    <SlotRow
                      // Remounts (fresh input) when the server's capacity or state changes, e.g. after Generate.
                      key={`${s.id}:${s.capacity}:${s.closedAt ?? ""}`}
                      slot={s}
                      window={windowOf(s)}
                      zone={zoneName(code)}
                      onSaved={async (label) => {
                        setStatus(t("slots.updated", { slot: label }));
                        await refresh();
                      }}
                      onStale={() => void refresh()}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ))
      )}
    </div>
  );
}

function SlotRow({
  slot,
  window,
  zone,
  onSaved,
  onStale,
}: {
  slot: OpsSlot;
  window: string;
  zone: string;
  onSaved: (label: string) => Promise<void>;
  /** The slot changed on the server (a booking came in): reload the day. */
  onStale: () => void;
}) {
  const t = useOpsT();
  const [capacity, setCapacity] = useState(String(slot.capacity));
  const label = `${window} (${zone})`;
  const save = useMutation({
    mutationFn: (change: UpdateSlotInput) => updateSlot(slot.id, change),
    onSuccess: () => onSaved(label),
    onError: (err) => {
      if (apiReason(err) === "capacity_below_booked") onStale();
    },
  });
  const value = Number(capacity);
  const wholeInRange = capacity.trim() !== "" && Number.isInteger(value) && value >= 0 && value <= MAX_CAPACITY;
  const belowBooked = wholeInRange && value < slot.booked;
  // The server's count when it refused (a booking may have come in since the page loaded).
  const serverBooked =
    apiReason(save.error) === "capacity_below_booked" && save.error instanceof ApiRequestError
      ? Number((save.error.data as { details?: { booked?: unknown } } | null)?.details?.booked ?? slot.booked)
      : null;
  const inputError = !wholeInRange
    ? t("slots.capacityInvalid", { max: MAX_CAPACITY })
    : belowBooked
      ? t("slots.belowBooked", { booked: slot.booked })
      : serverBooked !== null
        ? t("slots.belowBooked", { booked: serverBooked })
        : null;
  const otherError = save.isError && serverBooked === null ? errorText(t, save.error) : null;
  const inputId = `capacity-${slot.id}`;
  const errorId = `${inputId}-error`;
  return (
    <tr role="row" className="border-t border-line align-top max-sm:grid max-sm:grid-cols-[1fr_auto] max-sm:gap-x-4 max-sm:py-2">
      <th role="rowheader" scope="row" className="py-2 text-start font-bold">
        {window}
      </th>
      <td role="cell" className="py-2 text-end">
        {/* The column headers are hidden on a phone; screen readers still get them. */}
        <span aria-hidden="true" className="text-muted sm:hidden">
          {t("slots.colBooked")}{" "}
        </span>
        {slot.booked}
      </td>
      <td role="cell" className="py-2 max-sm:col-span-2 sm:ps-4">
        <div className="flex flex-wrap items-center gap-2">
          <span aria-hidden="true" className="flex-1 text-muted sm:hidden">
            {t("slots.colCapacity")}
          </span>
          <label htmlFor={inputId} className="sr-only">
            {t("slots.capacityLabel", { slot: label })}
          </label>
          <input
            id={inputId}
            type="number"
            inputMode="numeric"
            min={slot.booked}
            max={MAX_CAPACITY}
            value={capacity}
            aria-invalid={inputError ? true : undefined}
            aria-describedby={inputError || otherError ? errorId : undefined}
            onChange={(e) => {
              save.reset();
              setCapacity(e.target.value);
            }}
            className="min-h-11 w-24 rounded-lg border border-line bg-white px-2 py-1 aria-invalid:border-coral"
            dir="ltr"
          />
          <button
            type="button"
            disabled={Boolean(inputError) || save.isPending || value === slot.capacity}
            onClick={() => save.mutate({ capacity: value })}
            className={buttonClass("secondary", "min-h-11 w-auto! px-4 py-1! text-sm")}
          >
            {t("save")}
            <span className="sr-only"> {label}</span>
          </button>
        </div>
        {(inputError || otherError) && (
          <p id={errorId} className="text-xs text-coral">
            {inputError ?? otherError}
          </p>
        )}
      </td>
      <td role="cell" className="py-2 max-sm:col-span-2">
        <div className="flex flex-wrap items-center gap-2 max-sm:justify-between">
          <span
            className={cx(
              "rounded-full px-2.5 py-0.5 text-xs font-bold whitespace-nowrap",
              slot.closed ? "bg-coral-tint text-coral" : slot.full ? "bg-paper-deep text-ink" : "bg-lime text-ink",
            )}
          >
            {t(slot.closed ? "slots.closedState" : slot.full ? "slots.fullState" : "slots.open")}
          </span>
          <button
            type="button"
            disabled={save.isPending}
            onClick={() => save.mutate({ closed: !slot.closed })}
            aria-label={t(slot.closed ? "slots.reopenLabel" : "slots.closeLabel", { slot: label })}
            className={buttonClass("link", cx("min-h-11 text-sm", !slot.closed && "text-coral"))}
          >
            {t(slot.closed ? "slots.reopen" : "slots.close")}
          </button>
        </div>
      </td>
    </tr>
  );
}
