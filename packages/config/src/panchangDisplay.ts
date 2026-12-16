import { parseIsoDateLocal } from "./panchangDates";

export type PanchangCalendarType = "lunar" | "solar";

/** Panchang fields used to render a lunar calendar date label (from API, not hardcoded). */
export type PanchangDateParts = {
  tithi?: string;
  paksha?: string | null;
  lunarMonth?: string;
  lunarDay?: number | null;
};

export function formatIsoDateDdMmYyyy(iso: string): string {
  const m = iso.slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

/** Compact Gregorian label for Panchangam solar mode (DD-MM-YYYY). */
export function formatSolarPanchangDate(iso: string): string {
  return formatIsoDateDdMmYyyy(iso);
}

/** "Day 5". Apps pass their translated label (calendar.lunarDay) so the word follows the app language. */
export type PanchangDayLabel = (day: number) => string;
const englishDayLabel: PanchangDayLabel = (day) => `Day ${day}`;

/** Lunar date label derived from Panchangam API response for the selected Gregorian day. */
export function formatLunarPanchangDate(
  data: PanchangDateParts | null | undefined,
  dayLabel: PanchangDayLabel = englishDayLabel,
): string | null {
  if (!data?.tithi || !data.lunarMonth) return null;
  const day = data.lunarDay != null ? ` · ${dayLabel(data.lunarDay)}` : "";
  const paksha = data.paksha ? ` (${data.paksha})` : "";
  return `${data.lunarMonth} · ${data.tithi}${paksha}${day}`;
}

/**
 * Primary date label for the Panchangam header: always the selected date (DD-MM-YYYY), in both calendars, so the
 * date sits in the same place when switching. The calendar's month and day go underneath (subtitle).
 */
export function formatPanchangSelectedDate(
  calendarType: PanchangCalendarType,
  isoDate: string,
  data?: PanchangDateParts | null,
): string {
  void calendarType;
  void data;
  return formatSolarPanchangDate(isoDate);
}

/** Line under the date: lunar month · tithi · day (lunar mode) or solar month · day (solar mode). */
export function formatPanchangDateSubtitle(
  calendarType: PanchangCalendarType,
  isoDate: string,
  data?: PanchangDateParts | null,
  dayLabel: PanchangDayLabel = englishDayLabel,
): string | null {
  void isoDate;
  if (calendarType === "lunar") {
    return formatLunarPanchangDate(data, dayLabel);
  }
  // Solar mode: solar (Souramana) month and day — not the lunar month / tithi.
  return formatSolarMonthLabel(data, dayLabel);
}

/** Solar month label for solar mode, e.g. "Purattasi · Day 23" (API solarMonth/solarDay). */
export function formatSolarMonthLabel(
  data: (PanchangDateParts & { solarMonth?: string; solarDay?: number | null }) | null | undefined,
  dayLabel: PanchangDayLabel = englishDayLabel,
): string | null {
  const month = data?.solarMonth ?? data?.lunarMonth;
  if (!month) return null;
  const day = data?.solarDay ?? data?.lunarDay;
  return day != null ? `${month} · ${dayLabel(day)}` : month;
}

/** API query calendar param — matches backend normalize_calendar_pref. */
export function panchangApiCalendarParam(calendarType: PanchangCalendarType): PanchangCalendarType {
  return calendarType === "lunar" ? "lunar" : "solar";
}

/** Canonical Gregorian ISO for API requests from a local Date (no UTC shift). */
export function isoDateFromLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function localDateFromIso(iso: string): Date {
  return parseIsoDateLocal(iso);
}
