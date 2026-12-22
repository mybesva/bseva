import { describe, expect, it } from "vitest";
import { headBookingLimit, headBookingStanding, headPujariDistance, type HeadBooking } from "./headBookings";

const t = (key: string, vars?: Record<string, string | number>) => [key.replace("head.pujas.", ""), ...Object.values(vars || {})].join(":");
const puja = (x: Partial<HeadBooking> = {}): HeadBooking => ({
  id: "1", booking_number: "B1", booking_date: "2027-01-01", start_time: "10:00", status: "pending_acceptance", needs_pujari: true,
  assigned_to_me: false, assigned_by_me: false, asked_pujaris: 0, can_change: true, can_take: true, verified_for_puja: true, ...x,
});

describe("headBookings", () => {
  it("says where a puja stands", () => {
    expect(headBookingStanding(puja({ asked_pujaris: 3 }), t)).toBe("asked:3");
    expect(headBookingStanding(puja(), t)).toBe("noneAsked");
    expect(headBookingStanding(puja({ needs_pujari: false, pujari_name: "Ram" }), t)).toBe("waiting:Ram");
    expect(headBookingStanding(puja({ needs_pujari: false, pujari_name: "Ram", status: "confirmed" }), t)).toBe("accepted:Ram");
    expect(headBookingStanding(puja({ needs_pujari: false, assigned_to_me: true }), t)).toBe("waitingYou");
    expect(headBookingStanding(puja({ status: "in_progress", needs_pujari: false }), t)).toBe("inProgress");
  });
  it("explains missing buttons", () => {
    expect(headBookingLimit(puja({ can_change: false }), t)).toBe("locked");
    expect(headBookingLimit(puja({ verified_for_puja: false }), t)).toBe("notVerified");
    expect(headBookingLimit(puja(), t)).toBeNull();
  });
  it("formats distance", () => {
    expect(headPujariDistance(9.27, t)).toBe("kmAway:9.3");
    expect(headPujariDistance(48.6, t)).toBe("kmAway:49");
    expect(headPujariDistance(null, t)).toBe("noDistance");
  });
});
