import { bookingLeadNotice } from "@bseva/config";

/** Matches backend booking create: booking_start >= now + lead_hours */

export function earliestBookingInstant(leadHours: number, from: Date = new Date()): Date {
  const h = Math.max(1, leadHours || 48);
  return new Date(from.getTime() + h * 60 * 60 * 1000);
}

/** True if no slot on this calendar day can satisfy the lead-time rule (date-only picker). */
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

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/**
 * The puja's exact notice period as a sentence ("at least 1 hour", "36 hours", "3 days"), worded as in the app.
 * The old fixed brackets rounded it: a 1-hour puja read "at least 2 hours".
 */
export function bookingLeadText(leadHours: number, t: Translate): string {
  const notice = bookingLeadNotice(leadHours);
  return notice.key === "booking.leadDays"
    ? t(notice.key, { days: notice.days })
    : t(notice.key, { count: notice.count });
}
