export const APP_NAME = "BSeva";

export const ROLES = ["customer", "pujari", "head_pujari", "admin", "super_admin"] as const;
export type Role = (typeof ROLES)[number];

export const CUSTOMER_ROLES = ["customer"] as const;
export const PUJARI_ROLES = ["pujari", "head_pujari"] as const;
export const ADMIN_ROLES = ["admin", "super_admin"] as const;

export function isCustomerRole(role: string | null | undefined): boolean {
  return role === "customer";
}

export function isPujariRole(role: string | null | undefined): boolean {
  return role === "pujari" || role === "head_pujari" || role === "priest";
}

export function isAdminRole(role: string | null | undefined): boolean {
  return role === "admin" || role === "super_admin";
}

export {
  clampHeadRatingStars,
  filterHeadRatingHistory,
  filterHeadRatingPujaris,
  headRatingPujariSubtitle,
  resolveHeadRatingPujariName,
  validateHeadRatingSubmission,
  type HeadRatingPujari,
  type HeadRatingRecord,
  type HeadRatingSort,
} from "./headRatings";

export {
  ADMIN_ASSIGNMENT_FILTERS,
  ADMIN_BOOKING_STATUS_FILTERS,
  ADMIN_DATE_RANGE_FILTERS,
  adminBookingLast30Range,
  ADMIN_CUSTOMER_BLOCKED_FILTERS,
  ADMIN_PAYMENT_STATUS_FILTERS,
  ADMIN_PUJARI_STATUS_FILTERS,
  chipSelectionValue,
  DEFAULT_ADMIN_PAGE_SIZE,
  adminBookingCanAssign,
  adminBookingDisplayStatus,
  adminBookingNeedsAttention,
  filterPujariRoles,
  filterServiceCategories,
  formatIndianPhone,
  matchesServiceSearch,
  normalizeIndianMobile,
  personLocation,
  pujariDisplayStatus,
  validateAdminCustomerForm,
  validateAdminPujariForm,
  validateAdminTempleForm,
  validateGstPercent,
} from "./adminQa";

export { PUJARI_MARKER_ANCHOR, PUJARI_MARKER_SIZE, PUJARI_MARKER_SVG, PUJARI_MARKER_URL } from "./pujariMarker";

export const BOOKING_STATUSES = [
  "pending",
  "pending_acceptance",
  "confirmed",
  "in_progress",
  "completed",
  "cancelled",
  "rejected",
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const ACTIVE_BOOKING_STATUSES = [
  "pending",
  "pending_acceptance",
  "confirmed",
  "in_progress",
] as const;

export const DONE_BOOKING_STATUSES = ["completed", "cancelled", "rejected", "refunded"] as const;

export const LANGS = ["en", "hi", "te", "mr", "ta", "kn", "ml"] as const;
export type LangCode = (typeof LANGS)[number];

export const PREFERRED_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "te", label: "తెలుగు" },
  { code: "hi", label: "हिन्दी" },
  { code: "mr", label: "मराठी" },
  { code: "ta", label: "தமிழ்" },
  { code: "kn", label: "ಕನ್ನಡ" },
  { code: "ml", label: "മലയാളം" },
] as const;

export function isLangCode(code: string | null | undefined): code is LangCode {
  return !!code && (LANGS as readonly string[]).includes(code);
}

/** Permissions a Super Admin may assign to an Admin (mirrors backend/app/rbac.py ADMIN_ASSIGNABLE). */
export const ADMIN_PERMISSIONS = [
  "view_customers",
  "create_customers",
  "edit_customers",
  "view_pujaris",
  "create_pujaris",
  "edit_pujaris",
  "approve_pujaris",
  "verify_pujaris",
  "block_pujaris",
  "view_temples",
  "manage_temples",
  "view_services",
  "manage_services",
  "view_recommendations",
  "manage_recommendations",
  "view_samagri",
  "manage_samagri",
  "view_bookings",
  "manage_bookings",
  "view_virtual_puja",
  "manage_virtual_puja",
  "view_seva_events",
  "manage_seva_events",
  "view_muhurtham",
  "manage_muhurtham",
  "view_invoices",
  "manage_invoices",
  "view_payments",
  "view_pricing",
  "manage_pricing",
  "view_reviews",
  "manage_reviews",
  "view_promotions",
  "manage_promotions",
  "manage_support",
  "manage_legal",
] as const;

/** Super Admin only — never assignable, never effective for an Admin (backend SUPER_ADMIN_ONLY). */
export const SUPER_ADMIN_ONLY_PERMISSIONS = [
  "manage_admins",
  "manage_settlements",
  "view_reports",
  "view_financials",
  "manage_config",
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

/** News and Food. Even a Super Admin has these only when the owner account gave access (backend app/sections.py). */
export const SECTION_PERMISSIONS: readonly string[] = ["view_news", "manage_news", "view_food", "manage_food", "manage_sections"];

/** Must match app/sections.py: what GET /admin/sections returns. */
export type SectionKey = "news" | "food";
export type SectionsOverview = {
  sections: { key: SectionKey; label: string; live: boolean }[];
  admins: { id: string; name: string; email: string; is_owner: boolean; sections: SectionKey[] }[];
  authenticator_ready: boolean;
  food_commission_set: boolean;
};
export type SectionsDraft = Record<SectionKey, { live: boolean; admins: string[] }>;

export function sectionsDraft(o: SectionsOverview): SectionsDraft {
  const one = (key: SectionKey) => ({
    live: o.sections.some((s) => s.key === key && s.live),
    admins: o.admins.filter((a) => !a.is_owner && a.sections.includes(key)).map((a) => a.id).sort(),
  });
  return { news: one("news"), food: one("food") };
}

export function toggleSectionAdmin(draft: SectionsDraft, key: SectionKey, id: string): SectionsDraft {
  const { live, admins } = draft[key];
  const next = admins.includes(id) ? admins.filter((a) => a !== id) : [...admins, id].sort();
  return { ...draft, [key]: { live, admins: next } };
}

export function hasAdminPermission(
  role: string | null | undefined,
  permissions: string[] | null | undefined,
  needed?: string | string[]
): boolean {
  if (role === "super_admin") {
    const wanted = needed ? [needed].flat() : [];
    const sectionOnly = wanted.length > 0 && wanted.every((p) => SECTION_PERMISSIONS.includes(p));
    return !sectionOnly || wanted.some((p) => (permissions || []).includes(p));
  }
  if (role !== "admin") return false;
  if (!needed || (Array.isArray(needed) && needed.length === 0)) return true;
  const have = permissions || [];
  const list = Array.isArray(needed) ? needed : [needed];
  return list.some((p) => have.includes(p));
}

export const CALENDARS = ["lunar", "solar"] as const;
export type CalendarPref = (typeof CALENDARS)[number];

export function normalizeCalendarPref(value?: string | null): CalendarPref {
  return value === "lunar" ? "lunar" : "solar";
}

export const TERMS_VERSION = "2026-01";
export const PRIVACY_VERSION = "2026-01";

export const REGISTRATION_CONSENT_LABEL =
  "I agree to the BSeva Terms & Conditions and Privacy Policy and consent to BSeva collecting, storing and processing the information I provide for operating the platform and providing requested services.";

export const PUJARI_FINAL_CONSENT_LABEL =
  "I confirm that the information and documents submitted are accurate and I agree to the BSeva Terms & Conditions, Privacy Policy and applicable Pujari verification requirements.";

export const PUJARI_QUALS = [
  { id: "panchadasha", label: "Panchadasha Karma" },
  { id: "kriya_kovida", label: "Kriya Kovida" },
  { id: "vidya_visharada", label: "Vidya Visharada" },
] as const;

export const PUJARI_LANGS = ["Sanskrit", "Hindi", "English", "Telugu", "Kannada", "Tamil", "Marathi"] as const;
export const PUJARI_SPECS = [
  "Satyanarayan Puja",
  "Gruha Pravesam",
  "Wedding",
  "Brahmana Wedding",
  "Homalu",
  "Vastu Shanti",
  "Namkaran",
  "Upanayanam",
  "Santhulu",
  "Pitru Karma",
  "Alankaram",
] as const;
/** Backend Literal: smartha | madhwa | vaishnava */
export const SAMPRADAYA_OPTS = ["smartha", "madhwa", "vaishnava"] as const;
export const PUJARI_DOC_TYPES = [
  { id: "identity", label: "Aadhaar (Required)" },
  { id: "driving_licence", label: "Driving Licence" },
  { id: "certificate", label: "Professional Certificate" },
  { id: "supporting", label: "Additional Documents" },
] as const;
export const CUSTOMER_SUPPORT_CATS = [
  "booking",
  "payment",
  "cancellation_refund",
  "puja_seva",
  "samagri",
  "rescheduling",
  "technical",
  "other",
] as const;
export const PUJARI_SUPPORT_CATS = [
  "booking",
  "payment",
  "puja_seva",
  "pujari",
  "samagri",
  "technical",
  "other",
] as const;

/** My Bookings filters. `labelKey` is the translated label; `label` is the English text. */
export const BOOKING_TYPE_FILTERS = [
  { id: "all", label: "All", labelKey: "seva.filter.all" },
  { id: "bookings", label: "Puja Bookings", labelKey: "seva.filter.pujaBookings" },
  { id: "seva_puja", label: "Group Puja", labelKey: "seva.filter.groupPuja" },
  { id: "chadhava", label: "Chadhava", labelKey: "seva.filter.chadhava" },
  { id: "pravachan", label: "Pravachan", labelKey: "seva.filter.pravachan" },
] as const;

/** My Bookings filter that shows one seva type. */
export function sevaTypeFilter(serviceType?: string | null): string {
  return serviceType === "chadhava" || serviceType === "pravachan" ? serviceType : "seva_puja";
}

export function sevaTypeLabel(serviceType?: string | null): string {
  const id = sevaTypeFilter(serviceType);
  return BOOKING_TYPE_FILTERS.find((f) => f.id === id)?.label || "Group Puja";
}

/** Translation key for a seva's type ("Group Puja", "Chadhava", "Pravachan"). */
export function sevaTypeLabelKey(serviceType?: string | null): string {
  const id = sevaTypeFilter(serviceType);
  return BOOKING_TYPE_FILTERS.find((f) => f.id === id)?.labelKey || "seva.filter.groupPuja";
}

/** "₹2,128" for whole rupees, "₹2,128.40" otherwise (never one decimal). */
export function rupees(paise: number | null | undefined): string {
  const n = Math.round(Number(paise || 0)) / 100;
  const frac = Number.isInteger(n) ? 0 : 2;
  return `₹${n.toLocaleString("en-IN", { minimumFractionDigits: frac, maximumFractionDigits: frac })}`;
}

/** Pujari dakshina for a puja: "₹X Standard · ₹Y Premium", or just "₹X" when there is no Premium price. */
export function dakshinaLabel(
  standardPaise: number | null | undefined,
  premiumPaise: number | null | undefined,
  t: (key: string) => string
): string {
  if (premiumPaise == null) return rupees(standardPaise);
  return `${rupees(standardPaise)} ${t("booking.standard")} · ${rupees(premiumPaise)} ${t("booking.premium")}`;
}

export function dashboardPath(role: string): "/customer" | "/pujari" | "admin-web" {
  if (isAdminRole(role)) return "admin-web";
  if (isPujariRole(role)) return "/pujari";
  return "/customer";
}

/** Map backend/web notification `link` values onto React Native routes. */
export function mapNotificationLinkToMobile(
  link: string | null | undefined,
  app: "consumer" | "admin"
): string {
  const raw = (link || "/").trim() || "/";
  let path = raw;
  try {
    if (raw.startsWith("http://") || raw.startsWith("https://")) {
      const u = new URL(raw);
      path = `${u.pathname}${u.search}`;
    }
  } catch {
    path = raw.startsWith("/") ? raw : `/${raw}`;
  }
  if (!path.startsWith("/")) path = `/${path}`;

  const [pathname, search = ""] = path.split("?");
  const qs = search ? `?${search}` : "";

  if (app === "admin") {
    const rest = pathname === "/admin" || pathname.startsWith("/admin/")
      ? pathname.slice("/admin".length) || "/"
      : pathname.startsWith("/bseva-ops")
        ? pathname.replace(/^\/bseva-ops[^/]*/, "") || "/"
        : pathname;
    if (rest === "/" || rest === "") return "/(app)";
    const pujariDetail = rest.match(/^\/pujaris\/([^/]+)$/);
    if (pujariDetail) return `/pujari/${pujariDetail[1]}${qs}`;
    if (rest === "/pujaris") return "/(app)/pujaris";
    const bookingDetail = rest.match(/^\/bookings\/([^/]+)$/);
    if (bookingDetail) return `/booking/${bookingDetail[1]}${qs}`;
    if (rest === "/bookings") return "/(app)/bookings";
    return rest.startsWith("/") ? `${rest}${qs}` : `/${rest}${qs}`;
  }

  const booking = pathname.match(/^\/booking\/([^/]+)$/);
  if (booking) return `/customer/booking/${booking[1]}${qs}`;
  if (pathname === "/my-bookings" || pathname === "/customer/bookings") return `/customer/bookings${qs}`;
  if (pathname === "/customer/notifications") return `/customer/notifications${qs}`;
  if (pathname === "/pujari/notifications") return `/pujari/notifications${qs}`;
  if (pathname === "/pujari/bookings") return `/pujari/jobs${qs}`;
  const pujariBooking = pathname.match(/^\/pujari\/bookings\/([^/]+)$/);
  if (pujariBooking) return `/pujari/booking/${pujariBooking[1]}${qs}`;
  const join = pathname.match(/^\/join\/([^/]+)$/);
  if (join) return `/join/${join[1]}${qs}`;
  const service = pathname.match(/^\/services\/([^/]+)$/);
  if (service) return `/service/${service[1]}${qs}`;
  const book = pathname.match(/^\/book\/([^/]+)$/);
  if (book) return `/customer/book/${book[1]}${qs}`;
  if (pathname === "/astrology") return `/customer/astrology${qs}`;
  // Support chats: `/customer/support/{id}` and `/pujari/support/{id}` open the chat; an older
  // `/customer/support?ticket={id}` link opens the same chat.
  const supportChat = pathname.match(/^\/(customer|pujari)\/support\/([^/]+)$/);
  if (supportChat) return `/${supportChat[1]}/support/${supportChat[2]}${qs}`;
  const supportList = pathname.match(/^\/(customer|pujari)\/support$/);
  if (supportList) {
    // No URLSearchParams.get: React Native's URL polyfill does not implement it.
    const ticket = search.match(/(?:^|&)ticket=([^&]+)/)?.[1];
    return ticket ? `/${supportList[1]}/support/${ticket}` : `/${supportList[1]}/support${qs}`;
  }
  if (pathname === "/customer" || pathname.startsWith("/customer/")) return `${pathname}${qs}`;
  if (pathname === "/pujari" || pathname.startsWith("/pujari/")) return `${pathname}${qs}`;
  return `${pathname}${qs}`;
}

export function parseApiError(detail: unknown, fallback = "Request failed"): { message: string; code?: string } {
  if (typeof detail === "string" && detail.trim()) return { message: detail };
  if (Array.isArray(detail)) {
    const msgs = detail.map((d: { msg?: string; message?: string }) => d?.msg || d?.message).filter(Boolean) as string[];
    return { message: msgs.join(", ") || fallback, code: "VALIDATION" };
  }
  if (detail && typeof detail === "object") {
    const d = detail as { code?: string; message?: string; msg?: string };
    return { message: (d.message || d.msg || fallback).trim() || fallback, code: d.code };
  }
  return { message: fallback };
}

export function formatApiError(detail: unknown, fallback = "Request failed"): string {
  return parseApiError(detail, fallback).message;
}

export { displayTokenLabel, translatedTokenLabel } from "./displayLabels";

export {
  BOOKING_TIME_SLOTS,
  MUHURTA_TIME_SLOTS,
  bookingLeadHint,
  bookingLeadHintKey,
  bookingLeadNotice,
  defaultBookingSlot,
  earliestBookingInstant,
  isBookingDateTimeBeforeLead,
  isCalendarDayBeforeLead,
  isCalendarDayDisabled,
} from "./bookingLeadTime";
export {
  DEFAULT_BOOKING_SLOTS,
  bookingEndTime,
  bookingSlotGroups,
  formatSlotDate,
  formatSlotTime,
  isSlotTooSoon,
  normalizeBookingSlots,
  type BookingSlotConfig,
  type BookingSlotPeriod,
} from "./bookingSlots";
export { isDeathRelatedService } from "./serviceCategories";
export {
  DEFAULT_SEVA_SERVICE_TYPE,
  SEVA_SERVICE_TYPES,
  buildServicesApiQuery,
  buildServicesSearch,
  enabledSevaServiceTypes,
  isPujaService,
  isSevaServiceType,
  pujaServicesOnly,
  resolveSevaServiceType,
  servicesOfType,
  servicesPathForType,
  splitAvailableUpcoming,
  type SevaConfigFlags,
  type SevaServiceType,
} from "./serviceDiscovery";
export { VIRTUAL_COUNTRIES } from "./virtualCountries";
export {
  CUSTOMER_BOOKABLE_PACKAGES,
  PHONE_COUNTRY_CODES,
  RECURRING_OPTIONS,
  buildCreateBookingPayload,
  composePhysicalServiceAddress,
  customerBookablePackages,
  formatDisplayAddress,
  savedAddressLines,
  toE164,
  virtualPujaCity,
  virtualPujaLocationLabel,
  type CustomerBookablePackage,
} from "./bookingParity";
export {
  PUJARI_SPECIALIZATIONS,
  mergeSpecializations,
  specializationKey,
  type PujariSpecialization,
} from "./pujariSpecializations";
export { dateInputToIsoEnd, dateInputToIsoStart } from "./isoDateBounds";
export {
  ASSIGN_SORT_OPTIONS,
  formatPujariDistance,
  pujariMatchesQuery,
  searchAndSortPujaris,
  type AssignablePujari,
  type AssignSort,
} from "./pujariAssign";
export {
  DEFAULT_START_CODE_MINUTES,
  PUJARI_JOB_SEGMENTS,
  bookingStartAt,
  hasBookingStarted,
  indiaIsoDate,
  isExpiredBooking,
  isPujaDayOver,
  isStartCodeOpen,
  isTerminalBookingStatus,
  isUpcomingBooking,
  matchesPujariJobSegment,
  pujariBookingDisplayStatus,
  startCodeOpensAt,
  type PujariJobSegment,
} from "./bookingSchedule";
export { priestShare, pujariEarningsStats, settlementAmountPaise } from "./pujariEarnings";
export {
  EMPTY_PROMO_BANNER,
  EMPTY_PROMO_POPUP,
  PROMO_AUDIENCES,
  PROMO_PLACEMENTS,
  promoBannerBody,
  promoPopupBody,
  validatePromoBanner,
  validatePromoPopup,
  type PromoBannerForm,
  type PromoPopupForm,
} from "./promoParity";
export {
  EMPTY_SUPPORT_TICKET,
  SUPPORT_CATEGORIES,
  SUPPORT_CONTACT_SOURCES,
  SUPPORT_ESCALATIONS,
  SUPPORT_NOTE_KINDS,
  SUPPORT_PRIORITIES,
  SUPPORT_REPORTER_TYPES,
  SUPPORT_RESOLUTIONS,
  TICKET_STATUSES,
} from "./supportTicketForm";
export {
  CHAVA_SEVA_CODE,
  CHAVA_SEVA_LEVEL,
  MAX_PUJARI_LEVEL,
  PRAVACHANA_SEVA_CODE,
  PRAVACHANA_SEVA_LEVEL,
  assignmentEligibilityLead,
  clampServiceRequiredLevel,
  isSpecializedPujariLevel,
  priestCoversService,
  pujariAlreadyHoldsRole,
  pujariCanSelectRole,
} from "./pujariLevels";
export {
  adminServiceActivationError,
  buildAdminServicePayload,
  emptyAdminServiceForm,
  emptyServiceCategoryForm,
  paiseFromRupees,
  parseAliasList,
  rupeesField,
  slugFromName,
  uniqueServiceSlug,
  type AdminServiceForm,
} from "./serviceForm";
export {
  buildReportSheetTables,
  reportWorkbookFilename,
  type ReportCell,
  type ReportSheetTable,
  type ReportWorkbookData,
} from "./reportSheets";
export {
  DEFAULT_PANCHANG_CALENDAR,
  addDaysToIsoDate,
  isSameIsoDate,
  isTodayIsoDate,
  parseIsoDateLocal,
  todayIsoDate,
} from "./panchangDates";
export {
  formatIsoDateDdMmYyyy,
  formatLunarPanchangDate,
  formatPanchangDateSubtitle,
  formatPanchangSelectedDate,
  formatSolarMonthLabel,
  formatSolarPanchangDate,
  isoDateFromLocalDate,
  localDateFromIso,
  panchangApiCalendarParam,
  type PanchangCalendarType,
  type PanchangDateParts,
} from "./panchangDisplay";

// Legal documents shown on the website and in the apps (one source, same text everywhere).
export * from "./legal";

// Missing pujari profile fields -> translated names (web, app and admin).
export { isPujariFieldMissing, PUJARI_MISSING_LABEL_KEYS, pujariMissingLabelKeys } from "./pujariMissing";
export * from "./headBookings";

export * from "./news";

export * from "./food";
