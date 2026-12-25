import { DATE_LOCALE, type UiLocale } from "./uiLocale";
import { wordsFor } from "./words";

/** Minutes and seconds, as shown in the pill: 7000 ms is "0:07". */
export function elapsed(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** How long a task took, as shown in History: 12000 ms is "12s", 65000 ms is "1m 5s". */
function duration(ms: number, locale: UiLocale): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const { duration: written } = wordsFor(locale);
  if (seconds < 60) return written(null, null, seconds);
  if (seconds < 3600) return written(null, Math.floor(seconds / 60), seconds % 60);
  return written(Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), null);
}

const DAY_MS = 86_400_000;
const dayStart = (ms: number): number => Date.parse(new Date(ms).toDateString());

/** When a task ended, as short as it can be said: the time today, then the day, then the date. */
export function historyWhen(atMs: number, now: number, locale: UiLocale): string {
  const at = new Date(atMs);
  // Rounded: a day with a clock change is 23 or 25 hours long.
  const days = Math.round((dayStart(now) - dayStart(atMs)) / DAY_MS);
  if (days <= 0) return at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (days === 1) return wordsFor(locale).yesterday;
  if (days < 7) return at.toLocaleDateString(DATE_LOCALE[locale], { weekday: "long" });
  const year = at.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" as const };
  return at.toLocaleDateString(DATE_LOCALE[locale], { month: "short", day: "numeric", ...year });
}

/** The quiet detail under a History entry. Entries written before durations were kept have none to show. */
export function historyMeta(steps: number, durationMs: number | null | undefined, locale: UiLocale): string {
  const counted = wordsFor(locale).steps(steps);
  return durationMs === undefined || durationMs === null ? counted : `${counted} · ${duration(durationMs, locale)}`;
}
