import { isExpiredBooking } from "./bookingSchedule";

export function priestShare(b: {
  pujari_payable_paise?: number | null;
  base_price_paise?: number | null;
  platform_fee_paise?: number | null;
}): number {
  if (b.pujari_payable_paise != null) return Number(b.pujari_payable_paise);
  return Math.max(0, Number(b.base_price_paise || 0) - Number(b.platform_fee_paise || 0));
}

export function settlementAmountPaise(s: {
  settlement_amount_paise?: number | null;
  amount_paise?: number | null;
  pujari_amount_paise?: number | null;
}): number {
  return Number(s.settlement_amount_paise || s.amount_paise || s.pujari_amount_paise || 0);
}

/**
 * The one Dakshina rule for the pujari's Home card and Earnings (web and app): completed pujas, pujas in
 * progress, and confirmed pujas not yet expired. A confirmed puja that expired without being started
 * (`isExpiredBooking`, shown as Expired / Date passed in Bookings) is left out: no Dakshina is paid for it.
 * "This month" is by the puja's date (YYYY-MM-DD), so it does not depend on the device's time zone.
 */
export function pujariEarningsStats(
  bookings: Array<{
    status?: string;
    booking_date?: string | null;
    start_time?: string | null;
    pujari_payable_paise?: number | null;
    base_price_paise?: number | null;
    platform_fee_paise?: number | null;
  }>,
  settlements: Array<{
    status?: string;
    settlement_amount_paise?: number | null;
    amount_paise?: number | null;
    pujari_amount_paise?: number | null;
  }>,
  now = new Date()
) {
  const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  let thisMonth = 0;
  let completed = 0;
  let pending = 0;
  const rows: typeof bookings = [];
  for (const b of bookings) {
    const status = String(b.status || "");
    if (!["completed", "confirmed", "in_progress"].includes(status)) continue;
    if (status === "confirmed" && isExpiredBooking(status, b.booking_date, b.start_time, now)) continue;
    const share = priestShare(b);
    if (String(b.booking_date || "").slice(0, 7) === monthKey) thisMonth += share;
    if (status === "completed") {
      completed += share;
      rows.push(b);
    } else {
      pending += share;
    }
  }
  const settled = settlements
    .filter((s) => s.status === "paid" || s.status === "settled")
    .reduce((sum, s) => sum + settlementAmountPaise(s), 0);
  const settlementPending = settlements
    .filter((s) => s.status === "pending" || s.status === "held" || s.status === "eligible")
    .reduce((sum, s) => sum + settlementAmountPaise(s), 0);
  return { thisMonth, completed, pending, settled, settlementPending, rows: rows.slice(0, 40) };
}
