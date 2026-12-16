/** Final for the pujari: never "upcoming" or "expired". A pujari-rejected booking is closed for them. */
const TERMINAL = new Set(["completed", "cancelled", "refunded", "rejected"]);

export const PUJARI_JOB_SEGMENTS = ["all", "upcoming", "completed", "cancelled", "expired"] as const;
export type PujariJobSegment = (typeof PUJARI_JOB_SEGMENTS)[number];

export function isTerminalBookingStatus(status: string | null | undefined): boolean {
  return TERMINAL.has(String(status || ""));
}

export function bookingStartAt(
  bookingDate: string | Date | null | undefined,
  bookingTime?: string | null
): Date | null {
  if (!bookingDate) return null;
  // "YYYY-MM-DD" is that calendar day on this device's clock, like the time below (new Date("YYYY-MM-DD") is UTC
  // midnight, the previous day west of UTC).
  const ymd = typeof bookingDate === "string" ? bookingDate.match(/^(\d{4})-(\d{2})-(\d{2})/) : null;
  const d = ymd ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])) : new Date(bookingDate);
  if (Number.isNaN(d.getTime())) return null;
  const t = (bookingTime || "").trim();
  const m = t.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    d.setHours(Number(m[1]), Number(m[2]), Number(m[3] || 0), 0);
  } else {
    d.setHours(23, 59, 59, 999);
  }
  return d;
}

/** India has no daylight saving: a fixed offset gives India's calendar day on any device. */
const IST_OFFSET_MS = 330 * 60 * 1000;

/** The date in India (YYYY-MM-DD) at a moment, today by default. Booking dates are India dates, also for virtual
 *  pujas. */
export function indiaIsoDate(at = new Date()): string {
  return new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** The puja's day is over in India: when the server stops its start code and moves the booking to the team's
 *  "date passed" / "not completed" queues. */
export function isPujaDayOver(bookingDate: string | Date | null | undefined, now = new Date()): boolean {
  if (!bookingDate || (bookingDate instanceof Date && Number.isNaN(bookingDate.getTime()))) return false;
  // A Date is read as the India day it falls on.
  const day = bookingDate instanceof Date ? indiaIsoDate(bookingDate) : String(bookingDate).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day < indiaIsoDate(now);
}

/** The scheduled start as a moment, like the server: booking dates and times are India wall-clock times, on any
 *  device (a customer abroad booking a virtual puja included). No time means the end of that day. */
export function indiaStartAt(
  bookingDate: string | Date | null | undefined,
  bookingTime?: string | null
): Date | null {
  if (!bookingDate || (bookingDate instanceof Date && Number.isNaN(bookingDate.getTime()))) return null;
  const day = bookingDate instanceof Date ? indiaIsoDate(bookingDate) : String(bookingDate);
  const ymd = day.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!ymd) return bookingStartAt(bookingDate, bookingTime);
  const t = String(bookingTime || "").trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  const [y, m, d] = [Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])];
  const utc = t
    ? Date.UTC(y, m, d, Number(t[1]), Number(t[2]), Number(t[3] || 0))
    : Date.UTC(y, m, d, 23, 59, 59, 999);
  return new Date(utc - IST_OFFSET_MS);
}

/** The scheduled start has passed: requests can no longer be answered, nor bookings cancelled or rescheduled by
 *  the customer (the server refuses both). */
export function hasBookingStarted(
  bookingDate: string | Date | null | undefined,
  bookingTime?: string | null,
  now = new Date()
): boolean {
  const start = indiaStartAt(bookingDate, bookingTime);
  return Boolean(start) && start!.getTime() <= now.getTime();
}

/** Minutes before the start that the customer gets the start code, when the server's setting is not known. */
export const DEFAULT_START_CODE_MINUTES = 15;

/**
 * When the pujari can start a confirmed puja: the customer gets the start code `windowMinutes` before the
 * scheduled start (India time), and the server refuses to start the puja before then.
 */
export function startCodeOpensAt(
  bookingDate: string | Date | null | undefined,
  bookingTime?: string | null,
  windowMinutes?: number | null
): Date | null {
  const start = indiaStartAt(bookingDate, bookingTime);
  if (!start) return null;
  const minutes = Number(windowMinutes) > 0 ? Number(windowMinutes) : DEFAULT_START_CODE_MINUTES;
  return new Date(start.getTime() - minutes * 60_000);
}

/**
 * The customer has the start code, so the pujari can start the puja (until its day is over: isExpiredBooking).
 * With no schedule to go by, the server decides.
 */
export function isStartCodeOpen(
  bookingDate: string | Date | null | undefined,
  bookingTime?: string | null,
  windowMinutes?: number | null,
  now = new Date()
): boolean {
  const opensAt = startCodeOpensAt(bookingDate, bookingTime, windowMinutes);
  return !opensAt || opensAt.getTime() <= now.getTime();
}

/**
 * The booking's time is over without the puja being started, so it takes no more actions ("Expired" for the
 * pujari; the server refuses them too). A request (pending / pending acceptance) expires at its start time. An
 * accepted (confirmed) booking stays open for its pujari, who may be running late, until the puja day ends in
 * India. A puja in progress never expires: it is completed with the completion code whatever the date.
 */
export function isExpiredBooking(
  status: string | null | undefined,
  bookingDate: string | Date | null | undefined,
  bookingTime?: string | null,
  now = new Date()
): boolean {
  const st = String(status || "");
  if (isTerminalBookingStatus(st) || st === "in_progress") return false;
  if (st === "confirmed") return isPujaDayOver(bookingDate, now);
  const start = indiaStartAt(bookingDate, bookingTime);
  if (!start) return false;
  return start.getTime() < now.getTime();
}

/** Still ahead: neither final, nor in progress (that is "ongoing"), nor expired. */
export function isUpcomingBooking(
  status: string | null | undefined,
  bookingDate: string | Date | null | undefined,
  bookingTime?: string | null,
  now = new Date()
): boolean {
  if (isTerminalBookingStatus(status) || String(status || "") === "in_progress") return false;
  if (isExpiredBooking(status, bookingDate, bookingTime, now)) return false;
  return true;
}

/** The status a pujari sees, the same on the web and in the app: "expired" once the booking's time is over. */
export function pujariBookingDisplayStatus(
  status: string | null | undefined,
  bookingDate: string | Date | null | undefined,
  bookingTime?: string | null,
  now = new Date()
): string {
  return isExpiredBooking(status, bookingDate, bookingTime, now) ? "expired" : String(status || "");
}

export function matchesPujariJobSegment(
  segment: PujariJobSegment,
  status: string | null | undefined,
  bookingDate: string | Date | null | undefined,
  bookingTime?: string | null,
  now = new Date()
): boolean {
  const st = String(status || "");
  if (segment === "upcoming") return isUpcomingBooking(st, bookingDate, bookingTime, now);
  if (segment === "completed") return st === "completed";
  if (segment === "cancelled") return st === "cancelled" || st === "refunded";
  if (segment === "expired") return isExpiredBooking(st, bookingDate, bookingTime, now);
  return true;
}
