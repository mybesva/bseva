import { describe, expect, it } from "vitest";
import { formatPujaDuration } from "@bseva/locales";
import { formatDisplaySlot, formatDisplayTime, minutesBetweenTimes } from "./formatDate";

describe("booking times", () => {
  it("shows times without seconds", () => {
    expect(formatDisplayTime("10:00:00")).toBe("10:00");
    expect(formatDisplayTime("9:05")).toBe("09:05");
    expect(formatDisplayTime(null)).toBe("—");
    expect(formatDisplayTime("10:00 AM")).toBe("10:00 AM");
    expect(formatDisplaySlot("2026-12-18", "10:00:00")).toBe("18-12-2026 · 10:00");
    expect(formatDisplaySlot("2026-12-18", null)).toBe("18-12-2026");
  });

  it("measures a booking from its own start and end", () => {
    expect(minutesBetweenTimes("10:00:00", "12:00:00")).toBe(120);
    expect(minutesBetweenTimes("10:00", "11:30:00")).toBe(90);
    expect(minutesBetweenTimes("23:00:00", "00:30:00")).toBe(90);
    expect(minutesBetweenTimes("10:00:00", null)).toBeNull();
    expect(minutesBetweenTimes("10:00:00", "10:00:00")).toBeNull();
  });
});

describe("formatPujaDuration", () => {
  it("uses the singular for one hour or minute", () => {
    expect(formatPujaDuration("en", 60)).toBe("1 Hour");
    expect(formatPujaDuration("en", 120)).toBe("2 Hours");
    expect(formatPujaDuration("en", 90)).toBe("1 Hour 30 Minutes");
    expect(formatPujaDuration("en", 121)).toBe("2 Hours 1 Minute");
    expect(formatPujaDuration("en", 45)).toBe("45 Minutes");
    expect(formatPujaDuration("en", 0)).toBe("");
  });

  it("picks each language's own singular and plural", () => {
    expect(formatPujaDuration("hi", 90)).toBe("1 घंटा 30 मिनट");
    expect(formatPujaDuration("hi", 120)).toBe("2 घंटे");
    expect(formatPujaDuration("te", 61)).toBe("1 గంట 1 నిమిషం");
    expect(formatPujaDuration("te", 150)).toBe("2 గంటలు 30 నిమిషాలు");
  });
});
