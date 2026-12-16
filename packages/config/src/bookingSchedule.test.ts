import { describe, expect, it } from "vitest";
import {
  hasBookingStarted,
  isExpiredBooking,
  isPujaDayOver,
  isStartCodeOpen,
  isUpcomingBooking,
  matchesPujariJobSegment,
  pujariBookingDisplayStatus,
  startCodeOpensAt,
} from "./bookingSchedule";

describe("bookingSchedule", () => {
  const now = new Date("2026-09-20T12:00:00");

  it("treats past non-terminal bookings as expired", () => {
    expect(isExpiredBooking("confirmed", "2026-09-19", "10:00", now)).toBe(true);
    expect(isUpcomingBooking("confirmed", "2026-09-19", "10:00", now)).toBe(false);
  });

  it("does not expire completed bookings", () => {
    expect(isExpiredBooking("completed", "2026-09-19", "10:00", now)).toBe(false);
  });

  it("matches pujari job segments like web BookingsPage", () => {
    expect(matchesPujariJobSegment("upcoming", "confirmed", "2026-09-21", "10:00", now)).toBe(true);
    expect(matchesPujariJobSegment("completed", "completed", "2026-09-19", "10:00", now)).toBe(true);
    expect(matchesPujariJobSegment("cancelled", "refunded", "2026-09-19", "10:00", now)).toBe(true);
    expect(matchesPujariJobSegment("expired", "confirmed", "2026-09-19", "10:00", now)).toBe(true);
  });

  it("a pujari-rejected booking is neither upcoming nor expired (BUG-14)", () => {
    expect(isUpcomingBooking("rejected", "2026-09-25", "10:00:00", now)).toBe(false);
    expect(isExpiredBooking("rejected", "2026-09-10", "10:00:00", now)).toBe(false);
    expect(isUpcomingBooking("pending_acceptance", "2026-09-25", "10:00:00", now)).toBe(true);
  });

  it("expires a request at its start time, but an accepted booking only when its day is over in India", () => {
    // 16 Dec, 13:00 in India (booking dates and times are India's, whatever the device's time zone).
    const noon = new Date("2026-12-16T07:30:00Z");
    expect(isExpiredBooking("pending_acceptance", "2026-12-16", "10:00:00", noon)).toBe(true);
    expect(isExpiredBooking("pending", "2026-12-16", "15:00:00", noon)).toBe(false);
    // Accepted and the pujari is running late: still startable today.
    expect(isExpiredBooking("confirmed", "2026-12-16", "10:00:00", noon)).toBe(false);
    expect(isUpcomingBooking("confirmed", "2026-12-16", "10:00:00", noon)).toBe(true);
    expect(isExpiredBooking("confirmed", "2026-11-25", "10:00:00", noon)).toBe(true);
    // 17 Dec, 00:30 in India (still 16 Dec in UTC and in the Americas).
    expect(isExpiredBooking("confirmed", "2026-12-16", "22:00:00", new Date("2026-12-16T19:00:00Z"))).toBe(true);
    expect(isPujaDayOver("2026-12-16", new Date("2026-12-16T18:29:00Z"))).toBe(false);
    expect(isPujaDayOver("2026-12-16", new Date("2026-12-16T18:31:00Z"))).toBe(true);
    expect(isPujaDayOver(null, noon)).toBe(false);
  });

  it("never expires a puja in progress, and does not list it as upcoming", () => {
    const now = new Date("2026-12-16T07:30:00Z");
    expect(isExpiredBooking("in_progress", "2026-11-03", "09:00:00", now)).toBe(false);
    expect(isUpcomingBooking("in_progress", "2026-12-20", "09:00:00", now)).toBe(false);
    expect(matchesPujariJobSegment("expired", "in_progress", "2026-11-03", "09:00", now)).toBe(false);
  });

  it("shows the pujari the same status on the web and in the app", () => {
    const now = new Date("2026-12-16T07:30:00Z");
    // QA: 9 Nov / 13 Nov requests and a 3 Nov accepted booking.
    expect(pujariBookingDisplayStatus("pending_acceptance", "2026-11-13", "10:00:00", now)).toBe("expired");
    expect(pujariBookingDisplayStatus("confirmed", "2026-11-03", "09:00:00", now)).toBe("expired");
    expect(pujariBookingDisplayStatus("confirmed", "2026-12-20", "09:00:00", now)).toBe("confirmed");
    expect(pujariBookingDisplayStatus("completed", "2026-11-03", "09:00:00", now)).toBe("completed");
  });

  it("knows when the scheduled start (India time) has passed, on any device", () => {
    const now = new Date("2026-09-20T06:30:00Z"); // 12:00 in India
    expect(hasBookingStarted("2026-09-20", "11:59:00", now)).toBe(true);
    expect(hasBookingStarted("2026-09-20", "12:01:00", now)).toBe(false);
    expect(hasBookingStarted("2026-09-20", null, now)).toBe(false); // no time: the end of that day
    expect(hasBookingStarted(null, "10:00", now)).toBe(false);
  });

  it("opens the pujari's start when the customer gets the start code, not days before (QA 1.0.4)", () => {
    // 16 Dec, 09:22 in India: a puja on 24 Dec at 10:00 is 8 days away.
    const now = new Date("2026-12-16T03:52:00Z");
    expect(isStartCodeOpen("2026-12-24", "10:00:00", 15, now)).toBe(false);
    // 24 Dec, 09:45 in India (04:15 UTC), on any device.
    expect(startCodeOpensAt("2026-12-24", "10:00:00", 15)?.toISOString()).toBe("2026-12-24T04:15:00.000Z");
    expect(isStartCodeOpen("2026-12-24", "10:00:00", 15, new Date("2026-12-24T04:14:59Z"))).toBe(false);
    expect(isStartCodeOpen("2026-12-24", "10:00:00", 15, new Date("2026-12-24T04:15:00Z"))).toBe(true);
    // Still open after the start time (a pujari running late); the day-over cut-off is isExpiredBooking.
    expect(isStartCodeOpen("2026-12-24", "10:00:00", 15, new Date("2026-12-24T12:00:00Z"))).toBe(true);
  });

  it("uses the server's start-code minutes, 15 when unknown", () => {
    expect(startCodeOpensAt("2026-12-24", "10:00", 10)?.toISOString()).toBe("2026-12-24T04:20:00.000Z");
    expect(startCodeOpensAt("2026-12-24", "10:00", undefined)?.toISOString()).toBe("2026-12-24T04:15:00.000Z");
    expect(startCodeOpensAt("2026-12-24", "10:00", 0)?.toISOString()).toBe("2026-12-24T04:15:00.000Z");
    // A puja just after midnight opens the evening before.
    expect(startCodeOpensAt("2026-12-24", "00:05", 15)?.toISOString()).toBe("2026-12-23T18:20:00.000Z");
    // No schedule: the app leaves it to the server.
    expect(startCodeOpensAt(null, "10:00", 15)).toBeNull();
    expect(isStartCodeOpen(null, "10:00", 15)).toBe(true);
  });
});
