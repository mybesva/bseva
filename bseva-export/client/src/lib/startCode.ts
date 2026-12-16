import { formatTime, type TranslateVars } from "@bseva/locales";
import { formatDisplayDate } from "@/lib/formatDate";

/** "2:15 AM" in the page language, on this computer's clock. */
export function clockLabel(d: Date, lang: string): string {
  return formatTime(`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`, lang);
}

/** The moment falls on today on this computer's calendar. */
export function isTodayLocal(d: Date, now = new Date()): boolean {
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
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
    : t("otp.startAtCustomerOn", { date: formatDisplayDate(at), time, minutes });
}

/** The pujari's "You can start this puja from 9:45 AM on 24-12-2026." */
export function pujariStartOpensText(
  t: (key: string, vars?: TranslateVars) => string,
  opensAt: Date,
  lang: string,
): string {
  return t("otp.startOpensAt", { time: clockLabel(opensAt, lang), date: formatDisplayDate(opensAt) });
}
