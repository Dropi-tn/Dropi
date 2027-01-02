// Day and night on the street (#679): the drawings follow the hour in Tunis. Night recolours the
// street through its tokens (palette.css, `[data-daypart="night"]`): dusk walls, lit windows and
// lamps, a night sky in the frame. Nothing is redrawn.

export type Daypart = "day" | "night";

// Whole hours, Tunis local time, by month (January first): the first hour of daylight and the
// first hour of night. Sunrise runs from about 07:20 in winter to 05:15 in June; sunset from
// about 17:15 to 19:45.
const SUNRISE = [7, 7, 7, 6, 6, 5, 5, 6, 6, 7, 7, 7] as const;
const NIGHT = [18, 18, 19, 20, 20, 20, 20, 20, 19, 19, 18, 18] as const;

const TUNIS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Tunis",
  month: "numeric",
  hour: "numeric",
  hourCycle: "h23",
});

/** Day or night in Tunis at `now`. */
export function daypart(now: Date = new Date()): Daypart {
  const parts = TUNIS.formatToParts(now);
  const month = Number(parts.find((p) => p.type === "month")?.value) - 1;
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  return hour >= SUNRISE[month]! && hour < NIGHT[month]! ? "day" : "night";
}
