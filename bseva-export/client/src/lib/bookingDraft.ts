import { isBookingDateTimeBeforeLead, isCalendarDayDisabled } from "@bseva/config";

/**
 * The booking wizard's unfinished booking (sessionStorage, per customer and puja). Only the fields the offer
 * depends on are typed; the wizard reads the rest itself.
 */
export type BookingDraft = {
  currentStep?: number;
  bookingDate?: string | null;
  bookingTime?: string;
  selectedDates?: string[];
  [field: string]: unknown;
};

/** A draft is kept from the Details step on: opening the package step and leaving leaves nothing to offer back. */
export const DRAFT_FROM_STEP = 2;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** True while "yyyy-MM-dd" + "HH:MM" can still be booked under the puja's notice period (same rule as booking create). */
export function isBookableSlot(dateIso: string, timeHm: string, leadHours: number, now: Date = new Date()): boolean {
  if (!ISO_DATE.test(dateIso) || !/^\d{2}:\d{2}$/.test(timeHm)) return false;
  if (isCalendarDayDisabled(new Date(`${dateIso}T12:00:00`), leadHours, now)) return false;
  return !isBookingDateTimeBeforeLead(dateIso, timeHm, leadHours, now);
}

/**
 * The stored draft worth offering back ("Continue your booking?"): one left on step 2 or later whose date and time
 * can still be booked. Anything else (none, unreadable, step 1, a date or time now too soon) is null: drop it.
 */
export function offerableBookingDraft(
  raw: string | null | undefined,
  leadHours: number,
  now: Date = new Date(),
  /** Also keep one whose date or time is not chosen yet (the page is only reopening, e.g. in another language). */
  allowUnchosen = false,
): BookingDraft | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const draft = parsed as BookingDraft;
  if (!(Number(draft.currentStep) >= DRAFT_FROM_STEP)) return null;
  const time = String(draft.bookingTime || "").slice(0, 5);
  if (allowUnchosen && (!draft.bookingDate || !time)) return draft;
  return isBookableSlot(String(draft.bookingDate || ""), time, leadHours, now) ? draft : null;
}

/**
 * The step a draft reopens on: where it was left, but at most `maxStep`. Offered back later that is Review (3), so
 * the total and the address are seen again before paying.
 */
export function draftStep(step: unknown, maxStep: 3 | 4 = 3): 1 | 2 | 3 | 4 {
  const n = Math.trunc(Number(step));
  if (!Number.isFinite(n)) return 1;
  return Math.min(maxStep, Math.max(1, n)) as 1 | 2 | 3 | 4;
}

/** The draft's extra dates ("selected dates" repeat) that can still be booked. */
export function bookableDraftDates(dates: unknown, leadHours: number, now: Date = new Date()): string[] {
  if (!Array.isArray(dates)) return [];
  return dates.filter(
    (d): d is string =>
      typeof d === "string" && ISO_DATE.test(d) && !isCalendarDayDisabled(new Date(`${d}T12:00:00`), leadHours, now),
  );
}
