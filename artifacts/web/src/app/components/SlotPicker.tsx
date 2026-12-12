import { useQuery } from "@tanstack/react-query";
import { getListSlotsQueryKey, listSlots, type Slot } from "@workspace/api-client-react";
import { formatDateTime, ltr } from "@workspace/i18n";
import { Alert, cx, Loading, Notice } from "@workspace/ui";
import { useEffect, useMemo, useRef } from "react";
import { apiReason } from "../../shared/api";
import { useLang, useT } from "../../shared/i18n";
import { dayAsDate, tunisDays } from "../book/logic";
import { errorMessageId, type MessageId } from "../messages";

/** A day, then one of the zone's pickup slots that day. Used to book (#151) and to reschedule (#154). */
export function SlotPicker({
  zone,
  day,
  onDayChange,
  value,
  onChange,
  refusal,
}: {
  zone: string;
  day: string;
  onDayChange: (day: string) => void;
  value: Slot | null;
  onChange: (slot: Slot | null) => void;
  /** Why a slot can't be chosen although it has places left; null when it can. */
  refusal?: (slot: Slot) => MessageId | null;
}) {
  const t = useT();
  const { lang } = useLang();
  const days = useMemo(() => tunisDays(new Date()), []);
  const params = { zone, date: day };
  const slots = useQuery({
    queryKey: getListSlotsQueryKey(params),
    queryFn: () => listSlots(params),
    enabled: zone !== "",
  });
  // The row of days scrolls: a day chosen beforehand must be visible, or the slots look like today's.
  const chosenDay = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Braces on purpose: recent Chrome returns a promise here, which React would call as a cleanup.
    chosenDay.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, []);
  const time = (iso: string) => ltr(formatDateTime(new Date(iso), lang, { timeStyle: "short" }));

  return (
    <>
      <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label={t("book.day")}>
        {days.map((d) => (
          <button
            key={d}
            ref={d === day ? chosenDay : undefined}
            type="button"
            aria-pressed={d === day}
            onClick={() => {
              onDayChange(d);
              onChange(null);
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
          const refused = refusal?.(s) ?? (s.remaining === 0 ? "book.slot.full" : null);
          return (
            <label
              key={s.id}
              className={cx(
                "flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl border bg-white p-4",
                value?.id === s.id ? "border-green ring-2 ring-green" : "border-line",
                refused && "cursor-not-allowed opacity-60",
              )}
            >
              <input
                type="radio"
                name="slot"
                className="sr-only"
                disabled={refused !== null}
                checked={value?.id === s.id}
                onChange={() => onChange(s)}
              />
              <span dir="ltr" className="font-bold">
                {time(s.startsAt)} – {time(s.endsAt)}
              </span>
              <span className="text-sm text-muted">
                {refused ? t(refused) : s.remaining <= 3 ? t("book.slot.fewLeft", { n: s.remaining }) : ""}
              </span>
            </label>
          );
        })
      )}
    </>
  );
}
