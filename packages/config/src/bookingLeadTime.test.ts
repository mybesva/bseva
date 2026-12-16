import { describe, expect, it } from "vitest";
import {
  bookingLeadNotice,
  defaultBookingSlot,
  earliestBookingInstant,
  isBookingDateTimeBeforeLead,
  isCalendarDayDisabled,
} from "./bookingLeadTime";

describe("bookingLeadNotice", () => {
  it("states the exact hours below 2 days", () => {
    expect(bookingLeadNotice(1)).toEqual({ key: "booking.leadHours", count: 1 });
    expect(bookingLeadNotice(2)).toEqual({ key: "booking.leadHours", count: 2 });
    expect(bookingLeadNotice(24)).toEqual({ key: "booking.leadHours", count: 24 });
    expect(bookingLeadNotice(36)).toEqual({ key: "booking.leadHours", count: 36 });
  });

  it("uses whole days from 2 days up, hours otherwise", () => {
    expect(bookingLeadNotice(48)).toEqual({ key: "booking.leadDays", days: 2 });
    expect(bookingLeadNotice(72)).toEqual({ key: "booking.leadDays", days: 3 });
    expect(bookingLeadNotice(168)).toEqual({ key: "booking.leadDays", days: 7 });
    expect(bookingLeadNotice(50)).toEqual({ key: "booking.leadHours", count: 50 });
  });

  it("treats a missing lead time as the 48-hour default", () => {
    expect(bookingLeadNotice(0)).toEqual({ key: "booking.leadDays", days: 2 });
  });
});

describe("defaultBookingSlot", () => {
  const allowed = (slot: { date: string; time: string }, lead: number, now: Date) =>
    !isCalendarDayDisabled(new Date(`${slot.date}T12:00:00`), lead, now) &&
    !isBookingDateTimeBeforeLead(slot.date, slot.time, lead, now);

  it("never preselects tomorrow for a 48-hour puja", () => {
    const now = new Date("2026-12-16T09:00:00");
    const slot = defaultBookingSlot(48, now);
    expect(slot).toEqual({ date: "2026-12-18", time: "10:00" });
    expect(allowed(slot, 48, now)).toBe(true);
  });

  it("takes the next full hour on the first allowed day when 10:00 has passed", () => {
    const now = new Date("2026-12-16T15:20:00");
    expect(defaultBookingSlot(48, now)).toEqual({ date: "2026-12-18", time: "16:00" });
    expect(defaultBookingSlot(1, now)).toEqual({ date: "2026-12-16", time: "17:00" });
  });

  it("moves to 10:00 the next day after the evening", () => {
    const now = new Date("2026-12-16T20:10:00");
    expect(defaultBookingSlot(1, now)).toEqual({ date: "2026-12-17", time: "10:00" });
    expect(defaultBookingSlot(48, now)).toEqual({ date: "2026-12-19", time: "10:00" });
  });

  it("is always bookable", () => {
    const start = new Date("2026-12-16T00:05:00").getTime();
    for (const lead of [1, 2, 5, 24, 36, 48, 72, 100]) {
      for (let m = 0; m < 24 * 60; m += 25) {
        const now = new Date(start + m * 60 * 1000);
        expect(allowed(defaultBookingSlot(lead, now), lead, now), `${lead}h at ${now.toString()}`).toBe(true);
      }
    }
  });
});

describe("isBookingDateTimeBeforeLead", () => {
  const now = new Date("2026-09-20T08:00:00");

  it("rejects a start inside the lead window", () => {
    expect(isBookingDateTimeBeforeLead("2026-09-21", "10:15", 48, now)).toBe(true);
  });

  it("allows any minute after the lead window", () => {
    expect(isBookingDateTimeBeforeLead("2026-09-23", "10:15", 48, now)).toBe(false);
    expect(isBookingDateTimeBeforeLead("2026-09-23", "13:20", 48, now)).toBe(false);
  });

  it("matches earliestBookingInstant", () => {
    const earliest = earliestBookingInstant(2, now);
    const iso = earliest.toISOString().slice(0, 10);
    expect(earliest.getTime()).toBeGreaterThan(now.getTime());
    expect(iso >= "2026-09-20").toBe(true);
  });
});
