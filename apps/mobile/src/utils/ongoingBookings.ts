import { bookingStartAt, isPujaDayOver } from "@bseva/config";
import type { Booking } from "@bseva/types";

/** Shown as ongoing from this long before the start (same as the web dashboard). */
export const ONGOING_LEAD_MS = 24 * 60 * 60 * 1000;
/** A confirmed puja that has not been started stays ongoing this long after its start time (pujari running late). */
export const ONGOING_GRACE_AFTER_START_MS = 2 * 60 * 60 * 1000;

/**
 * One rule for the customer and pujari apps: a puja is ongoing while it is in progress (until it is completed),
 * or when it is confirmed and starts within the next 24 hours, until 2 hours after its start time, but never once
 * its day is over in India (then it can no longer be started: "Date passed" / "Expired").
 */
export function isOngoingPuja(
  booking: Pick<Booking, "status" | "booking_date" | "start_time">,
  now = new Date(),
): boolean {
  if (booking.status === "in_progress") return true;
  if (booking.status !== "confirmed" || isPujaDayOver(booking.booking_date, now)) return false;
  const start = bookingStartAt(booking.booking_date, booking.start_time);
  if (!start) return false;
  const ms = start.getTime() - now.getTime();
  return ms <= ONGOING_LEAD_MS && ms >= -ONGOING_GRACE_AFTER_START_MS;
}
