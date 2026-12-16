import { describe, expect, it } from "vitest";
import { translate, type Lang } from "@bseva/locales";
import { bookingLeadText } from "./bookingLeadTime";

const tFor = (lang: Lang) => (key: string, vars?: Record<string, string | number>) => translate(lang, key, vars);

describe("bookingLeadText", () => {
  it("states the puja's exact notice period", () => {
    const t = tFor("en");
    // The fixed brackets turned 1 hour into "at least 2 hours" and 36 hours into "2 days".
    expect(bookingLeadText(1, t)).toBe("This puja must be booked at least 1 hour in advance.");
    expect(bookingLeadText(2, t)).toBe("This puja must be booked at least 2 hours in advance.");
    expect(bookingLeadText(24, t)).toBe("This puja must be booked at least 24 hours in advance.");
    expect(bookingLeadText(36, t)).toBe("This puja must be booked at least 36 hours in advance.");
    expect(bookingLeadText(48, t)).toBe("This puja must be booked at least 2 days in advance.");
    expect(bookingLeadText(72, t)).toBe("This puja must be booked at least 3 days in advance.");
  });

  it("falls back to 2 days when the puja has no notice period", () => {
    expect(bookingLeadText(0, tFor("en"))).toBe("This puja must be booked at least 2 days in advance.");
  });

  it("uses each language's singular and plural", () => {
    expect(bookingLeadText(1, tFor("te"))).toBe("ఈ పూజను కనీసం 1 గంట ముందు బుక్ చేయాలి.");
    expect(bookingLeadText(5, tFor("te"))).toBe("ఈ పూజను కనీసం 5 గంటల ముందు బుక్ చేయాలి.");
    expect(bookingLeadText(1, tFor("hi"))).toBe("यह पूजा कम से कम 1 घंटा पहले बुक करनी होगी।");
    expect(bookingLeadText(96, tFor("hi"))).toBe("यह पूजा कम से कम 4 दिन पहले बुक करनी होगी।");
  });
});
