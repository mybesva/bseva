import { describe, expect, it } from "vitest";
import { bookableDraftDates, draftStep, isBookableSlot, offerableBookingDraft } from "./bookingDraft";

// Local time, like the wizard: 16 Dec 2026, 14:00.
const now = new Date(2026, 11, 16, 14, 0, 0);
const draft = (fields: Record<string, unknown>) => JSON.stringify({ currentStep: 2, tier: "standard", ...fields });

describe("offerableBookingDraft", () => {
  it("offers a draft from step 2 on whose date and time can still be booked", () => {
    // 48-hour notice: the earliest start is 18 Dec 14:00.
    const d = offerableBookingDraft(draft({ bookingDate: "2026-12-18", bookingTime: "15:00" }), 48, now);
    expect(d).toMatchObject({ currentStep: 2, bookingDate: "2026-12-18", bookingTime: "15:00", tier: "standard" });
    expect(offerableBookingDraft(draft({ currentStep: 4, bookingDate: "2026-12-20", bookingTime: "10:00:00" }), 48, now)).not.toBeNull();
  });

  it("drops a draft whose start is now inside the notice period or already past", () => {
    expect(offerableBookingDraft(draft({ bookingDate: "2026-12-18", bookingTime: "10:00" }), 48, now)).toBeNull();
    expect(offerableBookingDraft(draft({ bookingDate: "2026-12-15", bookingTime: "10:00" }), 1, now)).toBeNull();
    // A 1-hour puja can still be booked today, from 15:00.
    expect(offerableBookingDraft(draft({ bookingDate: "2026-12-16", bookingTime: "15:30" }), 1, now)).not.toBeNull();
    expect(offerableBookingDraft(draft({ bookingDate: "2026-12-16", bookingTime: "14:30" }), 1, now)).toBeNull();
  });

  it("drops a draft left on the package step, without a date or time, or unreadable", () => {
    expect(offerableBookingDraft(draft({ currentStep: 1, bookingDate: "2026-12-20", bookingTime: "10:00" }), 48, now)).toBeNull();
    expect(offerableBookingDraft(draft({ bookingDate: null, bookingTime: "10:00" }), 48, now)).toBeNull();
    expect(offerableBookingDraft(draft({ bookingDate: "2026-12-20", bookingTime: "" }), 48, now)).toBeNull();
    expect(offerableBookingDraft("{not json", 48, now)).toBeNull();
    expect(offerableBookingDraft("[1,2]", 48, now)).toBeNull();
    expect(offerableBookingDraft(null, 48, now)).toBeNull();
  });
});

describe("offerableBookingDraft when the page is only reopening", () => {
  it("keeps a draft without a date or time, but not one whose start is too soon", () => {
    expect(offerableBookingDraft(draft({ bookingDate: null, bookingTime: "" }), 48, now, true)).not.toBeNull();
    expect(offerableBookingDraft(draft({ bookingDate: "2026-12-20", bookingTime: "" }), 48, now, true)).not.toBeNull();
    expect(offerableBookingDraft(draft({ bookingDate: "2026-12-17", bookingTime: "10:00" }), 48, now, true)).toBeNull();
  });
});

describe("isBookableSlot", () => {
  it("follows the notice period like booking create", () => {
    expect(isBookableSlot("2026-12-18", "14:00", 48, now)).toBe(true);
    expect(isBookableSlot("2026-12-18", "13:59", 48, now)).toBe(false);
    expect(isBookableSlot("18-12-2026", "14:00", 48, now)).toBe(false);
  });
});

describe("draftStep", () => {
  it("reopens where the booking was left, at most on Review unless allowed further", () => {
    expect(draftStep(2)).toBe(2);
    expect(draftStep(4)).toBe(3);
    expect(draftStep(4, 4)).toBe(4);
    expect(draftStep("3")).toBe(3);
    expect(draftStep(0)).toBe(1);
    expect(draftStep(undefined)).toBe(1);
    expect(draftStep("x")).toBe(1);
  });
});

describe("bookableDraftDates", () => {
  it("keeps only the extra dates that can still be booked", () => {
    expect(bookableDraftDates(["2026-12-15", "2026-12-17", "2026-12-18", "2026-12-25", "bad", 7], 48, now)).toEqual([
      "2026-12-18",
      "2026-12-25",
    ]);
    expect(bookableDraftDates(undefined, 48, now)).toEqual([]);
  });
});
