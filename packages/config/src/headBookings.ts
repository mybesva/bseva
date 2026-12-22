/** Head Pujari "All Pujas": what GET /head/bookings returns and the line shown under each puja (website and app). */

export type HeadBookingTab = "needs" | "mine" | "others";
export const HEAD_BOOKING_TABS: HeadBookingTab[] = ["needs", "mine", "others"];

export type HeadBooking = {
  id: string;
  booking_number: string;
  service_name?: string | null;
  booking_date: string;
  start_time: string;
  duration_minutes?: number | null;
  mode?: string | null;
  package_type?: string | null;
  /** Area only: a Head Pujari never gets the customer's name, phone, address or prices here. */
  area?: string | null;
  status: string;
  needs_pujari: boolean;
  pujari_name?: string | null;
  assigned_to_me: boolean;
  assigned_by_me: boolean;
  asked_pujaris: number;
  can_change: boolean;
  can_take: boolean;
  verified_for_puja: boolean;
};

export type HeadBookingList = {
  items: HeadBooking[];
  total: number;
  counts: Record<HeadBookingTab, number>;
};

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** Where this puja stands, in one line. */
export function headBookingStanding(b: HeadBooking, t: Translate): string {
  if (b.status === "in_progress") return t("head.pujas.inProgress");
  if (b.needs_pujari) {
    return b.asked_pujaris > 0 ? t("head.pujas.asked", { count: b.asked_pujaris }) : t("head.pujas.noneAsked");
  }
  const waiting = b.status === "pending" || b.status === "pending_acceptance";
  if (b.assigned_to_me) return waiting ? t("head.pujas.waitingYou") : t("head.pujas.yours");
  return t(waiting ? "head.pujas.waiting" : "head.pujas.accepted", { name: b.pujari_name || "" });
}

/** Why a button is missing, or null when nothing needs explaining. */
export function headBookingLimit(b: HeadBooking, t: Translate): string | null {
  if (b.status === "in_progress") return null;
  if (!b.can_change) return t("head.pujas.locked");
  if (!b.verified_for_puja) return t("head.pujas.notVerified");
  return null;
}

/** "9.3 km away" in the reader's language. */
export function headPujariDistance(km: number | null | undefined, t: Translate): string {
  if (km == null || !Number.isFinite(km)) return t("head.pujas.noDistance");
  return t("head.pujas.kmAway", { km: km < 10 ? km.toFixed(1) : Math.round(km) });
}
