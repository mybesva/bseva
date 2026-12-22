/** Puja time slots on the booking and reschedule screens. The customer may also enter any other time. */

export type BookingSlotConfig = { start: string; end: string; minutes: number };
export type BookingSlotPeriod = "morning" | "afternoon" | "evening";

/** Used until the admin's setting has loaded, or with an older API. */
export const DEFAULT_BOOKING_SLOTS: BookingSlotConfig = { start: "05:00", end: "20:30", minutes: 30 };

const NOON = 12 * 60;
const EVENING = 17 * 60;
const DAY = 24 * 60;

function toMinutes(hm: unknown): number | null {
  const m = String(hm ?? "").trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const total = Number(m[1]) * 60 + Number(m[2]);
  return Number(m[1]) < 24 && Number(m[2]) < 60 ? total : null;
}

function toHm(total: number): string {
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export function normalizeBookingSlots(raw: unknown): BookingSlotConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<BookingSlotConfig>;
  const start = toMinutes(r.start);
  const end = toMinutes(r.end);
  const minutes = Number(r.minutes);
  if (start == null || end == null || start > end || !Number.isInteger(minutes) || minutes < 15 || minutes > 240) {
    return DEFAULT_BOOKING_SLOTS;
  }
  return { start: toHm(start), end: toHm(end), minutes };
}

/** Slots grouped as shown: morning before 12:00, afternoon before 17:00, then evening. Empty groups are left out. */
export function bookingSlotGroups(config: BookingSlotConfig): { period: BookingSlotPeriod; times: string[] }[] {
  const { start, end, minutes } = normalizeBookingSlots(config);
  const groups: Record<BookingSlotPeriod, string[]> = { morning: [], afternoon: [], evening: [] };
  for (let at = toMinutes(start)!; at <= toMinutes(end)!; at += minutes) {
    groups[at < NOON ? "morning" : at < EVENING ? "afternoon" : "evening"].push(toHm(at));
  }
  return (Object.keys(groups) as BookingSlotPeriod[])
    .filter((period) => groups[period].length)
    .map((period) => ({ period, times: groups[period] }));
}

/** "09:47" → "9:47 AM". An empty or unreadable time gives "". */
export function formatSlotTime(hm: string | null | undefined): string {
  const total = toMinutes(hm);
  if (total == null) return "";
  const h = Math.floor(total / 60);
  return `${h % 12 || 12}:${String(total % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** When the puja ends, "HH:MM"; null when that is not on the same day (or the duration is unknown). */
export function bookingEndTime(hm: string, durationMinutes: number | null | undefined): string | null {
  const start = toMinutes(hm);
  const duration = Number(durationMinutes);
  if (start == null || !(duration > 0) || start + duration >= DAY) return null;
  return toHm(start + Math.round(duration));
}

/** The clock in `timeZone` as "yyyy-MM-ddTHH:MM"; the device's own clock if the zone is not known there. */
function wallClock(at: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(at);
    const get = (type: string) => parts.find((p) => p.type === type)?.value || "";
    const out = `${get("year")}-${get("month")}-${get("day")}T${get("hour").replace("24", "00")}:${get("minute")}`;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(out)) return out;
  } catch {
    // Unknown zone: use the device's clock below.
  }
  const local = new Date(at.getTime() - at.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

/**
 * True when this start is inside the puja's notice period. The date and time are read in `timeZone` (India for a puja
 * at home, the customer's own for a virtual one), so it is right whatever zone the phone or computer is set to.
 */
export function isSlotTooSoon(
  dateIso: string,
  hm: string,
  leadHours: number,
  timeZone = "Asia/Kolkata",
  now: Date = new Date(),
): boolean {
  const total = toMinutes(hm);
  if (total == null || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return true;
  // Rounded up to the next minute, so a start equal to "now" to the minute is not a few seconds too early.
  const earliest = new Date(now.getTime() + Math.max(1, leadHours || 48) * 3600000 + 59999);
  return `${dateIso}T${toHm(total)}` < wallClock(earliest, timeZone);
}

/** "Fri, 25 Dec 2026" in the customer's language. */
export function formatSlotDate(dateIso: string, lang = "en"): string {
  const m = dateIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  const options = { weekday: "short", day: "numeric", month: "short", year: "numeric" } as const;
  try {
    return d.toLocaleDateString(lang === "en" ? "en-GB" : `${lang}-IN`, options);
  } catch {
    return `${m[3]}-${m[2]}-${m[1]}`;
  }
}
