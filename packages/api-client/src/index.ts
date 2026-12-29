import { formatApiError, parseApiError, TERMS_VERSION, PRIVACY_VERSION } from "@bseva/config";
import type {
  AdminFoodOrders,
  AdminKitchen,
  AdminKitchenRow,
  CustomerFoodOrder,
  FoodDishText,
  FoodOrderBase,
  FoodOrderRequest,
  FoodPaper,
  FoodStep,
  FoodSummary,
  KitchenEarnings,
  KitchenFields,
  KitchenFoodOrder,
  KitchenListItem,
  KitchenMenu,
  KitchenPayout,
  MyDish,
  MyKitchen,
} from "@bseva/config";
import type { AdminNewsPage, AdminNewsStory, NewsIndex, NewsPage, NewsText, SectionsDraft, SectionsOverview } from "@bseva/config";
import type {
  AuthUser,
  AvailabilityBlock,
  AdminPermissions,
  AppNotification,
  Booking,
  CatalogService,
  CustomerAddress,
  FamilyMember,
  Invoice,
  SevaEvent,
  SevaRegistration,
  ServicePackage,
  LegalPolicy,
  NearbyPujari,
  NavBadges,
  Paginated,
  PujariDocument,
  PujariProfile,
  PublicConfig,
  Quote,
  ValidateBookingStart,
  ServiceCategory,
  SupportTicket,
  TokenOut,
  Wallet,
} from "@bseva/types";

export type CheckoutSession = {
  provider: string;
  environment: "sandbox" | "production";
  order_id: string;
  payment_session_id: string;
  amount_paise: number;
  currency: string;
  expires_at?: string;
  /** The app opens the payment page inside the app (admin setting) instead of on the website. */
  in_app?: boolean;
};

export type PaymentStatus = {
  booking_id: string;
  booking_number: string;
  booking_status: string;
  payment_status: string;
  cancel_policy?: string | null;
  paid: boolean;
  payment_expires_at?: string | null;
  total_paise: number;
  attempt?: { provider: string; status: string; attempt_no: number; provider_status?: string | null; message?: string | null } | null;
};

/** Gateway checkout for an online charge (reschedule fee, consultation, Seva registration, later-date booking pay). */
export type ChargeCheckout = CheckoutSession & { payment_id: string };

/**
 * Returned (alongside the endpoint's normal fields) when the customer wallet is off and an amount is due:
 * nothing is finished until the customer pays this checkout.
 */
export type ChargeRequired = { payment_required?: boolean; checkout?: ChargeCheckout | null };

export type ChargePurpose = "reschedule_fee" | "consultation" | "seva_registration" | "booking_payment" | "food_order";

export type ChargeStatus = {
  payment_id: string;
  purpose: ChargePurpose;
  status: "paid" | "pending" | "failed" | "closed" | "refunded";
  closed_reason?: "abandoned" | "expired" | null;
  refund_reason?: string | null;
  amount_paise: number;
  reference?: string | null;
  booking_id?: string | null;
  consultation_id?: string | null;
  registration_id?: string | null;
  event_id?: string | null;
  food_order_id?: string | null;
  link?: string | null;
  attempt?: { provider?: string; status?: string; attempt_no?: number; provider_status?: string | null; message?: string | null } | null;
};

export type PaymentsConfig = {
  online_enabled: boolean;
  provider: string | null;
  environment: string | null;
  /** False when Super Admin has switched the customer wallet off: customers pay online only. */
  wallet_enabled?: boolean;
};

/** Wallet summary; `customer_wallet_enabled` is false when customers can no longer pay from or top up the wallet. */
export type WalletSummary = Wallet & { customer_wallet_enabled?: boolean; self_topup_enabled?: boolean };

/** Support chat (tickets drawn as chats). Unknown kinds/types must be drawn as plain text, never crash. */
export type SupportChatAuthorKind = "reporter" | "agent" | "bot" | "system" | (string & {});

export type SupportChatAttachment = { name: string; type: string; size?: number | null; url: string };

export type SupportChatEvent = {
  id: string;
  event_type: string;
  body?: string | null;
  created_at?: string | null;
  author?: { kind: SupportChatAuthorKind; name?: string | null } | null;
  message_kind?: "text" | "attachment" | "card" | "quick_replies" | (string & {}) | null;
  attachment?: SupportChatAttachment | null;
  card?: { title: string; subtitle?: string | null; link?: string | null } | null;
  quick_replies?: string[] | null;
  [key: string]: unknown;
};

export type SupportChatSettlement = {
  status?: string | null;
  settlement_amount_paise?: number | null;
  samagri_kit_paise?: number | null;
  payment_method?: string | null;
  payment_reference?: string | null;
  paid_offline_on?: string | null;
  settled_at?: string | null;
  due_date?: string | null;
};

export type SupportChatBooking = {
  id: string;
  booking_number?: string | null;
  service_name?: string | null;
  booking_date?: string | null;
  start_time?: string | null;
  location_label?: string | null;
  status?: string | null;
  settlement?: SupportChatSettlement | null;
};

export type SupportChatSummary = {
  id: string;
  ticket_number?: string | null;
  subject?: string | null;
  status?: string | null;
  status_label?: string | null;
  category?: string | null;
  category_label?: string | null;
  unread_count?: number | null;
  last_message?: { body?: string | null; author_kind?: SupportChatAuthorKind | null; created_at?: string | null } | null;
  last_activity_at?: string | null;
  created_at?: string | null;
  booking_number?: string | null;
  service_name?: string | null;
  can_reply?: boolean | null;
  reopen_until?: string | null;
  rating?: number | null;
  [key: string]: unknown;
};

export type SupportChat = SupportChatSummary & {
  events?: SupportChatEvent[];
  booking?: SupportChatBooking | null;
  team_last_read_at?: string | null;
  reporter_last_read_at?: string | null;
  rating?: number | null;
  feedback?: string | null;
};

export type SupportChatList = {
  items: SupportChatSummary[];
  total?: number;
  page?: number;
  pages?: number;
  counts?: Record<string, number>;
  inbox?: Record<string, number> | null;
};

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 0, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** Account deletion reasons (contract: send the key). */
export const DELETION_REASON_KEYS = [
  "no_longer_using",
  "not_satisfied",
  "privacy",
  "payment_settlement",
  "app_issues",
  "duplicate_account",
  "other",
] as const;
export type DeletionReasonKey = (typeof DELETION_REASON_KEYS)[number];

export type DeletionRequest = {
  id: string;
  state: "requested" | "pending_resolution" | "ready" | "deleted" | "cancelled" | "escalated";
  reason: string;
  explanation: string;
  requested_at: string;
  deadline_at: string;
  cancelled_at: string | null;
  completed_at: string | null;
  message: string;
};

export type DeletionObligationBooking = {
  id: string;
  booking_number: string;
  service_name: string;
  booking_date: string;
  start_time: string;
  status: string;
  kind: "upcoming" | "ongoing" | "unpaid";
  cancellation?: { allowed: boolean; refund_paise: number; fee_paise: number; policy_note: string };
  action?: "reassign" | "close";
};

export type DeletionOverview = {
  account: { role: "customer" | "pujari" | "head_pujari"; email: string; name: string };
  request: DeletionRequest | null;
  reasons: { key: string; label: string }[];
  obligations: {
    bookings: DeletionObligationBooking[];
    wallet_balance_paise: number;
    pending_refunds: number;
    pending_settlement_paise: number;
    blocking: string[];
  };
  retention_notice: string;
};

export const REPORT_REASON_KEYS = [
  "misconduct",
  "no_show",
  "unsafe",
  "fraud",
  "payment",
  "inappropriate_content",
  "other",
] as const;
export type ReportReasonKey = (typeof REPORT_REASON_KEYS)[number];
export type ReportTargetType = "pujari" | "booking" | "customer";

export type UserReport = {
  id: string;
  target_type: ReportTargetType;
  reason: string;
  status: string;
  created_at: string;
  resolution: string | null;
};

/** Self-hosted image CAPTCHA (POST /captcha). The image is a PNG data URI; the answer stays on the server. */
export type CaptchaChallenge = { captcha_id: string; image: string; length: number; expires_in_seconds: number };
export type CaptchaAnswer = { captcha_id?: string; captcha_answer?: string };
export type LoginExtra = { portal?: "customer" | "pujari" | "admin" } & CaptchaAnswer;

/** Which forms show the CAPTCHA, from /config/public. Contact Us and Custom Puja are always true. */
export type CaptchaFlags = {
  contact: boolean;
  custom_puja: boolean;
  customer_register: boolean;
  pujari_register: boolean;
  customer_login: boolean;
  pujari_login: boolean;
};

export function isCaptchaErrorCode(code?: string) {
  return code === "CAPTCHA_REQUIRED" || code === "CAPTCHA_INVALID";
}

export function asArray<T>(data: T[] | { items?: T[] } | unknown): T[] {
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object" && Array.isArray((data as { items?: T[] }).items)) {
    return (data as { items: T[] }).items;
  }
  return [];
}

export type TokenStore = {
  getToken: () => Promise<string | null> | string | null;
  setToken: (token: string | null) => Promise<void> | void;
};

export type ApiClientOptions = {
  getBaseUrl: () => string;
  tokenStore: TokenStore;
  getLocale?: () => string | Promise<string | null | undefined>;
};

export type UploadFile = {
  uri: string;
  name: string;
  type: string;
};

/** Ensure mobile multipart uploads include a backend-accepted image extension. */
export function normalizeUploadFile(file: UploadFile): UploadFile {
  let name = (file.name || "").trim() || "photo.jpg";
  if (!/\.(jpe?g|png|webp)$/i.test(name)) {
    const ext =
      file.type === "image/png" ? ".png" : file.type === "image/webp" ? ".webp" : ".jpg";
    name = name.includes(".") ? `${name}${ext}` : `photo${ext}`;
  }
  const type = file.type?.startsWith("image/") ? file.type : "image/jpeg";
  return { uri: file.uri, name, type };
}

/** Placeholder per seva type when a service has no image of its own (same files as the web). */
const SEVA_TYPE_DEFAULT_IMAGE: Record<string, string> = {
  chadhava: "/images/seva/chadhava-offering.webp",
  pravachan: "/images/seva/pravachan-discourse.webp",
};

function joinUrl(base: string, path: string) {
  const b = base.replace(/\/$/, "");
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${b}${p}`;
}

export function resolveMediaUrl(baseUrl: string, raw?: string | null): string {
  const url = (raw || "").trim();
  if (!url) return "";
  if (/^(https?:|blob:|data:)/i.test(url)) return url;
  return joinUrl(baseUrl, url);
}

export function resolveServiceImageUrl(
  baseUrl: string,
  svc: { slug?: string; image_url?: string | null; image_path?: string | null } | string | null | undefined
): string {
  const row = typeof svc === "string" ? { slug: svc, image_url: null, image_path: null } : svc || {};
  const raw = String(row.image_url || row.image_path || "").trim();
  if (raw.startsWith("http://") || raw.startsWith("https://") || raw.startsWith("data:")) return raw;
  if (raw.startsWith("/api/") || raw.startsWith("/images/")) return joinUrl(baseUrl, raw);
  if (raw.startsWith("/") && !raw.startsWith("/api/")) return joinUrl(baseUrl, raw);
  if (raw.startsWith("services/") && row.slug) {
    return joinUrl(baseUrl, `/api/v1/services/${encodeURIComponent(row.slug)}/image`);
  }
  if (row.slug) {
    // The API endpoint serves the cover, an alias or the default photo; never guess a static file.
    return joinUrl(baseUrl, `/api/v1/services/${encodeURIComponent(row.slug)}/image`);
  }
  return joinUrl(baseUrl, "/images/puja-thali.jpg");
}

export function toQuery(params?: Record<string, string | number | boolean | undefined | null>): string {
  const qs = new URLSearchParams();
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  });
  const q = qs.toString();
  return q ? `?${q}` : "";
}

export function asPaginated<T>(data: Paginated<T> | T[] | unknown, fallbackLimit = 50): Paginated<T> {
  if (Array.isArray(data)) {
    return { items: data, total: data.length, page: 1, limit: data.length || fallbackLimit, pages: 1 };
  }
  if (data && typeof data === "object") {
    const d = data as Paginated<T> & { results?: T[] };
    if (Array.isArray(d.items)) {
      return {
        items: d.items,
        total: Number(d.total ?? d.items.length),
        page: Number(d.page || 1),
        limit: Number(d.limit ?? d.page_size ?? fallbackLimit),
        pages: Number(d.pages || 1),
      };
    }
    if (Array.isArray(d.results)) {
      return { items: d.results, total: d.results.length, page: 1, pages: 1, limit: fallbackLimit };
    }
  }
  return { items: [], total: 0, page: 1, pages: 1, limit: fallbackLimit };
}

export function createApiClient(opts: ApiClientOptions) {
  async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    const isForm = typeof FormData !== "undefined" && init.body instanceof FormData;
    if (!headers.has("Content-Type") && init.body && !isForm) {
      headers.set("Content-Type", "application/json");
    }
    const locale = await opts.getLocale?.();
    if (locale && !headers.has("Accept-Language")) headers.set("Accept-Language", locale);
    const token = await opts.tokenStore.getToken();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    let res: Response;
    try {
      res = await fetch(joinUrl(opts.getBaseUrl(), `/api/v1${path}`), { ...init, headers });
    } catch {
      throw new ApiError("Unable to reach BSeva. Check your connection and try again.", 0, "NETWORK");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const parsed = parseApiError((data as { detail?: unknown }).detail, res.statusText || "Request failed");
      throw new ApiError(parsed.message, res.status, parsed.code);
    }
    return data as T;
  }

  async function apiBlob(path: string): Promise<Blob> {
    const headers = new Headers();
    const token = await opts.tokenStore.getToken();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const res = await fetch(joinUrl(opts.getBaseUrl(), `/api/v1${path}`), { headers });
    if (!res.ok) throw new Error("Could not download file");
    return res.blob();
  }

  async function upload<T>(path: string, form: FormData): Promise<T> {
    const headers = new Headers();
    const token = await opts.tokenStore.getToken();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const res = await fetch(joinUrl(opts.getBaseUrl(), `/api/v1${path}`), {
      method: "POST",
      headers,
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(formatApiError((data as { detail?: unknown }).detail, "Upload failed"), res.status);
    }
    return data as T;
  }

    async function apiText(path: string): Promise<string> {
      const headers = new Headers();
      const token = await opts.tokenStore.getToken();
      if (token) headers.set("Authorization", `Bearer ${token}`);
      const res = await fetch(joinUrl(opts.getBaseUrl(), `/api/v1${path}`), { headers });
      const text = await res.text();
      if (!res.ok) throw new ApiError(text || "Request failed", res.status);
      return text;
    }

    async function mediaImageSource(path: string) {
      const token = await opts.tokenStore.getToken();
      return {
        uri: `${joinUrl(opts.getBaseUrl(), `/api/v1${path}`)}?t=${Date.now()}`,
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      };
    }

  return {
    api,
    apiBlob,
    apiText,
    upload,
    mediaImageSource,
    getBaseUrl: opts.getBaseUrl,

    async login(identifier: string, password: string, extra?: LoginExtra) {
      const out = await this.startLogin(identifier, password, extra);
      if (!out.access_token) throw new Error("Super Admins sign in through the admin app");
      return out as TokenOut;
    },

    /** Password step. A Super Admin gets `otp_required` and finishes with completeLoginOtp.
     *  `portal` names the sign-in screen: the server picks the CAPTCHA switch by it and signs in only that
     *  portal's accounts. Send the CAPTCHA answer when that switch is on. */
    async startLogin(identifier: string, password: string, extra?: LoginExtra) {
      const out = await api<Partial<TokenOut> & { otp_required?: boolean; challenge_token?: string; email_hint?: string }>(
        "/auth/login",
        { method: "POST", body: JSON.stringify({ identifier, password, ...(extra || {}) }) }
      );
      if (out.access_token) await opts.tokenStore.setToken(out.access_token);
      return out;
    },

    async completeLoginOtp(challenge_token: string, code: string) {
      const out = await api<TokenOut>("/auth/login/otp/complete", {
        method: "POST",
        body: JSON.stringify({ challenge_token, code }),
      });
      await opts.tokenStore.setToken(out.access_token);
      return out;
    },

    async resendLoginOtp(challenge_token: string) {
      return api("/auth/login/otp/resend", { method: "POST", body: JSON.stringify({ challenge_token }) });
    },

    async register(payload: Record<string, unknown>) {
      const out = await api<TokenOut>("/auth/register", {
        method: "POST",
        body: JSON.stringify({
          ...payload,
          terms_version: payload.terms_version ?? TERMS_VERSION,
          privacy_version: payload.privacy_version ?? PRIVACY_VERSION,
        }),
      });
      await opts.tokenStore.setToken(out.access_token);
      return out;
    },

    /** The signed-in user. Once a day the server also hands back a fresh 90-day sign-in (`renewed_token`); it is
     *  saved here, so people stay signed in while they use the app. */
    async me() {
      const out = await api<AuthUser & { renewed_token?: string }>("/auth/me");
      if (out && typeof out.renewed_token === "string" && out.renewed_token) {
        await opts.tokenStore.setToken(out.renewed_token);
      }
      if (out && "renewed_token" in out) delete out.renewed_token;
      return out as AuthUser;
    },

    async patchMe(body: Record<string, unknown>) {
      return api<AuthUser>("/auth/me", { method: "PATCH", body: JSON.stringify(body) });
    },

    /** Ends every other session; the server returns a fresh token for this device. */
    async changePassword(current_password: string, new_password: string) {
      const out = await api<{ ok?: boolean; access_token?: string }>("/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ current_password, new_password }),
      });
      if (out?.access_token) await opts.tokenStore.setToken(out.access_token);
      return out;
    },

    /** Always answers with the same generic message, whether or not the email has an account. */
    forgotPassword(email: string) {
      return api<{ ok: boolean; message: string }>("/auth/password/forgot", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
    },

    resetPassword(body: { email: string; code: string; new_password: string }) {
      return api<{ ok: boolean }>("/auth/password/reset", { method: "POST", body: JSON.stringify(body) });
    },

    /** Forgot password with a WhatsApp code: `request_token` from requestPhoneOtp({ purpose: "reset" }). */
    resetPasswordWithPhone(body: { request_token: string; code: string; new_password: string }) {
      return api<{ ok: boolean; message?: string }>("/auth/password/reset-phone", { method: "POST", body: JSON.stringify(body) });
    },

    deletionOverview() {
      return api<DeletionOverview>("/account/deletion");
    },

    requestDeletionOtp(body: { reason: DeletionReasonKey; explanation: string }) {
      return api<{ ok: boolean; message: string; email_hint?: string }>("/account/deletion/request-otp", {
        method: "POST",
        body: JSON.stringify(body),
      });
    },

    /** Deactivates the account. The server ends every session; callers sign out locally. */
    confirmDeletion(body: { reason: DeletionReasonKey; explanation: string; code: string }) {
      return api<{ request: DeletionRequest }>("/account/deletion/confirm", {
        method: "POST",
        body: JSON.stringify({ ...body, acknowledge: true }),
      });
    },

    requestCancelDeletionOtp(email: string) {
      return api<{ ok: boolean; message?: string }>("/account/deletion/cancel/request-otp", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
    },

    cancelDeletion(body: { email: string; code: string }) {
      return api<{ ok: boolean; message: string }>("/account/deletion/cancel", {
        method: "POST",
        body: JSON.stringify(body),
      });
    },

    createReport(body: {
      target_type: ReportTargetType;
      target_id: string;
      booking_id?: string;
      reason: ReportReasonKey;
      details: string;
    }) {
      return api<{ id: string; status: string }>("/reports", { method: "POST", body: JSON.stringify(body) });
    },

    async myReports() {
      return asArray<UserReport>(await api<UserReport[]>("/reports/mine"));
    },

    /** Registration codes: send account_type (it picks the CAPTCHA switch, and the code registers only that
     *  type) and the CAPTCHA answer when that switch is on. */
    async requestOtp(
      body: {
        phone?: string;
        email?: string;
        purpose: "register" | "login" | "verify";
        account_type?: "customer" | "pujari";
      } & CaptchaAnswer
    ) {
      return api("/auth/otp/request", { method: "POST", body: JSON.stringify(body) });
    },

    /** Sign in with an emailed code (purpose "login" in requestOtp first). */
    async loginWithEmailOtp(email: string, code: string) {
      const out = await api<TokenOut>("/auth/login/otp", {
        method: "POST",
        body: JSON.stringify({ email, code, purpose: "login" }),
      });
      await opts.tokenStore.setToken(out.access_token);
      return out;
    },

    /** WhatsApp code from the MSG91 OTP widget, sent by the server when it is the Super Admin's main or fallback
     *  channel (public config `otp_channel` / `otp_fallback` === "widget"). Keep `request_token`: sign-in passes it to loginWithPhoneOtp,
     *  registration sends it to register() as `phone_otp_token`. */
    async requestPhoneOtp(
      body: {
        phone: string;
        purpose: "login" | "register" | "reset";
        portal?: "customer" | "pujari";
        account_type?: "customer" | "pujari";
      } & CaptchaAnswer
    ) {
      return api<{ ok: boolean; message: string; request_token: string; expires_in_minutes: number; resend_after_seconds: number }>(
        "/auth/phone-otp/request",
        { method: "POST", body: JSON.stringify(body) }
      );
    },

    async loginWithPhoneOtp(request_token: string, code: string) {
      const out = await api<TokenOut>("/auth/phone-otp/verify", {
        method: "POST",
        body: JSON.stringify({ request_token, code }),
      });
      await opts.tokenStore.setToken(out.access_token);
      return out;
    },

    /** Trust this phone for Face ID / fingerprint sign-in. Needs a sign-in under 15 minutes old, or `password`.
     *  Returns the device id and secret (shown once) to keep in secure storage. */
    enrollTrustedDevice(body: { device_name?: string; platform: "ios" | "android" | "other"; password?: string }) {
      return api<{ device_id: string; device_secret: string }>("/auth/devices", { method: "POST", body: JSON.stringify(body) });
    },

    /** Sign in with a trusted device after Face ID / fingerprint. Saves the sign-in; returns the device's new secret
     *  (it replaces the old one and must be saved). */
    async trustedDeviceLogin(device_id: string, device_secret: string) {
      const out = await api<TokenOut & { device_secret: string }>("/auth/devices/login", {
        method: "POST",
        body: JSON.stringify({ device_id, device_secret }),
      });
      await opts.tokenStore.setToken(out.access_token);
      return out;
    },

    removeTrustedDevice(device_id: string) {
      return api<{ ok: boolean }>(`/auth/devices/${encodeURIComponent(device_id)}`, { method: "DELETE" });
    },

    /** A new 5-character image CAPTCHA (the answer never leaves the server). `replaces` retires the old one. */
    async newCaptcha(purpose: "contact" | "register" | "login", replaces?: string) {
      return api<CaptchaChallenge>("/captcha", { method: "POST", body: JSON.stringify({ purpose, replaces }) });
    },

    async logout() {
      await opts.tokenStore.setToken(null);
    },

    async listServices(params?: Record<string, string | number | boolean | undefined>) {
      const qs = new URLSearchParams();
      Object.entries(params || {}).forEach(([k, v]) => {
        if (v !== undefined && v !== "") qs.set(k, String(v));
      });
      const q = qs.toString();
      return asArray<CatalogService>(await api<CatalogService[]>(`/services${q ? `?${q}` : ""}`));
    },

    getService(slug: string) {
      return api<CatalogService>(`/services/${encodeURIComponent(slug)}`);
    },

    async serviceCategories() {
      return asArray<ServiceCategory>(await api<ServiceCategory[]>("/service-categories"));
    },

    mediaUrl(raw?: string | null) {
      return resolveMediaUrl(opts.getBaseUrl(), raw);
    },

    serviceImageUrl(svc: { slug?: string; image_url?: string | null; image_path?: string | null } | string) {
      return resolveServiceImageUrl(opts.getBaseUrl(), svc);
    },

    serviceImageCandidates(
      svc: { slug?: string; image_url?: string | null; image_path?: string | null; service_type?: string | null } | string
    ) {
      const base = opts.getBaseUrl();
      const slug = typeof svc === "string" ? svc : svc.slug;
      const typeDefault = typeof svc === "string" ? undefined : SEVA_TYPE_DEFAULT_IMAGE[svc.service_type || ""];
      const raw = typeof svc === "string" ? "" : String(svc.image_url || svc.image_path || "").trim();
      const out: string[] = [];
      // ?v= changes when admin uploads a new photo, so the one-day image cache never shows an old photo.
      const version = raw ? `?v=${encodeURIComponent(raw)}` : "";
      if (slug) out.push(joinUrl(base, `/api/v1/services/${encodeURIComponent(slug)}/image${version}`));
      if (raw.startsWith("http://") || raw.startsWith("https://")) out.push(raw);
      else if (raw.startsWith("/")) out.push(joinUrl(base, raw));
      // No /images/services/<slug>.jpg guess: the API endpoint above already serves catalogue files, and a
      // missing file on the web host answers 200 with the site's HTML, which phones show as an empty box.
      if (typeDefault) out.push(joinUrl(base, typeDefault));
      return Array.from(new Set(out.filter(Boolean)));
    },

    quote(params: {
      service_id: string;
      package_type?: string;
      city?: string;
      booking_date?: string;
      include_samagri?: boolean;
      include_alankaram?: boolean;
      include_food?: boolean;
      country?: string;
      mode?: "in_person" | "virtual";
    }) {
      const qs = new URLSearchParams({
        service_id: params.service_id,
        package_type: params.package_type || "standard",
        include_samagri: String(!!params.include_samagri),
        include_alankaram: String(!!params.include_alankaram),
        include_food: String(!!params.include_food),
      });
      if (params.city) qs.set("city", params.city);
      if (params.booking_date) qs.set("booking_date", params.booking_date);
      if (params.country) qs.set("country", params.country);
      if (params.mode) qs.set("mode", params.mode);
      return api<Quote>(`/quote?${qs}`);
    },

    serviceAvailability(lat: number, lng: number, service_id?: string) {
      return api<{ service_available: boolean; message?: string }>(
        `/service-availability${toQuery({ lat, lng, service_id })}`
      );
    },

    validateBookingStart(params: {
      service_id: string;
      booking_date: string;
      start_time: string;
      mode?: "in_person" | "virtual";
      timezone?: string;
    }) {
      return api<ValidateBookingStart>(
        `/validate-booking-start${toQuery({
          service_id: params.service_id,
          booking_date: params.booking_date,
          start_time: params.start_time,
          mode: params.mode || "in_person",
          timezone: params.timezone,
        })}`
      );
    },

    nearbyPujaris(lat: number, lng: number, service_id?: string) {
      const qs = new URLSearchParams({ lat: String(lat), lng: String(lng) });
      if (service_id) qs.set("service_id", service_id);
      return api<NearbyPujari[]>(`/pujaris/nearby?${qs}`).then((d) => asArray<NearbyPujari>(d));
    },

    previousPujaris() {
      return api<NearbyPujari[]>("/pujaris/previous").then((d) => asArray<NearbyPujari>(d));
    },

    listPujaris() {
      return api<NearbyPujari[]>("/pujaris").then((d) => asArray<NearbyPujari>(d));
    },

    publicPujari(id: string) {
      return api(`/pujaris/${id}/public`);
    },

    createBooking(body: Record<string, unknown>, idempotencyKey?: string) {
      const key = idempotencyKey || (typeof body.idempotency_key === "string" ? body.idempotency_key : undefined);
      return api<Booking>("/bookings", {
        method: "POST",
        headers: key ? { "Idempotency-Key": key } : undefined,
        body: JSON.stringify(key ? { ...body, idempotency_key: key } : body),
      });
    },

    async listBookings(params?: Record<string, string | number | boolean | undefined>) {
      const data = await api<Booking[] | Paginated<Booking>>(`/bookings${toQuery(params)}`);
      if (Array.isArray(data)) return data;
      return asPaginated<Booking>(data).items;
    },

    async listBookingsPage(params?: Record<string, string | number | boolean | undefined>) {
      return asPaginated<Booking>(await api(`/bookings${toQuery(params)}`));
    },

    getBooking(id: string) {
      return api<Booking>(`/bookings/${id}`);
    },

    bookingPreparation(id: string) {
      return api(`/bookings/${id}/preparation`);
    },

    rescheduleSummary(id: string) {
      return api(`/bookings/${id}/reschedule`);
    },

    rescheduleBooking(id: string, new_date: string, new_start_time: string, expected_fee_paise?: number) {
      return api<
        ChargeRequired & { ok?: boolean; booking_id?: string; fee_paise?: number; [key: string]: unknown }
      >(`/bookings/${id}/reschedule`, {
        method: "POST",
        body: JSON.stringify({ new_date, new_start_time, expected_fee_paise }),
      });
    },

    cancelPreview(id: string) {
      return api(`/bookings/${id}/cancel-preview`);
    },

    cancelBooking(id: string, reason?: string) {
      const q = reason ? `?reason=${encodeURIComponent(reason)}` : "";
      return api(`/bookings/${id}/cancel${q}`, { method: "POST" });
    },

    payBooking(id: string) {
      return api<ChargeRequired & { ok?: boolean; total_paise?: number; [key: string]: unknown }>(`/bookings/${id}/pay`, {
        method: "POST",
      });
    },

    acceptBooking(id: string) {
      return api(`/bookings/${id}/accept`, {
        method: "POST",
        body: JSON.stringify({ terms_accepted: true, terms_version: TERMS_VERSION }),
      });
    },

    rejectBooking(id: string, reason?: string) {
      return api(`/bookings/${id}/reject`, {
        method: "POST",
        body: JSON.stringify({ reason: reason || "" }),
      });
    },

    requestStartOtp(id: string) {
      return api(`/bookings/${id}/start-otp/request`, { method: "POST" });
    },

    verifyStartOtp(id: string, code: string) {
      return api(`/bookings/${id}/start-otp/verify`, {
        method: "POST",
        body: JSON.stringify({ code }),
      });
    },

    requestCompleteOtp(id: string) {
      return api(`/bookings/${id}/complete-otp/request`, { method: "POST" });
    },

    getCompleteOtp(id: string) {
      return api<{
        available?: boolean;
        code?: string | null;
        message?: string;
        customer_can_verify?: boolean;
        window_minutes?: number;
        expected_end_at?: string;
      }>(
        `/bookings/${id}/complete-otp`
      );
    },

    verifyCompleteOtp(id: string, code: string) {
      return api(`/bookings/${id}/complete-otp/verify`, {
        method: "POST",
        body: JSON.stringify({ code }),
      });
    },

    adminStartBooking(id: string, reason: string) {
      return api(`/bookings/${id}/admin/start`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
    },

    adminCompleteBooking(id: string, reason: string) {
      return api(`/bookings/${id}/admin/complete`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
    },

    pujariTrackingAssignments() {
      return api<{ items: { booking_id: string; gps_interval_seconds?: number }[]; gps_interval_seconds?: number }>(
        "/pujari/tracking-assignments"
      );
    },

    completeBooking(id: string) {
      return api(`/bookings/${id}/complete`, { method: "POST" });
    },

    rateBooking(id: string, body: Record<string, unknown>) {
      return api(`/bookings/${id}/ratings`, { method: "POST", body: JSON.stringify(body) });
    },

    getBookingLocation(id: string) {
      return api(`/bookings/${id}/location`);
    },

    updateBookingLocation(id: string, body: { latitude: number; longitude: number; accuracy_m?: number }) {
      return api(`/bookings/${id}/location`, { method: "POST", body: JSON.stringify(body) });
    },

    cancelRecurring(seriesId: string, reason?: string) {
      const q = reason ? `?reason=${encodeURIComponent(reason)}` : "";
      return api(`/recurring/${seriesId}/cancel${q}`, { method: "POST" });
    },

    getWallet() {
      return api<WalletSummary>("/wallet");
    },

    /** Whether online (gateway) checkout is available, and in which environment. Never returns keys. */
    paymentConfig() {
      return api<PaymentsConfig>("/payments/config");
    },

    /** Online charge state, verified server-side with the gateway. */
    chargeStatus(paymentId: string) {
      return api<ChargeStatus>(`/payments/charges/${encodeURIComponent(paymentId)}/status`);
    },

    /** Session for a charge still awaiting payment (409 when it can no longer be paid). */
    resumeChargeCheckout(paymentId: string) {
      return api<ChargeCheckout>(`/payments/charges/${encodeURIComponent(paymentId)}/checkout`, { method: "POST" });
    },

    /** Customer gave up on a charge; nothing it was for is changed (409 when already paid). */
    abandonCharge(paymentId: string) {
      return api<{ ok: boolean }>(`/payments/charges/${encodeURIComponent(paymentId)}/abandon`, { method: "POST" });
    },

    /** Session for a booking still awaiting payment (reuses the open attempt, or opens a new one). */
    resumeCheckout(bookingId: string) {
      return api<CheckoutSession>(`/payments/bookings/${bookingId}/checkout`, { method: "POST" });
    },

    /** Payment state verified server-side with the gateway; the app's own redirect result is never trusted. */
    paymentStatus(bookingId: string) {
      return api<PaymentStatus>(`/payments/bookings/${bookingId}/status`);
    },

    abandonCheckout(bookingId: string) {
      return api<{ ok: boolean }>(`/payments/bookings/${bookingId}/abandon`, { method: "POST" });
    },

    loadWallet(amount_paise: number) {
      return api<Wallet>("/wallet/load", {
        method: "POST",
        body: JSON.stringify({ amount_paise }),
      });
    },

    rewards() {
      return api("/wallet/rewards");
    },

    customerReferral() {
      return api("/customer/referral-code");
    },

    applyReferral(code: string) {
      return api("/referrals/apply", { method: "POST", body: JSON.stringify({ code }) });
    },

    invoices() {
      return api<Invoice[]>("/invoices").then((d) => asArray<Invoice>(d));
    },

    invoiceHtml(id: string) {
      return apiText(`/invoices/${id}/html`);
    },

    invoicePdf(id: string) {
      return apiBlob(`/invoices/${id}/pdf`);
    },

    bookingReceiptHtml(id: string) {
      return apiText(`/bookings/${id}/receipt/html`);
    },

    bookingReceiptPdf(id: string) {
      return apiBlob(`/bookings/${id}/receipt/pdf`);
    },

    virtualPrecheck(body: Record<string, unknown> = {}) {
      return api<{ ok: boolean; blocked?: boolean; message?: string; country_code?: string }>(
        "/bookings/virtual-precheck",
        { method: "POST", body: JSON.stringify(body) }
      );
    },

    getStartOtp(id: string) {
      return api<{ available?: boolean; code?: string | null; message?: string; window_minutes?: number }>(
        `/bookings/${id}/start-otp`
      );
    },

    meetingInvite(token: string) {
      return api(`/meetings/invite/${encodeURIComponent(token)}`);
    },

    contactMessage(body: Record<string, unknown>) {
      return api("/support/contact", { method: "POST", body: JSON.stringify(body) });
    },

    promoBanners(placement?: string) {
      return api(`/promos/banners${toQuery({ placement })}`).then((d) => asArray<{ id: string; title?: string; subtitle?: string; image_url?: string; target_url?: string }>(d));
    },

    promoPopups(lang?: string) {
      return api(`/promos/popups${toQuery({ lang })}`).then((d) =>
        asArray<{
          id?: string;
          title: string;
          description?: string | null;
          image_url?: string | null;
          cta_label?: string | null;
          cta_url?: string | null;
        }>(d)
      );
    },

    async listNotifications(params?: Record<string, string | number | boolean | undefined>) {
      return asPaginated<AppNotification>(await api(`/notifications${toQuery(params)}`));
    },

    unreadNotificationCount() {
      return api<{ count: number; unread?: number }>("/notifications/unread-count");
    },

    markNotificationRead(id: string) {
      return api(`/notifications/${id}/read`, { method: "POST" });
    },

    markAllNotificationsRead() {
      return api("/notifications/read-all", { method: "POST" });
    },

    registerFcmToken(token: string, platform: "android" | "ios" | "web") {
      return api("/notifications/fcm/token", {
        method: "POST",
        body: JSON.stringify({ token, platform }),
      });
    },

    removeFcmToken(token: string) {
      return api("/notifications/fcm/token/remove", {
        method: "POST",
        body: JSON.stringify({ token }),
      });
    },

    /** Which version of the app the signed-in user has, so Admin can see who has updated. */
    reportAppVersion(body: { bundle_id: string; platform: string; version: string; build?: string | null; os_version?: string | null }) {
      return api("/app-version/report", { method: "POST", body: JSON.stringify(body) });
    },

    sendTestPush() {
      return api("/notifications/fcm/test", { method: "POST" });
    },

    navBadges() {
      return api<NavBadges>("/notifications/nav-badges");
    },

    pujariServiceOffers() {
      return api("/pujari/service-offers");
    },

    applyPujariServiceOffer(service_id: string) {
      return api("/pujari/service-offers/apply", {
        method: "POST",
        body: JSON.stringify({ service_id }),
      });
    },

    savePujariServiceOffers(service_ids: string[]) {
      return api("/pujari/service-offers", {
        method: "PUT",
        body: JSON.stringify({ service_ids }),
      });
    },

    adminMePermissions() {
      return api<AdminPermissions>("/admin/me/permissions");
    },

    adminStats() {
      return api("/admin/stats");
    },

    /** Permission-scoped operational dashboard for normal Admins (no financial data). */
    adminOpsDashboard() {
      return api("/admin/dashboard/ops");
    },

    uploadCustomerPhoto(file: UploadFile) {
      const normalized = normalizeUploadFile(file);
      const form = new FormData();
      form.append(
        "file",
        { uri: normalized.uri, name: normalized.name, type: normalized.type } as unknown as Blob,
      );
      return upload("/customer/profile/photo", form);
    },

    deleteCustomerPhoto() {
      return api("/customer/profile/photo", { method: "DELETE" });
    },

    customerPhotoUri() {
      return mediaImageSource("/customer/profile/photo");
    },

    getCustomerProfile() {
      return api("/customer/profile");
    },

    patchCustomerProfile(body: Record<string, unknown>) {
      return api("/customer/profile", { method: "PATCH", body: JSON.stringify(body) });
    },

    listCustomerAddresses() {
      return api<CustomerAddress[]>("/customer/addresses").then((d) => asArray<CustomerAddress>(d));
    },

    createCustomerAddress(body: Record<string, unknown>) {
      return api<CustomerAddress>("/customer/addresses", { method: "POST", body: JSON.stringify(body) });
    },

    updateCustomerAddress(id: string, body: Record<string, unknown>) {
      return api<CustomerAddress>(`/customer/addresses/${id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
    },

    deleteCustomerAddress(id: string) {
      return api<{ ok: boolean }>(`/customer/addresses/${id}`, { method: "DELETE" });
    },

    getPujariProfile() {
      return api<PujariProfile>("/pujari/profile");
    },

    patchPujariProfile(body: Record<string, unknown>) {
      return api<PujariProfile>("/pujari/profile", { method: "PATCH", body: JSON.stringify(body) });
    },

    /** One tap: the pujari agrees that B-Seva may verify their payout details (a UPI check sends ₹1). */
    givePayoutVerificationConsent() {
      return api<{ ok: boolean }>("/pujari/payout-verification-consent", { method: "POST" });
    },

    submitPujariProfile(body?: Record<string, unknown>) {
      return api("/pujari/profile/submit", { method: "POST", body: JSON.stringify(body || {}) });
    },

    payJoiningFee() {
      return api("/pujari/joining-fee/pay", { method: "POST" });
    },

    applyPujariLevel(requested_level: number) {
      return api("/pujari/apply-level", { method: "POST", body: JSON.stringify({ requested_level }) });
    },

    pujariDocuments() {
      return api<PujariDocument[]>("/pujari/documents").then((d) => asArray<PujariDocument>(d));
    },

    officialDocuments() {
      return api("/pujari/official-documents");
    },

    uploadPujariDocument(file: UploadFile, document_type: string) {
      const form = new FormData();
      form.append("file", { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
      form.append("document_type", document_type);
      return upload("/pujari/documents/upload", form);
    },

    uploadPujariAsset(kind: "photo" | "signature", file: UploadFile) {
      const normalized = normalizeUploadFile(file);
      const form = new FormData();
      form.append(
        "file",
        { uri: normalized.uri, name: normalized.name, type: normalized.type } as unknown as Blob,
      );
      return upload(`/pujari/profile/${kind}`, form);
    },

    deletePujariPhoto() {
      return api("/pujari/profile/photo", { method: "DELETE" });
    },

    pujariMediaUri(kind: "photo" | "signature") {
      return mediaImageSource(`/pujari/profile/file/${kind}`);
    },

    getAngikara() {
      return api("/pujari/angikara");
    },

    submitAngikara(body: Record<string, unknown>) {
      return api("/pujari/angikara/submit", { method: "POST", body: JSON.stringify(body) });
    },

    availabilityBlocks() {
      return api<AvailabilityBlock[]>("/pujari/availability/blocks").then((d) => asArray<AvailabilityBlock>(d));
    },

    addAvailabilityBlock(body: Record<string, unknown>) {
      return api("/pujari/availability/blocks", { method: "POST", body: JSON.stringify(body) });
    },

    deleteAvailabilityBlock(id: string) {
      return api(`/pujari/availability/blocks/${id}`, { method: "DELETE" });
    },

    pujariReferral() {
      return api("/pujari/referral-code");
    },

    settlements() {
      return api("/settlements");
    },

    pujariRoles() {
      return api("/pujari-roles");
    },

    legal(slug?: string) {
      return slug ? api<LegalPolicy>(`/legal/${slug}`) : api<LegalPolicy[]>("/legal");
    },

    /** Owner account only: News and Food, live or hidden, and which Super Admins may open them. */
    adminSections() {
      return api<SectionsOverview>("/admin/sections");
    },

    saveAdminSections(draft: SectionsDraft, code: string) {
      return api<SectionsOverview>("/admin/sections", { method: "PUT", body: JSON.stringify({ ...draft, code }) });
    },

    publicConfig() {
      return api<PublicConfig>("/config/public");
    },

    panchang(date: string, calendar: string) {
      return api(`/panchang?date=${encodeURIComponent(date)}&calendar=${encodeURIComponent(calendar)}`);
    },

    recommendations() {
      return api<{ items?: unknown[] }>("/recommendations");
    },

    astrologyServices() {
      return api("/astrology/services");
    },

    createMuhurta(body: Record<string, unknown>) {
      return api<ChargeRequired & { [key: string]: unknown }>("/muhurta-consultations", {
        method: "POST",
        body: JSON.stringify(body),
      });
    },

    listMuhurta() {
      return api<Record<string, unknown>[]>("/muhurta-consultations").then((d) =>
        asArray<Record<string, unknown>>(d)
      );
    },

    updateMuhurta(
      id: string,
      body: { status: string; guidance_notes?: string; linked_booking_id?: string }
    ) {
      return api(
        `/muhurta-consultations/${encodeURIComponent(id)}${toQuery(body)}`,
        { method: "PATCH" }
      );
    },

    uploadAdminPujariDocument(pujariId: string, file: UploadFile, document_type: string) {
      const form = new FormData();
      form.append("file", { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
      form.append("document_type", document_type);
      return upload(`/admin/pujaris/${encodeURIComponent(pujariId)}/documents/upload`, form);
    },

    uploadPromoImage(file: UploadFile) {
      const form = new FormData();
      form.append("file", { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
      return upload<{ ok: boolean; image_url: string; preview_url?: string }>("/admin/promos/images", form);
    },

    /** B News: public, the same for everyone. `cursor` comes from the previous page. */
    newsFeed(lang: string, cursor?: string | null) {
      return api<NewsPage>(`/news${toQuery({ lang, cursor })}`);
    },

    newsIndex() {
      return api<NewsIndex>("/news/index");
    },

    /** Up to NEWS_PAGE_SIZE stories by id, in the order asked (the Unread view). */
    newsBatch(ids: number[], lang: string) {
      return api<{ items: NewsPage["items"] }>(`/news/batch${toQuery({ ids: ids.join(","), lang })}`);
    },

    adminNews(params: { page?: number; limit?: number; status?: string }) {
      return api<AdminNewsPage>(`/admin/news${toQuery(params)}`);
    },

    saveNews(id: number | null, text: NewsText) {
      return api<AdminNewsStory>(id ? `/admin/news/${id}` : "/admin/news", {
        method: id ? "PUT" : "POST",
        body: JSON.stringify(text),
      });
    },

    uploadNewsImage(id: number, file: UploadFile) {
      const form = new FormData();
      form.append("file", { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
      return upload<AdminNewsStory>(`/admin/news/${id}/image`, form);
    },

    removeNewsImage(id: number) {
      return api<AdminNewsStory>(`/admin/news/${id}/image`, { method: "DELETE" });
    },

    newsAction(id: number, action: "publish" | "unpublish" | "pin" | "unpin", body?: { pin?: boolean }) {
      return api<AdminNewsStory>(`/admin/news/${id}/${action}`, { method: "POST", body: JSON.stringify(body ?? {}) });
    },

    deleteNews(id: number) {
      return api<{ ok: boolean }>(`/admin/news/${id}`, { method: "DELETE" });
    },

    /** Food, customer side. With an address, kitchens come with their distance, nearest first. */
    foodKitchens(addressId?: string | null) {
      return api<{ items: KitchenListItem[] }>(`/food/kitchens${toQuery({ address_id: addressId })}`);
    },

    foodMenu(kitchenId: string, addressId?: string | null) {
      return api<KitchenMenu>(`/food/kitchens/${kitchenId}${toQuery({ address_id: addressId })}`);
    },

    placeFoodOrder(body: FoodOrderRequest) {
      return api<{ id: string; checkout: ChargeCheckout }>("/food/orders", { method: "POST", body: JSON.stringify(body) });
    },

    foodOrders() {
      return api<{ items: FoodOrderBase[] }>("/food/orders");
    },

    foodOrder(id: string) {
      return api<CustomerFoodOrder>(`/food/orders/${id}`);
    },

    payFoodOrder(id: string) {
      return api<{ id: string; checkout: ChargeCheckout }>(`/food/orders/${id}/pay`, { method: "POST" });
    },

    cancelFoodOrder(id: string) {
      return api<CustomerFoodOrder>(`/food/orders/${id}/cancel`, { method: "POST", body: JSON.stringify({}) });
    },

    /** Food, the seller's side. null = no kitchen started yet. */
    myKitchen() {
      return api<{ kitchen: MyKitchen | null }>("/food/my-kitchen").then((d) => d.kitchen);
    },

    saveMyKitchen(body: KitchenFields & { satvik_agreed: boolean }) {
      return api<MyKitchen>("/food/my-kitchen", { method: "PUT", body: JSON.stringify(body) });
    },

    saveKitchenPayout(body: KitchenPayout) {
      return api<MyKitchen>("/food/my-kitchen/payout", { method: "PUT", body: JSON.stringify(body) });
    },

    uploadKitchenPhoto(file: UploadFile) {
      const form = new FormData();
      form.append("file", { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
      return upload<MyKitchen>("/food/my-kitchen/photo", form);
    },

    uploadKitchenPaper(kind: FoodPaper, file: UploadFile) {
      const form = new FormData();
      form.append("file", { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
      return upload<MyKitchen>(`/food/my-kitchen/documents/${kind}`, form);
    },

    submitMyKitchen() {
      return api<MyKitchen>("/food/my-kitchen/submit", { method: "POST" });
    },

    setKitchenOpen(on: boolean) {
      return api<MyKitchen>("/food/my-kitchen/open", { method: "POST", body: JSON.stringify({ on }) });
    },

    myDishes() {
      return api<{ items: MyDish[] }>("/food/my-kitchen/dishes").then((d) => d.items);
    },

    saveDish(id: string | null, body: FoodDishText) {
      return api<MyDish>(id ? `/food/my-kitchen/dishes/${id}` : "/food/my-kitchen/dishes", {
        method: id ? "PUT" : "POST",
        body: JSON.stringify(body),
      });
    },

    uploadDishPhoto(id: string, file: UploadFile) {
      const form = new FormData();
      form.append("file", { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
      return upload<MyDish>(`/food/my-kitchen/dishes/${id}/photo`, form);
    },

    setDishAvailable(id: string, on: boolean) {
      return api<MyDish>(`/food/my-kitchen/dishes/${id}/available`, { method: "POST", body: JSON.stringify({ on }) });
    },

    deleteDish(id: string) {
      return api<{ ok: boolean }>(`/food/my-kitchen/dishes/${id}`, { method: "DELETE" });
    },

    kitchenOrders(view: "open" | "past") {
      return api<{ items: KitchenFoodOrder[] }>(`/food/my-kitchen/orders${toQuery({ view })}`).then((d) => d.items);
    },

    kitchenOrder(id: string) {
      return api<KitchenFoodOrder>(`/food/my-kitchen/orders/${id}`);
    },

    kitchenOrderStep(id: string, to: FoodStep, code?: string) {
      return api<KitchenFoodOrder>(`/food/my-kitchen/orders/${id}/step`, { method: "POST", body: JSON.stringify({ to, code }) });
    },

    kitchenCancelOrder(id: string, reason: string) {
      return api<KitchenFoodOrder>(`/food/my-kitchen/orders/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
    },

    kitchenEarnings() {
      return api<KitchenEarnings>("/food/my-kitchen/earnings");
    },

    /** Food, Admin. */
    adminFoodSummary() {
      return api<FoodSummary>("/admin/food/summary");
    },

    adminKitchens(status?: string) {
      return api<{ items: AdminKitchenRow[] }>(`/admin/food/kitchens${toQuery({ status })}`).then((d) => d.items);
    },

    adminKitchen(id: string) {
      return api<AdminKitchen>(`/admin/food/kitchens/${id}`);
    },

    reviewKitchen(id: string, action: "approve" | "reject" | "suspend", note = "") {
      return api<AdminKitchen>(`/admin/food/kitchens/${id}/${action}`, { method: "POST", body: JSON.stringify({ note }) });
    },

    reviewDish(id: string, action: "approve" | "reject", note = "") {
      return api<AdminKitchen>(`/admin/food/dishes/${id}/${action}`, { method: "POST", body: JSON.stringify({ note }) });
    },

    payKitchen(id: string, expectedPaise: number, reference: string) {
      return api<AdminKitchen>(`/admin/food/kitchens/${id}/pay`, {
        method: "POST",
        body: JSON.stringify({ expected_paise: expectedPaise, reference }),
      });
    },

    /** Super Admin: the common rate. null closes ordering. */
    setFoodCommission(percent: number | null) {
      return api<FoodSummary>("/admin/food/commission", { method: "PUT", body: JSON.stringify({ percent }) });
    },

    /** Super Admin: one kitchen's own rate. null = the common rate. */
    setKitchenCommission(id: string, percent: number | null) {
      return api<AdminKitchen>(`/admin/food/kitchens/${id}/commission`, { method: "PUT", body: JSON.stringify({ percent }) });
    },

    adminFoodOrders(params: { status?: string; page?: number }) {
      return api<AdminFoodOrders>(`/admin/food/orders${toQuery(params)}`);
    },

    closeFoodOrder(id: string, action: "cancel" | "complete", reason: string) {
      return api<{ ok: boolean }>(`/admin/food/orders/${id}/${action}`, { method: "POST", body: JSON.stringify({ reason }) });
    },

    supportDirectory(q: string, kind: string) {
      return api<Record<string, unknown>[]>(
        `/support/tickets/directory${toQuery({ q, kind })}`
      ).then((d) => asArray<Record<string, unknown>>(d));
    },

    supportDirectoryBookings(userId: string) {
      return api<Record<string, unknown>[]>(`/support/tickets/directory/${encodeURIComponent(userId)}/bookings`).then(
        (d) => asArray<Record<string, unknown>>(d)
      );
    },

    createSupportTicket(body: Record<string, unknown>) {
      return api<SupportTicket>("/support/tickets", { method: "POST", body: JSON.stringify(body) });
    },

    listSupportTickets(params?: Record<string, string | number | boolean | undefined>) {
      return api<SupportTicket[] | { items?: SupportTicket[] }>(`/support/tickets${toQuery(params || {})}`).then((d) =>
        asArray<SupportTicket>(d)
      );
    },

    getSupportTicket(id: string) {
      return api<SupportTicket>(`/support/tickets/${encodeURIComponent(id)}`);
    },

    replySupportTicket(id: string, body: string, kind = "user") {
      return api(`/support/tickets/${encodeURIComponent(id)}/messages`, {
        method: "POST",
        body: JSON.stringify({ body, kind }),
      });
    },

    reopenSupportTicket(id: string) {
      return api(`/support/tickets/${encodeURIComponent(id)}/reopen`, { method: "POST", body: JSON.stringify({}) });
    },

    /** Chat list with counts (the plain `listSupportTickets` keeps returning only the items). */
    listSupportChats(params?: Record<string, string | number | boolean | undefined>) {
      return api<SupportChatList>(
        `/support/tickets${toQuery({ sort: "last_activity_at", dir: "desc", page_size: 50, ...(params || {}) })}`
      ).then((d) => ({ ...d, items: asArray<SupportChatSummary>(d) }));
    },

    getSupportChat(id: string) {
      return api<SupportChat>(`/support/tickets/${encodeURIComponent(id)}`);
    },

    /** A customer/pujari starts a chat: topic + first message (10–5000 chars). The server makes the subject. */
    startSupportChat(body: { category: string; description: string; related_booking_id?: string | null }) {
      return api<{ id: string; ticket_number?: string; status?: string }>("/support/tickets", {
        method: "POST",
        body: JSON.stringify({ ...body, related_booking_id: body.related_booking_id || undefined }),
      });
    },

    sendSupportMessage(id: string, body: string, kind?: "reply" | "internal_note" | "call_note") {
      return api<{ ok: boolean; id: string }>(`/support/tickets/${encodeURIComponent(id)}/messages`, {
        method: "POST",
        body: JSON.stringify(kind ? { body, kind } : { body }),
      });
    },

    /** Photo (jpg, png, webp) or PDF, up to 8 MB. `internal` is for admins only. */
    uploadSupportAttachment(id: string, file: UploadFile, opts?: { caption?: string; internal?: boolean }) {
      const form = new FormData();
      form.append("file", { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
      if (opts?.caption) form.append("caption", opts.caption);
      if (opts?.internal) form.append("internal", "true");
      return upload<{ ok: boolean; id: string }>(`/support/tickets/${encodeURIComponent(id)}/attachments`, form);
    },

    /** Absolute URL of a chat attachment (`attachment.url` is relative to the API base). Fetch it with the auth header. */
    supportAttachmentUrl(url: string) {
      const rel = url.replace(/^\/api\/v1(?=\/)/, "");
      return joinUrl(opts.getBaseUrl(), `/api/v1${rel.startsWith("/") ? rel : `/${rel}`}`);
    },

    /** Download a chat attachment with auth (web / blob consumers). */
    fetchSupportAttachment(url: string) {
      const rel = url.replace(/^\/api\/v1(?=\/)/, "");
      return apiBlob(rel.startsWith("/") ? rel : `/${rel}`);
    },

    markSupportTicketRead(id: string) {
      return api<{ ok?: boolean }>(`/support/tickets/${encodeURIComponent(id)}/read`, {
        method: "POST",
        body: JSON.stringify({}),
      });
    },

    supportTicketFeedback(
      id: string,
      body: { rating?: number; resolved?: "yes" | "no" | "partially"; feedback?: string }
    ) {
      return api<{ ok: boolean }>(`/support/tickets/${encodeURIComponent(id)}/feedback`, {
        method: "POST",
        body: JSON.stringify(body),
      });
    },

    serviceSamagri(serviceId: string) {
      return api(`/services/${serviceId}/samagri`);
    },

    servicePreparation(serviceId: string) {
      return api(`/services/${serviceId}/preparation`);
    },

    headPujaris() {
      return api("/head/pujaris");
    },

    headRatings() {
      return api("/head/ratings");
    },

    submitHeadRating(body: Record<string, unknown>) {
      return api("/head/ratings", { method: "POST", body: JSON.stringify(body) });
    },

    getSevaConfig() {
      return api<{ seva_events_enabled: boolean; chadhava_enabled: boolean; pravachan_enabled: boolean }>(
        "/seva/config"
      );
    },

    listSevaServices(serviceType: string, q?: string) {
      return api<CatalogService[]>(`/seva/services${toQuery({ service_type: serviceType, q })}`);
    },

    listSevaEvents(params?: Record<string, string | number | boolean | undefined>) {
      return api<SevaEvent[]>(`/seva/events${toQuery(params || {})}`);
    },

    getSevaEvent(eventId: string) {
      return api<SevaEvent>(`/seva/events/${encodeURIComponent(eventId)}`);
    },

    registerSevaEvent(eventId: string, body: Record<string, unknown>) {
      return api<SevaRegistration & ChargeRequired>(`/seva/events/${encodeURIComponent(eventId)}/register`, {
        method: "POST",
        body: JSON.stringify(body),
      });
    },

    listMySevaRegistrations(params?: Record<string, string | undefined>) {
      return api<SevaRegistration[]>(`/seva/my-registrations${toQuery(params || {})}`);
    },

    getMySevaRegistration(id: string) {
      return api<SevaRegistration>(`/seva/my-registrations/${encodeURIComponent(id)}`);
    },

    cancelSevaRegistration(id: string) {
      return api<SevaRegistration>(`/seva/my-registrations/${encodeURIComponent(id)}/cancel`, {
        method: "POST",
        body: JSON.stringify({}),
      });
    },

    listFamilyMembers() {
      return api<FamilyMember[]>("/customer/family-members");
    },

    createFamilyMember(body: Record<string, unknown>) {
      return api<FamilyMember>("/customer/family-members", { method: "POST", body: JSON.stringify(body) });
    },

    updateFamilyMember(id: string, body: Record<string, unknown>) {
      return api<FamilyMember>(`/customer/family-members/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
    },

    deleteFamilyMember(id: string) {
      return api<{ ok: boolean }>(`/customer/family-members/${encodeURIComponent(id)}`, { method: "DELETE" });
    },

    listSevaDiscovery() {
      return api<Record<string, unknown>[]>("/seva/discovery");
    },

    adminListSevaEvents(params?: Record<string, string | undefined>) {
      return api<SevaEvent[]>(`/admin/seva/events${toQuery(params || {})}`);
    },

    adminCreateSevaEvent(body: Record<string, unknown>) {
      return api<SevaEvent>("/admin/seva/events", { method: "POST", body: JSON.stringify(body) });
    },

    adminPatchSevaEvent(id: string, body: Record<string, unknown>) {
      return api<SevaEvent>(`/admin/seva/events/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
    },

    adminEventRegistrations(eventId: string) {
      return api<SevaRegistration[]>(`/admin/seva/events/${encodeURIComponent(eventId)}/registrations`);
    },

    adminSankalpManifest(eventId: string) {
      return api<{ event: SevaEvent; participants: SevaRegistration[] }>(
        `/admin/seva/events/${encodeURIComponent(eventId)}/sankalp-manifest`
      );
    },

    pujariSevaEvents() {
      return api<SevaEvent[]>("/pujari/seva-events");
    },

    pujariSevaEventDetail(eventId: string) {
      return api<SevaEvent>(`/pujari/seva-events/${encodeURIComponent(eventId)}`);
    },

    pujariCompleteSevaEvent(eventId: string) {
      return api<SevaEvent>(`/pujari/seva-events/${encodeURIComponent(eventId)}/complete`, {
        method: "POST",
        body: JSON.stringify({}),
      });
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
