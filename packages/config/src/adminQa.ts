/** Shared admin QA helpers — validation, filters, chip selection. */

export const ADMIN_BOOKING_STATUS_FILTERS = [
  { id: "", label: "All Statuses" },
  { id: "pending", label: "Pending" },
  { id: "pending_acceptance", label: "Pending Acceptance" },
  { id: "confirmed", label: "Confirmed" },
  { id: "in_progress", label: "In Progress" },
  { id: "completed", label: "Completed" },
  { id: "cancelled", label: "Cancelled" },
  { id: "rejected", label: "Rejected" },
  { id: "awaiting_payment", label: "Awaiting Payment" },
  { id: "needs_reassignment", label: "Needs Reassignment" },
  { id: "waiting_pujari", label: "Waiting for Pujari Response" },
  { id: "needs_assignment", label: "Needs Pujari Assignment" },
  { id: "date_passed", label: "Puja Date Passed" },
  { id: "confirmed_upcoming", label: "Confirmed (Upcoming)" },
  { id: "not_completed", label: "Puja Not Marked Complete" },
] as const;

/** Status for admin lists: a pending booking nobody has been asked to take reads "No pujari assigned". */
export function adminBookingDisplayStatus(booking: {
  status: string;
  pujari_id?: string | null;
  has_open_offer?: boolean;
  /** From the admin API: the puja day is over and no pujari confirmed it. */
  date_passed?: boolean | null;
}): string {
  if (booking.date_passed) return "date_passed";
  const pending = booking.status === "pending" || booking.status === "pending_acceptance";
  return pending && !booking.pujari_id && booking.has_open_offer === false ? "no_pujari_assigned" : booking.status;
}

type AssignableBooking = {
  status: string;
  pujari_id?: string | null;
  needs_reassignment?: boolean | null;
  /** From the admin booking list: the backend's rule, which also checks the puja date. */
  can_assign?: boolean | null;
  needs_attention?: boolean | null;
};

const ASSIGNABLE_STATUSES = ["pending", "pending_acceptance", "confirmed"];

/** Whether an admin may (re)assign a pujari. Cancelled, completed, in-progress, unpaid and past bookings may not. */
export function adminBookingCanAssign(booking: AssignableBooking): boolean {
  if (typeof booking.can_assign === "boolean") return booking.can_assign;
  // Older API without the flag: same status rule, minus the date check the server still enforces.
  return (
    ASSIGNABLE_STATUSES.includes(booking.status) ||
    (booking.status === "rejected" && Boolean(booking.needs_reassignment))
  );
}

/** An assignable booking that still needs an admin: no pujari yet, or the pujari dropped out. */
export function adminBookingNeedsAttention(booking: AssignableBooking): boolean {
  if (typeof booking.needs_attention === "boolean") return booking.needs_attention;
  return (
    adminBookingCanAssign(booking) &&
    (!booking.pujari_id || Boolean(booking.needs_reassignment) || booking.status === "rejected")
  );
}

export const ADMIN_ASSIGNMENT_FILTERS = [
  { id: "", label: "All Assignments" },
  { id: "unassigned", label: "Needs Assignment" },
  { id: "assigned", label: "Assigned" },
] as const;

export const ADMIN_DATE_RANGE_FILTERS = [
  { id: "", label: "All Dates" },
  { id: "last_30", label: "Last 30 Days" },
  { id: "custom", label: "Between Dates" },
] as const;

/** ISO date strings for admin booking list “last 30 days” filter (matches web). */
export function adminBookingLast30Range(): { from: string; to: string } {
  const to = new Date();
  const from = new Date();
  from.setDate(from.getDate() - 29);
  const iso = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return { from: iso(from), to: iso(to) };
}

export const ADMIN_CUSTOMER_BLOCKED_FILTERS = [
  { id: "", label: "All" },
  { id: "false", label: "Active" },
  { id: "true", label: "Blocked" },
] as const;

export const ADMIN_PUJARI_STATUS_FILTERS = [
  { id: "", label: "All" },
  { id: "pending", label: "Pending" },
  { id: "approved", label: "Approved" },
  { id: "correction_required", label: "Correction" },
  { id: "head_pujari", label: "Head Pujari" },
  { id: "rejected", label: "Rejected" },
  { id: "blocked", label: "Blocked" },
] as const;

/** Default page size for admin list screens (matches web AdminPager). */
export const DEFAULT_ADMIN_PAGE_SIZE = 10;

export function personLocation(u: {
  location?: string;
  location_label?: string;
  city?: string;
  district?: string;
  state?: string;
}) {
  const parts = [u.location_label, u.city, u.district, u.state, u.location]
    .map((s) => String(s || "").trim())
    .filter(Boolean);
  const unique = [...new Set(parts)];
  return unique.join(", ") || "—";
}

export function formatIndianPhone(raw: string | null | undefined): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 10) return `+91 ${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return `+91 ${digits.slice(2)}`;
  return raw?.trim() || "—";
}

export function pujariDisplayStatus(u: { blocked?: boolean; verification_status?: string | null }) {
  if (u.blocked) return "blocked";
  return u.verification_status || "pending";
}

export const ADMIN_PAYMENT_STATUS_FILTERS = [
  { id: "", label: "All" },
  { id: "paid", label: "Paid" },
  { id: "pending", label: "Pending" },
  { id: "failed", label: "Failed" },
  { id: "refunded", label: "Refunded" },
] as const;

/** Treat empty string as a valid single-select chip value (e.g. "All"). */
export function chipSelectionValue(value: string | string[] | undefined | null): Set<string> {
  if (Array.isArray(value)) return new Set(value);
  if (typeof value === "string") return new Set([value]);
  return new Set();
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeIndianMobile(raw: string): string | null {
  let digits = String(raw || "").replace(/\D/g, "");
  if (digits.length > 10 && digits.startsWith("91")) digits = digits.slice(-10);
  else if (digits.length > 10) digits = digits.slice(-10);
  if (!/^[6-9]\d{9}$/.test(digits)) return null;
  return digits;
}

export function validateAdminCustomerForm(input: {
  name: string;
  email: string;
  phone: string;
  password: string;
  location: string;
}): Record<string, string> {
  const errors: Record<string, string> = {};
  const name = input.name.trim();
  const email = input.email.trim();
  const phone = normalizeIndianMobile(input.phone);
  const password = input.password;
  const location = input.location.trim();

  if (name.length < 2) errors.name = "Enter the customer name.";
  if (!email) errors.email = "Enter a valid email address.";
  else if (!EMAIL_RE.test(email)) errors.email = "Enter a valid email address.";
  if (!phone) errors.phone = "Enter a valid phone number.";
  if (password.length < 8) errors.password = "Password must be at least 8 characters.";
  if (!location) errors.location = "Location is required.";

  return errors;
}

export function validateAdminPujariForm(input: {
  name: string;
  email: string;
  phone: string;
  password: string;
  location: string;
  requested_level: number;
}): Record<string, string> {
  const errors = validateAdminCustomerForm({
    name: input.name,
    email: input.email,
    phone: input.phone,
    password: input.password,
    location: input.location,
  });
  const level = Number(input.requested_level);
  if (!Number.isFinite(level) || level < 1 || level > 6) {
    errors.requested_level = "Select a valid level.";
  }
  return errors;
}

export function validateAdminTempleForm(input: {
  name: string;
  state: string;
  pincode: string;
  deity: string;
  contactPhone: string;
}): Record<string, string> {
  const errors: Record<string, string> = {};
  if (input.name.trim().length < 2) errors.name = "Name is required.";
  if (!input.state.trim()) errors.state = "State is required.";
  if (!/^\d{6}$/.test(input.pincode.trim())) errors.pincode = "Enter a valid 6-digit pincode.";
  if (!input.deity.trim()) errors.deity = "Deity is required.";
  if (!normalizeIndianMobile(input.contactPhone)) errors.contactPhone = "Enter a valid contact phone.";
  return errors;
}

export function validateGstPercent(raw: string): string | null {
  const n = Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 0 || n > 100) return "Enter a GST percentage between 0 and 100.";
  return null;
}

export function filterPujariRoles<T extends { level?: number; title?: string; summary?: string; examples?: string[] }>(
  rows: T[],
  query: string
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((role) => {
    const hay = [
      role.title,
      role.summary,
      role.level != null ? `level ${role.level}` : "",
      ...(role.examples || []),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

export function filterServiceCategories<T extends { name?: string; slug?: string; description?: string }>(
  rows: T[],
  query: string
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((c) => {
    const hay = `${c.name || ""} ${c.slug || ""} ${c.description || ""}`.toLowerCase();
    return hay.includes(q);
  });
}

export function matchesServiceSearch(
  service: { name?: string; slug?: string; search_aliases?: string[]; search_aliases_text?: string },
  query: string
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const aliases = Array.isArray(service.search_aliases)
    ? service.search_aliases.join(" ")
    : String(service.search_aliases_text || "");
  const hay = `${service.name || ""} ${service.slug || ""} ${aliases}`.toLowerCase();
  return hay.includes(q);
}
