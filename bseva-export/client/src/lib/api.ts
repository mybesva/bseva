import { adminPath } from "@/const";
import type { AdminNewsStory } from "@bseva/config";
import { LANG_STORAGE_KEY, parseApiErrorDetail } from "@bseva/locales";

const TOKEN_KEY = "bseva_token";

/**
 * API origin:
 * - VITE_API_URL if set (local FastAPI, or future AWS URL)
 * - Vite `npm run dev` without env → http://localhost:8000
 * - production/preview build without env → "" (same-origin `/api/v1/...` on Vercel)
 */
export function apiBase() {
  const raw = import.meta.env.VITE_API_URL as string | undefined;
  const fromEnv = typeof raw === "string" ? raw.trim().replace(/\/$/, "") : "";
  if (fromEnv.length > 0) return fromEnv;
  // import.meta.env.PROD is true for `vite build` (including Vercel)
  if (import.meta.env.PROD) return "";
  return "http://localhost:8000";
}

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (!token) {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem("bseva_user_cache"); // the last signed-in user (see cachedUser) goes with the sign-in
  } else localStorage.setItem(TOKEN_KEY, token);
}

function formatFetchError(data: unknown, res: Response, fallback: string): { message: string; code?: string } {
  const detail = (data as { detail?: unknown; message?: unknown } | null)?.detail;
  const parsed = parseApiErrorDetail(detail, "");
  if (parsed.message) return parsed;
  const top = (data as { message?: unknown } | null)?.message;
  if (typeof top === "string" && top.trim()) return { message: top };
  const statusBit = res.status ? ` (${res.status})` : "";
  if (res.statusText?.trim()) return { message: `${res.statusText}${statusBit}` };
  return { message: `${fallback}${statusBit}` };
}

/** Error thrown by api(): `code` for coded errors, plus HTTP status and any retry hint. */
export type ApiError = Error & {
  code?: string;
  status?: number;
  /** Seconds to wait before retrying (429), from the body or the Retry-After header. */
  retryAfterSeconds?: number;
};

export const ACCOUNT_DELETION_PENDING = "ACCOUNT_DELETION_PENDING";
/** Window event fired when a signed-in request is refused because the account is pending deletion. */
export const ACCOUNT_DELETION_PENDING_EVENT = "bseva:account-deletion-pending";

function retryAfterFrom(data: unknown, res: Response): number | undefined {
  const candidates: unknown[] = [];
  const top = data as { retry_after_seconds?: unknown; detail?: unknown } | null;
  candidates.push(top?.retry_after_seconds);
  if (top?.detail && typeof top.detail === "object" && !Array.isArray(top.detail)) {
    candidates.push((top.detail as { retry_after_seconds?: unknown }).retry_after_seconds);
  }
  candidates.push(res.headers?.get?.("Retry-After"));
  for (const c of candidates) {
    const n = Number(c);
    if (c != null && c !== "" && Number.isFinite(n) && n > 0) return Math.ceil(n);
  }
  return undefined;
}

function throwApiError(data: unknown, res: Response, fallback: string): never {
  const parsed = formatFetchError(data, res, fallback);
  const err = new Error(parsed.message) as ApiError;
  err.code = parsed.code;
  err.status = res.status;
  err.retryAfterSeconds = retryAfterFrom(data, res);
  throw err;
}

/** Read the coded-error fields from anything caught around api(). */
export function apiErrorInfo(err: unknown, fallback = "Something went wrong. Please try again.") {
  const e = (err ?? {}) as ApiError;
  return {
    message: (e instanceof Error && e.message) || fallback,
    code: e.code,
    status: e.status,
    retryAfterSeconds: e.retryAfterSeconds,
  };
}

export async function api<T>(path: string, opts: RequestInit = {}): Promise<T> {
  const headers = new Headers(opts.headers);
  if (!headers.has("Content-Type") && opts.body) headers.set("Content-Type", "application/json");
  // A caller may pass its own bearer (e.g. the short-lived deletion token on /delete-account).
  const token = getToken();
  const usesStoredToken = Boolean(token) && !headers.has("Authorization");
  if (usesStoredToken) headers.set("Authorization", `Bearer ${token}`);
  if (typeof window !== "undefined") {
    const lang = localStorage.getItem(LANG_STORAGE_KEY);
    if (lang && !headers.has("Accept-Language")) headers.set("Accept-Language", lang);
  }
  const res = await fetch(`${apiBase()}/api/v1${path}`, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (usesStoredToken && res.status === 403) notifyDeletionPending(data);
    throwApiError(data, res, "Request failed");
  }
  return data as T;
}

/** A signed-in session for an account pending deletion: drop the token and tell the app shell. */
function notifyDeletionPending(data: unknown) {
  const detail = (data as { detail?: unknown } | null)?.detail;
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return;
  const d = detail as { code?: string; message?: string };
  if (d.code !== ACCOUNT_DELETION_PENDING) return;
  setToken(null);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(ACCOUNT_DELETION_PENDING_EVENT, { detail: { message: d.message || "" } }));
  }
}

/** Bookings list is paginated: { items, total, page, limit, pages }. */
export type Paginated<T> = {
  items: T[];
  total: number;
  page: number;
  limit: number;
  pages: number;
};

export async function apiBookings<T = any>(
  page = 1,
  limit = 50,
  extra?: Record<string, string>,
): Promise<Paginated<T>> {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v) qs.set(k, v);
    }
  }
  const data = await api<Paginated<T> | T[]>(`/bookings?${qs}`);
  if (Array.isArray(data)) {
    return { items: data, total: data.length, page: 1, limit: data.length || limit, pages: 1 };
  }
  return data;
}

export async function uploadPujariDocument(file: File, documentType: string) {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const body = new FormData();
  body.append("file", file);
  body.append("document_type", documentType);
  const res = await fetch(`${apiBase()}/api/v1/pujari/documents/upload`, { method: "POST", headers, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { detail?: string }).detail || "Upload failed");
  return data;
}

export async function uploadPujariAsset(kind: "photo" | "signature", file: File) {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const allowed = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
  const name = file.name || `${kind}.jpg`;
  const lower = name.toLowerCase();
  const hasExt = /\.(jpe?g|png|webp)$/i.test(lower);
  if (file.size > 8 * 1024 * 1024) {
    throw new Error("File must be under 8 MB");
  }
  if (file.type && !allowed.includes(file.type) && !hasExt) {
    throw new Error("Upload a JPG, PNG or WebP image (HEIC is not supported)");
  }
  // Ensure the multipart part has a filename with extension (Safari sometimes omits it)
  let uploadFile = file;
  if (!hasExt) {
    const ext =
      file.type === "image/png" ? ".png" : file.type === "image/webp" ? ".webp" : ".jpg";
    uploadFile = new File([file], `${kind}${ext}`, { type: file.type || "image/jpeg" });
  }

  const body = new FormData();
  body.append("file", uploadFile);
  const res = await fetch(`${apiBase()}/api/v1/pujari/profile/${kind}`, { method: "POST", headers, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throwApiError(data, res, "Upload failed");
  }
  return data;
}

export async function pujariMediaUrl(kind: "photo" | "signature") {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(`${apiBase()}/api/v1/pujari/profile/file/${kind}`, { headers });
  if (!res.ok) return null;
  return URL.createObjectURL(await res.blob());
}

export async function openPujariDocument(docId: string) {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(`${apiBase()}/api/v1/pujari/documents/${docId}/file`, { headers });
  if (!res.ok) throw new Error("Could not open document");
  const blob = await res.blob();
  window.open(URL.createObjectURL(blob), "_blank");
}

/** Another pujari's profile photo for Admin (`/admin/pujaris`) or a Head Pujari (`/head/pujari-directory`).
 *  A blob URL to show, or null when the pujari has not uploaded one. */
export async function staffPujariPhotoUrl(pujariId: string, base = "/admin/pujaris"): Promise<string | null> {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(`${apiBase()}/api/v1${base}/${pujariId}/photo`, { headers });
  if (!res.ok) return null;
  return URL.createObjectURL(await res.blob());
}

export async function openAdminPujariDocument(pujariId: string, docId: string, base = "/admin/pujaris") {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(
    `${apiBase()}/api/v1${base}/${pujariId}/documents/${docId}/file`,
    { headers }
  );
  if (!res.ok) throw new Error("Could not open document");
  const blob = await res.blob();
  window.open(URL.createObjectURL(blob), "_blank");
}

/** A kitchen's licence or ID proof, in a new tab. */
export async function openFoodDocument(docId: string) {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(`${apiBase()}/api/v1/food/documents/${docId}/file`, { headers });
  if (!res.ok) throw new Error("Could not open document");
  window.open(URL.createObjectURL(await res.blob()), "_blank");
}

/** Resolve stored media paths so `/api/...` works against the API origin in local dev. */
export function mediaSrc(raw?: string | null): string {
  const url = (raw || "").trim();
  if (!url) return "";
  if (
    url.startsWith("http://") ||
    url.startsWith("https://") ||
    url.startsWith("blob:") ||
    url.startsWith("data:")
  ) {
    return url;
  }
  if (url.startsWith("/api/")) {
    const base = apiBase();
    return base ? `${base}${url}` : url;
  }
  return url;
}

export async function uploadPromoImage(file: File) {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (file.size > 8 * 1024 * 1024) {
    throw new Error("Image must be under 8 MB");
  }
  const body = new FormData();
  body.append("file", file);
  const res = await fetch(`${apiBase()}/api/v1/admin/promos/images`, { method: "POST", headers, body });
  const data = await res.json().catch(() => ({}));
    if (!res.ok) throwApiError(data, res, "Upload failed");
  return data as { ok: boolean; image_url: string; preview_url?: string };
}

/** The story comes back with its new picture; the server makes the file small. */
export async function uploadNewsImage(storyId: number, file: File) {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const body = new FormData();
  body.append("file", file);
  const res = await fetch(`${apiBase()}/api/v1/admin/news/${storyId}/image`, { method: "POST", headers, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throwApiError(data, res, "Upload failed");
  return data as AdminNewsStory;
}

export async function uploadAdminPujariDocument(pujariId: string, file: File, documentType: string) {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const body = new FormData();
  body.append("file", file);
  body.append("document_type", documentType);
  const res = await fetch(`${apiBase()}/api/v1/admin/pujaris/${pujariId}/documents/upload`, {
    method: "POST",
    headers,
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { detail?: string }).detail || "Upload failed");
  return data;
}

export type AuthUser = {
  id: string;
  public_id?: string | null;
  name: string;
  first_name?: string | null;
  middle_name?: string | null;
  last_name?: string | null;
  email: string;
  phone: string;
  role: "customer" | "pujari" | "head_pujari" | "admin" | "super_admin";
  blocked: boolean;
  preferred_language?: string;
  calendar_preference?: string;
  profile?: Record<string, unknown> | null;
  rating?: { average: number | null; count: number };
};

export type LoginOut = {
  access_token?: string;
  user?: AuthUser;
  otp_required?: boolean;
  /** "totp": code from the authenticator app. "email": a code was emailed. */
  method?: "email" | "totp";
  /** With method "email": the authenticator app is set up right after the emailed code. */
  totp_setup_required?: boolean;
  challenge_token?: string;
  email_hint?: string;
};

export type TotpEnrollment = {
  enroll_token: string;
  otpauth_uri: string;
  qr_svg: string;
  secret: string;
  expires_in_minutes: number;
};

export type LoginCompleteOut = {
  access_token?: string;
  user?: AuthUser;
  totp_enrollment?: TotpEnrollment;
  recovery_codes_left?: number;
};

export type LoginPortal = "customer" | "pujari" | "admin";

/** A Super Admin gets `otp_required` here and signs in with completeLoginOtp.
 *  `portal` names the sign-in page: the server picks the CAPTCHA switch by it and signs in only that
 *  portal's accounts. `captcha` is sent when that switch is on (or the server answered CAPTCHA_REQUIRED). */
export async function loginApi(
  identifier: string,
  password: string,
  captcha?: { captcha_id?: string; captcha_answer?: string },
  portal?: LoginPortal,
) {
  const out = await api<LoginOut>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ identifier, password, ...(portal ? { portal } : {}), ...(captcha || {}) }),
  });
  if (out.access_token) setToken(out.access_token);
  return out;
}

/** Second step of Super Admin sign-in. With `totpSetup`, a Super Admin who has not set up the authenticator app
 *  yet gets `totp_enrollment` back instead of a session; finish it with enrollTotp. */
export async function completeLoginOtp(challenge_token: string, code: string, totpSetup = false) {
  const out = await api<LoginCompleteOut>("/auth/login/otp/complete", {
    method: "POST",
    body: JSON.stringify({ challenge_token, code, ...(totpSetup ? { totp_setup: true } : {}) }),
  });
  if (out.access_token) setToken(out.access_token);
  return out;
}

/** The first code from the authenticator app turns it on and signs in. Recovery codes are returned only here. */
export async function enrollTotp(enroll_token: string, code: string) {
  const out = await api<{ access_token: string; user: AuthUser; recovery_codes: string[] }>("/auth/login/totp/enroll", {
    method: "POST",
    body: JSON.stringify({ enroll_token, code }),
  });
  setToken(out.access_token);
  return out;
}

export async function resendLoginOtp(challenge_token: string) {
  return api("/auth/login/otp/resend", { method: "POST", body: JSON.stringify({ challenge_token }) });
}

export type OtpLoginChannel = "email" | "widget";

export async function requestEmailLoginOtp(email: string) {
  return api<{ ok: boolean; message: string; expires_in_minutes: number }>("/auth/otp/request", {
    method: "POST",
    body: JSON.stringify({ email, purpose: "login" }),
  });
}

export async function loginWithEmailOtp(email: string, code: string) {
  const out = await api<{ access_token: string; user: AuthUser }>("/auth/login/otp", {
    method: "POST",
    body: JSON.stringify({ email, code, purpose: "login" }),
  });
  setToken(out.access_token);
  return out;
}

/** WhatsApp code from the MSG91 OTP widget (sent by the server, when the Super Admin chose that channel).
 *  Keep `request_token`: sign-in sends it to loginWithPhoneOtp, registration sends it as phone_otp_token. */
export async function requestPhoneOtp(
  phone: string,
  purpose: "login" | "register" | "reset",
  extra: { portal?: "customer" | "pujari"; account_type?: "customer" | "pujari"; captcha_id?: string; captcha_answer?: string } = {},
) {
  return api<{ ok: boolean; message: string; request_token: string; expires_in_minutes: number; resend_after_seconds: number }>(
    "/auth/phone-otp/request",
    { method: "POST", body: JSON.stringify({ phone, purpose, ...extra }) },
  );
}

export async function loginWithPhoneOtp(request_token: string, code: string) {
  const out = await api<{ access_token: string; user: AuthUser }>("/auth/phone-otp/verify", {
    method: "POST",
    body: JSON.stringify({ request_token, code }),
  });
  setToken(out.access_token);
  return out;
}

export async function registerApi(payload: Record<string, unknown>) {
  const out = await api<{ access_token: string; user: AuthUser }>("/auth/register", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  setToken(out.access_token);
  return out;
}

/** The signed-in user. Once a day the server also hands back a fresh 90-day sign-in (`renewed_token`), saved
 *  here so people stay signed in while they use the site. */
export async function meApi() {
  const out = await api<AuthUser & { renewed_token?: string }>("/auth/me");
  if (out && typeof out.renewed_token === "string" && out.renewed_token) setToken(out.renewed_token);
  if (out && "renewed_token" in out) delete out.renewed_token;
  return out as AuthUser;
}

const USER_CACHE_KEY = "bseva_user_cache";

/** The last signed-in user, shown while the sign-in check can't reach the server (weak network, a deploy). */
export function cachedUser(): AuthUser | null {
  try {
    const raw = typeof window !== "undefined" ? localStorage.getItem(USER_CACHE_KEY) : null;
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
}

export function cacheUser(user: AuthUser | null) {
  try {
    if (typeof window === "undefined") return;
    if (user) localStorage.setItem(USER_CACHE_KEY, JSON.stringify(user));
    else localStorage.removeItem(USER_CACHE_KEY);
  } catch {
    /* storage blocked: nothing cached */
  }
}

export function logoutApi() {
  setToken(null);
  cacheUser(null);
}

export function dashboardPath(role: string) {
  if (role === "admin" || role === "super_admin") return adminPath();
  if (role === "pujari" || role === "priest" || role === "head_pujari") return "/pujari";
  return "/customer";
}

/** "₹2,128" for whole rupees, "₹2,128.40" otherwise (never one decimal). */
export const rupees = (paise: number | null | undefined) => {
  const n = Math.round(Number(paise || 0)) / 100;
  const frac = Number.isInteger(n) ? 0 : 2;
  return `₹${n.toLocaleString("en-IN", { minimumFractionDigits: frac, maximumFractionDigits: frac })}`;
};

async function fetchPdf(path: string): Promise<Response> {
  const token = getToken();
  const res = await fetch(`${apiBase()}/api/v1${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const detail = (data as { detail?: unknown }).detail;
    throw new Error(parseApiErrorDetail(detail, "").message || "Could not download PDF");
  }
  return res;
}

export async function fetchPdfBlob(path: string): Promise<Blob> {
  return (await fetchPdf(path)).blob();
}

/** Download a signed-in file (PDF etc.) from `/api/v1{path}`; filename from Content-Disposition. */
export async function downloadAuthorizedPdf(path: string, fallbackName: string) {
  const res = await fetchPdf(path);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const cd = res.headers.get("Content-Disposition") || "";
  const match = cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  const a = document.createElement("a");
  a.href = url;
  a.download = match?.[1] ? decodeURIComponent(match[1]) : fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function downloadInvoicePdf(invoiceId: string) {
  await downloadAuthorizedPdf(`/invoices/${encodeURIComponent(invoiceId)}/pdf`, "BSeva_Invoice.pdf");
}

export async function openBookingReceiptHtml(bookingId: string) {
  const token = getToken();
  const res = await fetch(`${apiBase()}/api/v1/bookings/${encodeURIComponent(bookingId)}/receipt/html`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) throw new Error(await res.text());
  const html = await res.text();
  const w = window.open("", "_blank");
  if (!w) throw new Error("Please allow pop-ups to view this receipt.");
  w.document.write(html);
  w.document.close();
}

export async function downloadBookingReceiptPdf(bookingId: string) {
  await downloadAuthorizedPdf(`/bookings/${encodeURIComponent(bookingId)}/receipt/pdf`, "BSeva_Receipt.pdf");
}

/** Many admin endpoints return `T[]`; some return `{ items: T[] }`. */
export function coerceListResponse<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === "object") {
    const items = (data as { items?: unknown }).items;
    if (Array.isArray(items)) return items as T[];
  }
  return [];
}
