import { describe, expect, it } from "vitest";
import { LANGS, translate } from "./index";

/** Text on the customer Home / My Bookings, pujari Home / tab bar / Earnings, Family Sankalp and booking rating. */
const SCREEN_KEYS = [
  "calendar.panchangam",
  "calendar.solarCalendar",
  "calendar.lunarCalendar",
  "calendar.previousDay",
  "calendar.nextDay",
  "calendar.today",
  "calendar.tithi",
  "calendar.nakshatra",
  "calendar.lunarMonth",
  "calendar.solarMonth",
  "calendar.lunarDay",
  "calendar.rahuKalam",
  "seva.filter.all",
  "seva.filter.pujaBookings",
  "seva.filter.groupPuja",
  "seva.filter.chadhava",
  "seva.filter.pravachan",
  "seva.live",
  "mobile.pujaBooking",
  "mobile.myBookings",
  "mobile.noBookings",
  "mobile.bookFromServices",
  "mobile.noOngoingPuja",
  "mobile.viewAllBookings",
  "mobile.upcoming",
  "mobile.recommended",
  "mobile.pujaCompletedSuccess",
  "booking.pujariSharedLater",
  "pujari.dashboard.namaste",
  "pujari.dashboard.subtitle",
  "pujari.dashboard.completeProfile",
  "pujari.dashboard.completeProfileHint",
  "pujari.dashboard.completeCta",
  "pujari.dashboard.newPujaRequests",
  "pujari.dashboard.pujarisRequired",
  "pujari.dashboard.upcomingPuja",
  "pujari.dashboard.samagriSelected",
  "pujari.booking.samagriIncluded",
  "pujari.booking.bringWithYou",
  "pujari.booking.premiumBring",
  "pujari.booking.kitBring",
  "pujari.booking.alsoIncluded",
  "pujari.dashboard.viewDetails",
  "pujari.dashboard.quickActions",
  "pujari.dashboard.setAvailability",
  "pujari.dashboard.todaySchedule",
  "pujari.dashboard.viewCalendar",
  "pujari.dashboard.noScheduleToday",
  "pujari.dashboard.completedEarned",
  "mobile.bookings",
  "mobile.noBookingsList",
  "mobile.acceptShort",
  "mobile.reject",
  "mobile.samagri",
  "mobile.dakshinaLabel",
  "mobile.startWithOtp",
  "web.earnings.thisMonth",
  "web.earnings.settled",
  "web.earnings.settlementPending",
  "mobile.completedPayable",
  "mobile.upcomingPayable",
  "mobile.settlements",
  "mobile.settlementHelp",
  "seva.noFamilyMembers",
  "seva.noFamilyMembersHint",
  "mobile.ratingStarsLabel",
  "mobile.rating",
  "mobile.comment",
  "mobile.submitRating",
  "mobile.skipRating",
  "mobile.rateCustomer",
  "mobile.ratingSubmitted",
  "web.pujariBookings.count_one",
  "mobile.experienceYears_one",
  "seva.seatsRemaining_one",
];

const DEVANAGARI = /[ऀ-ॿ]/;

/** Latin letters left in a translation, ignoring placeholders and "OTP". */
function latinLeft(value: string): string {
  return value.replace(/\{\{\s*\w+\s*\}\}/g, "").replace(/OTP/g, "").replace(/[^A-Za-z]/g, "");
}

describe("customer and pujari screen text", () => {
  for (const lang of LANGS) {
    if (lang === "en") continue;
    it(`${lang}: translated, not English${["te", "kn", "ta", "ml"].includes(lang) ? " or Hindi" : ""}`, () => {
      for (const key of SCREEN_KEYS) {
        const value = translate(lang, key);
        expect(value, `${lang}:${key}`).toBeTruthy();
        expect(value, `${lang}:${key}`).not.toBe(translate("en", key));
        expect(latinLeft(value), `${lang}:${key} = ${value}`).toBe("");
        if (["te", "kn", "ta", "ml"].includes(lang)) expect(DEVANAGARI.test(value), `${lang}:${key} = ${value}`).toBe(false);
      }
    });
  }

  it("uses the singular for one and the plural otherwise", () => {
    expect(translate("en", "web.pujariBookings.count", { count: 1 })).toBe("1 booking");
    expect(translate("en", "web.pujariBookings.count", { count: 4 })).toBe("4 bookings");
    expect(translate("en", "seva.seatsRemaining", { count: 1 })).toBe("1 seat left");
    expect(translate("en", "seva.seatsRemaining", { count: 3 })).toBe("3 seats left");
    expect(translate("en", "mobile.experienceYears", { count: 1 })).toBe("1 year");
    expect(translate("te", "mobile.experienceYears", { count: 1 })).toBe("1 సంవత్సరం");
    expect(translate("te", "mobile.experienceYears", { count: 12 })).toBe("12 సంవత్సరాలు");
  });
});
