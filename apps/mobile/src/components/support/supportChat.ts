import { isPujariRole } from "@bseva/config";
import { INTL_LOCALES, normalizeLang } from "@bseva/locales";
import { normalizeUploadFile, type SupportChatEvent, type UploadFile } from "@bseva/api-client";
import * as FileSystem from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import { TOKEN_KEY } from "@bseva/tokens";
import { apiClient } from "@/services/api";
import type { PickedMedia } from "@/components/MediaPicker";

/** Brand colours from the approved chat design. */
export const CHAT_COLORS = {
  navy: "#16233F",
  saffron: "#F97316",
  cream: "#FFFCF7",
  bubbleBorder: "#E7E1D6",
  system: "#6B7280",
  systemBg: "#F1EDE6",
} as const;

/** `/customer/support` or `/pujari/support`, by the signed-in role. */
export function supportBasePath(role?: string | null): "/customer/support" | "/pujari/support" {
  return isPujariRole(role) ? "/pujari/support" : "/customer/support";
}

/** Digits with country code. A 10-digit number is treated as Indian. */
export function dialDigits(raw: unknown): string {
  const digits = String(raw || "").replace(/\D/g, "");
  return digits.length === 10 ? `91${digits}` : digits;
}

/** Support phone and WhatsApp from /config/public (same fields the contact panel and booking card use). */
export function supportNumbers(config: Record<string, unknown> | null | undefined) {
  const data = config || {};
  const whatsapp = dialDigits(data.bseva_whatsapp_number);
  const phone = dialDigits(data.support_phone || data.bseva_whatsapp_number);
  return { whatsapp, phone };
}

const REPORTER_EVENTS = new Set(["user_message", "ticket_created"]);
const TEAM_EVENTS = new Set(["admin_reply", "bot_reply", "admin_created_ticket", "resolution_added"]);
const STAFF_ONLY_EVENTS = new Set(["internal_note", "call_note", "whatsapp_note", "email_note"]);

export type ChatRow =
  | { kind: "mine"; event: SupportChatEvent }
  | { kind: "team"; event: SupportChatEvent; resolution?: boolean }
  | { kind: "system"; event: SupportChatEvent };

/** How the reporter's app draws one event. Unknown types fall back to a grey line; never throws. */
export function classifyEvent(event: SupportChatEvent): ChatRow | null {
  const type = String(event?.event_type || "");
  if (STAFF_ONLY_EVENTS.has(type)) return null;
  if (REPORTER_EVENTS.has(type)) return { kind: "mine", event };
  if (TEAM_EVENTS.has(type)) return { kind: "team", event, resolution: type === "resolution_added" };
  if (!String(event?.body || "").trim()) return null;
  return { kind: "system", event };
}

export const CHAT_STATUSES = ["open", "in_progress", "waiting_for_user", "escalated", "resolved", "closed"] as const;

export function statusLabel(t: (key: string) => string, status?: string | null, fallback?: string | null) {
  const s = String(status || "").trim();
  if (!s) return fallback || "";
  const key = `chat.status.${s}`;
  const out = t(key);
  return out === key ? fallback || s : out;
}

export function statusColors(status?: string | null): { bg: string; fg: string } {
  switch (String(status || "")) {
    case "open":
      return { bg: "#DBEAFE", fg: "#1D4ED8" };
    case "in_progress":
      return { bg: "#E0E7FF", fg: "#3730A3" };
    case "waiting_for_user":
      return { bg: "#FEF3C7", fg: "#92400E" };
    case "escalated":
      return { bg: "#EDE9FE", fg: "#6D28D9" };
    case "resolved":
      return { bg: "#DCFCE7", fg: "#166534" };
    default:
      return { bg: "#E5E7EB", fg: "#374151" };
  }
}

export function categoryLabel(t: (key: string) => string, id: string) {
  const key = `web.support.category.${id}`;
  const translated = t(key);
  return translated === key ? id.replace(/_/g, " ") : translated;
}

function toDate(value?: string | null): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function chatTime(value: string | null | undefined, lang: string): string {
  const d = toDate(value);
  if (!d) return "";
  try {
    return new Intl.DateTimeFormat(INTL_LOCALES[normalizeLang(lang)], { hour: "numeric", minute: "2-digit" }).format(d);
  } catch {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
}

/** Time for today, else "2 Dec". */
export function chatListTime(value: string | null | undefined, lang: string): string {
  const d = toDate(value);
  if (!d) return "";
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return chatTime(value, lang);
  try {
    return new Intl.DateTimeFormat(INTL_LOCALES[normalizeLang(lang)], {
      day: "numeric",
      month: "short",
      ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
    }).format(d);
  } catch {
    return `${d.getDate()}/${d.getMonth() + 1}`;
  }
}

export function chatDate(value: string | null | undefined, lang: string): string {
  const s = String(value || "");
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00`) : toDate(s);
  if (!d || Number.isNaN(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(INTL_LOCALES[normalizeLang(lang)], { day: "numeric", month: "short" }).format(d);
  } catch {
    return s.slice(0, 10);
  }
}

export function isBefore(a?: string | null, b?: string | null): boolean {
  const da = toDate(a);
  const db = toDate(b);
  return Boolean(da && db && da.getTime() <= db.getTime());
}

export const ATTACHMENT_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Check a picked file against the server's rules (jpg, jpeg, png, webp, pdf; up to 8 MB) and give it a name
 * the server accepts. Returns the i18n key of the problem instead when it cannot be sent.
 */
export async function prepareAttachment(file: PickedMedia): Promise<{ file: UploadFile } | { error: string }> {
  const name = String(file.name || "");
  const type = String(file.type || "").toLowerCase();
  const isPdf = type === "application/pdf" || /\.pdf$/i.test(name);
  const isImage = type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(name);
  if (!isPdf && !isImage) return { error: "chat.fileType" };
  let size = 0;
  try {
    const info = await FileSystem.getInfoAsync(file.uri);
    if (info.exists && "size" in info) size = Number(info.size || 0);
  } catch {
    size = 0;
  }
  if (size > ATTACHMENT_MAX_BYTES) return { error: "chat.fileTooBig" };
  if (isPdf) {
    const pdfName = /\.pdf$/i.test(name) ? name : `${name.replace(/\.[^.]*$/, "") || "document"}.pdf`;
    return { file: { uri: file.uri, name: pdfName, type: "application/pdf" } };
  }
  // The picker re-encodes photos (quality 0.8) to JPEG, but the name may still say .HEIC.
  const fixed = /\.(heic|heif)$/i.test(name) ? { ...file, name: name.replace(/\.(heic|heif)$/i, ".jpg"), type: "image/jpeg" } : file;
  return { file: normalizeUploadFile(fixed) };
}

/** Download a chat attachment with the auth header into the cache (RN Image headers are unreliable). */
export async function cacheAttachment(url: string, messageId: string, name: string): Promise<string> {
  const token = await SecureStore.getItemAsync(TOKEN_KEY);
  const safe = String(name || "file").replace(/[^A-Za-z0-9._-]/g, "_").slice(-60);
  const target = `${FileSystem.cacheDirectory}support-${messageId}-${safe}`;
  const existing = await FileSystem.getInfoAsync(target).catch(() => null);
  if (existing?.exists) return existing.uri;
  const out = await FileSystem.downloadAsync(apiClient.supportAttachmentUrl(url), target, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (out.status >= 400) {
    await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => undefined);
    throw new Error("download failed");
  }
  return out.uri;
}

export function formatBytes(size?: number | null): string {
  const n = Number(size || 0);
  if (!n) return "";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
