import type { Booking } from "@bseva/types";
import type { QueryClient } from "@tanstack/react-query";
import { isOngoingPuja } from "@/utils/ongoingBookings";

/** Cached per booking: its details, start and completion codes, live location and reschedule summary. */
const PER_BOOKING_KEYS = ["booking", "start-otp", "complete-otp", "booking-loc", "reschedule"] as const;

/**
 * Reload what the app shows about bookings after a change made here or by the other side (customer, pujari,
 * admin): with an id only that booking's details, otherwise every booking's. `lists` also reloads the booking
 * lists (Home, Bookings, Earnings). Only queries on screen refetch now; the rest refetch when they are shown.
 * A request already in flight is reused, so this is safe on mount, on focus and from a push.
 */
export function refreshBookingQueries(
  qc: QueryClient,
  bookingId?: string | number | null,
  { lists = true }: { lists?: boolean } = {},
): Promise<void> {
  const id = bookingId == null || bookingId === "" ? null : String(bookingId);
  const keep = { cancelRefetch: false };
  return Promise.all([
    lists ? qc.invalidateQueries({ queryKey: ["bookings"] }, keep) : undefined,
    ...PER_BOOKING_KEYS.map((root) => qc.invalidateQueries({ queryKey: id ? [root, id] : [root] }, keep)),
  ]).then(() => undefined);
}

/** How often a screen re-checks a puja that is about to start or in progress. */
export const LIVE_BOOKING_POLL_MS = 30_000;

/**
 * `refetchInterval` for booking queries: poll gently while a puja is live (confirmed and starting within a day,
 * or in progress), so a start or completion entered on the other phone shows up even if the push is missed.
 */
export function liveBookingPollInterval(data: Booking | Booking[] | null | undefined): number | false {
  const list = Array.isArray(data) ? data : data ? [data] : [];
  return list.some((b) => isOngoingPuja(b)) ? LIVE_BOOKING_POLL_MS : false;
}
