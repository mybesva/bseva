import { bookingStartAt } from "@bseva/config";
import { formatTime } from "@bseva/locales";

/** "2:15 AM" in the app language. */
export function clockLabel(d: Date, lang: string): string {
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return formatTime(`${hh}:${mm}`, lang);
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

/** When the completion code is issued: `windowMinutes` before the expected end. */
export function completeCodeAt(expectedEndIso: string | null | undefined, windowMinutes: number | undefined) {
  if (!expectedEndIso) return null;
  const end = new Date(expectedEndIso);
  if (Number.isNaN(end.getTime())) return null;
  return { at: new Date(end.getTime() - (windowMinutes ?? 15) * 60_000), end };
}
