import { describe, expect, it } from "vitest";
import { pujariEarningsStats, priestShare } from "./pujariEarnings";

describe("pujariEarnings", () => {
  it("prefers pujari_payable_paise", () => {
    expect(priestShare({ pujari_payable_paise: 900, base_price_paise: 1000, platform_fee_paise: 50 })).toBe(900);
  });

  it("computes this-month, completed, pending, and settlement buckets", () => {
    const stats = pujariEarningsStats(
      [
        { status: "completed", booking_date: "2026-09-10", pujari_payable_paise: 1000 },
        { status: "confirmed", booking_date: "2026-09-22", pujari_payable_paise: 400 },
        { status: "in_progress", booking_date: "2026-08-01", pujari_payable_paise: 200 },
      ],
      [
        { status: "paid", amount_paise: 300 },
        { status: "pending", settlement_amount_paise: 150 },
      ],
      new Date("2026-09-20T12:00:00")
    );
    expect(stats.thisMonth).toBe(1400);
    expect(stats.completed).toBe(1000);
    expect(stats.pending).toBe(600);
    expect(stats.settled).toBe(300);
    expect(stats.settlementPending).toBe(150);
  });

  it("leaves out confirmed pujas whose start passed without being started, keeps ones in progress", () => {
    const now = new Date("2026-12-16T12:00:00");
    const stats = pujariEarningsStats(
      [
        { status: "completed", booking_date: "2026-12-02", start_time: "09:00:00", pujari_payable_paise: 1000 },
        // Date passed, never started: shown as expired, no Dakshina.
        { status: "confirmed", booking_date: "2026-12-05", start_time: "10:00:00", pujari_payable_paise: 5000 },
        // Started this morning, not finished yet.
        { status: "in_progress", booking_date: "2026-12-16", start_time: "09:00:00", pujari_payable_paise: 700 },
        // Later this month.
        { status: "confirmed", booking_date: "2026-12-28", start_time: "07:00:00", pujari_payable_paise: 200 },
        // Next month, and statuses that never earn.
        { status: "confirmed", booking_date: "2027-01-03", start_time: "07:00:00", pujari_payable_paise: 400 },
        { status: "cancelled", booking_date: "2026-12-20", start_time: "07:00:00", pujari_payable_paise: 900 },
        { status: "pending_acceptance", booking_date: "2026-12-21", start_time: "07:00:00", pujari_payable_paise: 900 },
      ],
      [],
      now
    );
    expect(stats.thisMonth).toBe(1000 + 700 + 200);
    expect(stats.completed).toBe(1000);
    expect(stats.pending).toBe(700 + 200 + 400);
  });

  it("counts a puja on the 1st in its own month", () => {
    const stats = pujariEarningsStats(
      [{ status: "completed", booking_date: "2026-12-01", pujari_payable_paise: 500 }],
      [],
      new Date("2026-12-10T12:00:00")
    );
    expect(stats.thisMonth).toBe(500);
  });
});
