/** Matches backend booking create: booking_start >= now + lead_hours */

export function earliestBookingInstant(leadHours: number, from: Date = new Date()): Date {
  const h = Math.max(1, leadHours || 48);
  return new Date(from.getTime() + h * 60 * 60 * 1000);
}

export function isCalendarDayBeforeLead(date: Date, leadHours: number, now: Date = new Date()): boolean {
  const dayEnd = new Date(date);
  dayEnd.setHours(23, 59, 59, 999);
  return dayEnd < earliestBookingInstant(leadHours, now);
}

export function isCalendarDayDisabled(date: Date, leadHours: number, now: Date = new Date()): boolean {
  const dayStart = new Date(date);
  dayStart.setHours(0, 0, 0, 0);
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  if (dayStart < todayStart) return true;
  return isCalendarDayBeforeLead(date, leadHours, now);
}

export function bookingLeadHintKey(leadHours: number): { key: string; days?: number } {
  const h = Math.max(1, leadHours || 48);
  if (h <= 2) return { key: "booking.lead2h" };
  if (h <= 24) return { key: "booking.lead24h" };
  if (h <= 48) return { key: "booking.lead2d" };
  if (h <= 72) return { key: "booking.lead3d" };
  return { key: "booking.leadDays", days: Math.ceil(h / 24) };
}

export function bookingLeadHint(leadHours: number): string {
  const h = Math.max(1, leadHours || 48);
  if (h <= 2) return "This puja can be booked at least 2 hours from now.";
  if (h <= 24) return "This puja must be booked at least 24 hours in advance.";
  if (h <= 48) return "This puja must be booked at least 2 days in advance.";
  if (h <= 72) return "This puja must be booked at least 3 days in advance.";
  const days = Math.ceil(h / 24);
  return `This puja must be booked at least ${days} days in advance.`;
}

/** True if date+HH:MM is earlier than now + lead hours (same rule as POST /bookings). */
export function isBookingDateTimeBeforeLead(
  dateIso: string,
  timeHm: string,
  leadHours: number,
  now: Date = new Date()
): boolean {
  const hm = (timeHm || "").trim();
  const stamp = `${dateIso}T${hm.length === 5 ? `${hm}:00` : hm}`;
  const start = new Date(stamp);
  if (Number.isNaN(start.getTime())) return true;
  return start < earliestBookingInstant(leadHours, now);
}

/**
 * Exact notice-period text (bookingLeadHintKey rounds into buckets, so 1 hour read "2 hours" and 36 hours "2 days"):
 * whole days from 2 days up, otherwise hours. Translate with t(key, { count }) or t(key, { days }).
 */
export function bookingLeadNotice(
  leadHours: number,
): { key: "booking.leadHours"; count: number } | { key: "booking.leadDays"; days: number } {
  const h = Math.max(1, Math.round(Number(leadHours) || 48));
  if (h >= 48 && h % 24 === 0) return { key: "booking.leadDays", days: h / 24 };
  return { key: "booking.leadHours", count: h };
}

const DEFAULT_SLOT_HOUR = 10;
const LATEST_DEFAULT_SLOT_HOUR = 20;
/** Room to fill in the booking before the default start falls inside the notice period. */
const DEFAULT_SLOT_SLACK_MINUTES = 30;

function localIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function localHm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * Default date and HH:MM for a new booking: the first one the notice period allows (same rule as
 * isBookingDateTimeBeforeLead). 10:00 on the first allowed day when it fits, else the next full hour that day
 * (until 20:00), else 10:00 the day after.
 */
export function defaultBookingSlot(leadHours: number, now: Date = new Date()): { date: string; time: string } {
  const earliest = new Date(earliestBookingInstant(leadHours, now).getTime() + DEFAULT_SLOT_SLACK_MINUTES * 60 * 1000);
  const preferred = new Date(earliest);
  preferred.setHours(DEFAULT_SLOT_HOUR, 0, 0, 0);
  if (preferred >= earliest) return { date: localIsoDate(preferred), time: localHm(preferred) };
  const nextHour = new Date(earliest);
  nextHour.setMinutes(0, 0, 0);
  if (nextHour < earliest) nextHour.setHours(nextHour.getHours() + 1);
  if (localIsoDate(nextHour) === localIsoDate(earliest) && nextHour.getHours() <= LATEST_DEFAULT_SLOT_HOUR) {
    return { date: localIsoDate(nextHour), time: localHm(nextHour) };
  }
  const nextDay = new Date(earliest.getFullYear(), earliest.getMonth(), earliest.getDate() + 1, DEFAULT_SLOT_HOUR, 0, 0, 0);
  return { date: localIsoDate(nextDay), time: localHm(nextDay) };
}

/** Same consultation slots as the working web Muhurtham widget. */
export const MUHURTA_TIME_SLOTS = ["09:00", "10:00", "11:00", "12:00", "14:00", "15:00", "16:00", "17:00", "18:00"] as const;

/** Deprecated: Muhurtham consultation only uses MUHURTA_TIME_SLOTS. Puja booking time is free-form (web + mobile). */
export const BOOKING_TIME_SLOTS = [
  "06:00",
  "07:00",
  "08:00",
  ...MUHURTA_TIME_SLOTS,
] as const;
