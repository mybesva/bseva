import { format, isValid, parseISO } from "date-fns";

/** Display dates as day-month-year (DD-MM-YYYY). Keep API payloads as yyyy-MM-dd. */

function toDate(value: string | Date | null | undefined): Date | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) return isValid(value) ? value : null;
  const s = String(value).trim();
  if (!s) return null;
  // Prefer date-only YYYY-MM-DD to avoid UTC day shift
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = parseISO(s);
    return isValid(d) ? d : null;
  }
  const iso = parseISO(s);
  if (isValid(iso)) return iso;
  const d = new Date(s);
  return isValid(d) ? d : null;
}

/** e.g. 2026-09-13 → 13-09-2026 */
export function formatDisplayDate(
  value: string | Date | null | undefined,
  fallback = "—",
): string {
  if (value == null || value === "") return fallback;
  const s = String(value).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  const d = toDate(value);
  return d ? format(d, "dd-MM-yyyy") : fallback;
}

/** e.g. ISO timestamp → 13-09-2026 16:45 */
export function formatDisplayDateTime(
  value: string | Date | null | undefined,
  fallback = "—",
): string {
  const d = toDate(value);
  return d ? format(d, "dd-MM-yyyy HH:mm") : fallback;
}

const CLOCK_TIME = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;

/** Minutes after midnight for "HH:MM" / "HH:MM:SS"; null when not a clock time. */
function clockMinutes(value: string | null | undefined): number | null {
  const m = String(value ?? "").trim().match(CLOCK_TIME);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/** A booking time without seconds: "10:00:00" → "10:00". Other text is shown as it is. */
export function formatDisplayTime(value: string | null | undefined, fallback = "—"): string {
  const s = String(value ?? "").trim();
  if (!s) return fallback;
  const m = s.match(CLOCK_TIME);
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : s;
}

/** Length of a booking from its own start and end times, in minutes ("10:00:00" → "12:00:00" = 120). An end
 *  earlier than the start ends after midnight. Null when either time is missing. */
export function minutesBetweenTimes(start: string | null | undefined, end: string | null | undefined): number | null {
  const a = clockMinutes(start);
  const b = clockMinutes(end);
  if (a == null || b == null || a === b) return null;
  return b > a ? b - a : b + 24 * 60 - a;
}

/** Date + optional time for booking slots */
export function formatDisplaySlot(
  date: string | Date | null | undefined,
  time?: string | null,
  fallback = "—",
): string {
  const d = formatDisplayDate(date, "");
  if (!d) return fallback;
  const t = formatDisplayTime(time, "");
  return t ? `${d} · ${t}` : d;
}

/** Value for <input type="date"> (yyyy-MM-dd) from ISO or date string */
export function toDateInputValue(value: string | Date | null | undefined): string {
  if (value == null || value === "") return "";
  const s = String(value).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const d = toDate(value);
  return d ? format(d, "yyyy-MM-dd") : "";
}

export function toIsoDateInput(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Inclusive last N calendar days ending today (local). */
export function lastNDaysRange(days = 30): { from: string; to: string } {
  const to = new Date();
  const from = new Date();
  from.setDate(from.getDate() - (Math.max(1, days) - 1));
  return { from: toIsoDateInput(from), to: toIsoDateInput(to) };
}

export { dateInputToIsoEnd, dateInputToIsoStart } from "@bseva/config";
