import { bookingStartAt } from "@bseva/config";
import { formatTime, type TranslateVars } from "@bseva/locales";
import { formatHumanDate } from "./formatDate";

/** "2:15 AM" in the app language. */
export function clockLabel(d: Date, lang: string): string {
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return formatTime(`${hh}:${mm}`, lang);
}

/** "24 Dec 2026": the day of a moment on this device's calendar, like clockLabel. */
export function dayLabel(d: Date): string {
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return formatHumanDate(ymd);
}

/** The moment falls on today on this device's calendar. */
export function isTodayLocal(d: Date, now = new Date()): boolean {
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

/** When the start code is issued: `windowMinutes` before the scheduled start. */
export function startCodeAt(
  booking: { booking_date?: string | null; start_time?: string | null },
  windowMinutes: number | undefined,
): Date | null {
  const start = bookingStartAt(booking.booking_date, booking.start_time);
  if (!start) return null;
  return new Date(start.getTime() - (windowMinutes ?? 15) * 60_000);
}

/** The customer's "your start code appears here at …", with the day when that is not today (a puja days away). */
export function customerStartCodeHint(
  t: (key: string, vars?: TranslateVars) => string,
  at: Date,
  minutes: number,
  lang: string,
  now = new Date(),
): string {
  const time = clockLabel(at, lang);
  return isTodayLocal(at, now)
    ? t("otp.startAtCustomer", { time, minutes })
    : t("otp.startAtCustomerOn", { date: dayLabel(at), time, minutes });
}

/** When the completion code is issued: `windowMinutes` before the expected end. */
export function completeCodeAt(expectedEndIso: string | null | undefined, windowMinutes: number | undefined) {
  if (!expectedEndIso) return null;
  const end = new Date(expectedEndIso);
  if (Number.isNaN(end.getTime())) return null;
  return { at: new Date(end.getTime() - (windowMinutes ?? 15) * 60_000), end };
}
