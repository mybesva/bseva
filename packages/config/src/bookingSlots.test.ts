import { describe, expect, it } from "vitest";
import {
  DEFAULT_BOOKING_SLOTS,
  bookingEndTime,
  bookingSlotGroups,
  formatSlotTime,
  isSlotTooSoon,
  normalizeBookingSlots,
} from "./bookingSlots";

describe("bookingSlotGroups", () => {
  it("runs from 5:00 AM to 8:30 PM every 30 minutes by default", () => {
    const [morning, afternoon, evening] = bookingSlotGroups(DEFAULT_BOOKING_SLOTS);
    expect([morning.times[0], morning.times.at(-1), morning.times.length]).toEqual(["05:00", "11:30", 14]);
    expect([afternoon.times[0], afternoon.times.at(-1)]).toEqual(["12:00", "16:30"]);
    expect([evening.times[0], evening.times.at(-1)]).toEqual(["17:00", "20:30"]);
  });
  it("follows the admin's hours and gap, without empty groups", () => {
    expect(bookingSlotGroups({ start: "09:00", end: "13:30", minutes: 60 })).toEqual([
      { period: "morning", times: ["09:00", "10:00", "11:00"] },
      { period: "afternoon", times: ["12:00", "13:00"] },
    ]);
  });
  it("uses the defaults for a missing or impossible setting", () => {
    for (const bad of [undefined, {}, { start: "20:00", end: "06:00", minutes: 30 }, { start: "06:00", end: "20:00", minutes: 0 }]) {
      expect(normalizeBookingSlots(bad)).toEqual(DEFAULT_BOOKING_SLOTS);
    }
  });
});

describe("times", () => {
  it("shows AM and PM", () => {
    expect(["00:05", "09:47", "12:00", "20:30:00", ""].map(formatSlotTime)).toEqual(["12:05 AM", "9:47 AM", "12:00 PM", "8:30 PM", ""]);
  });
  it("gives the end only on the same day", () => {
    expect(bookingEndTime("09:47", 90)).toBe("11:17");
    expect(bookingEndTime("20:00", 300)).toBeNull();
    expect(bookingEndTime("09:00", 0)).toBeNull();
  });
});

describe("isSlotTooSoon", () => {
  // 22 Dec 2026, 4:16 PM in India.
  const now = new Date("2026-12-22T10:46:00Z");
  it("closes slots inside the notice period, in India time", () => {
    expect(isSlotTooSoon("2026-12-24", "16:00", 48, "Asia/Kolkata", now)).toBe(true);
    expect(isSlotTooSoon("2026-12-24", "16:16", 48, "Asia/Kolkata", now)).toBe(false);
    expect(isSlotTooSoon("2026-12-24", "16:30", 48, "Asia/Kolkata", now)).toBe(false);
    expect(isSlotTooSoon("2026-12-25", "05:00", 48, "Asia/Kolkata", now)).toBe(false);
  });
  it("uses the customer's zone for a virtual puja", () => {
    // 5:46 AM in New York.
    expect(isSlotTooSoon("2026-12-24", "05:30", 48, "America/New_York", now)).toBe(true);
    expect(isSlotTooSoon("2026-12-24", "06:00", 48, "America/New_York", now)).toBe(false);
  });
  it("treats a missing date or time as not bookable", () => {
    expect(isSlotTooSoon("", "10:00", 48)).toBe(true);
    expect(isSlotTooSoon("2099-01-01", "", 48)).toBe(true);
  });
});
