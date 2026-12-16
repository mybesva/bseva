import type { ChatEvent, ChatTicket, IdLabel } from "./types";

/** Brand colours from the approved support chat mockups. */
export const CHAT_COLORS = {
  navy: "#16233F",
  saffron: "#F97316",
  cream: "#FFFCF7",
  noteBg: "#FEF9C3",
  noteBorder: "#EAB308",
  noteText: "#854D0E",
  bubbleBorder: "#E5E7EB",
  grey: "#6B7280",
  danger: "#DC2626",
} as const;

const AVATAR_COLORS = ["#0EA5E9", "#8B5CF6", "#10B981", "#F97316", "#EC4899", "#14B8A6", "#6366F1"];

export function initials(name?: string | null): string {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0][0] || "";
  const last = parts.length > 1 ? parts[parts.length - 1][0] || "" : "";
  return (first + last).toUpperCase();
}

export function avatarColor(seed?: string | null): string {
  const s = String(seed || "");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

function toDate(v?: string | null): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function timeOnly(v?: string | null): string {
  const d = toDate(v);
  return d ? d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "";
}

/** Short time for list rows and bubbles: "6:31 PM" today, "12 Dec" earlier, "12 Dec 2025" in other years. */
export function shortWhen(v?: string | null): string {
  const d = toDate(v);
  if (!d) return "";
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return timeOnly(v);
  const opts: Intl.DateTimeFormatOptions =
    d.getFullYear() === now.getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" };
  return d.toLocaleDateString("en-IN", opts);
}

export function bubbleWhen(v?: string | null): string {
  const d = toDate(v);
  if (!d) return "";
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return timeOnly(v);
  return `${d.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}, ${timeOnly(v)}`;
}

export function dateLabel(v?: string | null): string {
  const d = toDate(v);
  return d ? d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "";
}

export function monthYear(v?: string | null): string {
  const d = toDate(v);
  return d ? d.toLocaleDateString("en-IN", { month: "short", year: "numeric" }) : "";
}

export const CLOSED_STATUSES = new Set(["resolved", "closed"]);

export function isOpenWork(t: ChatTicket): boolean {
  return !CLOSED_STATUSES.has(String(t.status || "open"));
}

export type SlaState = { level: "ok" | "soon" | "late"; label: string } | null;

/** SLA warning: shown when the due time is within 2 h or already past, and only for open work. */
export function slaState(t: ChatTicket, now = Date.now()): SlaState {
  if (!isOpenWork(t)) return null;
  const due = toDate(t.sla_due_at);
  if (!due) return null;
  const diffMin = Math.round((due.getTime() - now) / 60000);
  if (diffMin < 0) {
    const late = -diffMin;
    return { level: "late", label: late >= 60 ? `SLA ${Math.floor(late / 60)}h late` : `SLA ${late}m late` };
  }
  if (diffMin <= 120) {
    return { level: "soon", label: diffMin >= 60 ? `SLA ${Math.floor(diffMin / 60)}h` : `SLA ${diffMin}m` };
  }
  return { level: "ok", label: `SLA ${Math.floor(diffMin / 60)}h left` };
}

export function reporterTypeLabel(t: ChatTicket): string {
  const r = String(t.reporter_type || t.user_role || "").toLowerCase();
  if (r === "pujari" || r === "head_pujari") return "Pujari";
  if (r === "customer") return "Customer";
  if (r === "temple") return "Temple";
  return r ? r.charAt(0).toUpperCase() + r.slice(1) : "";
}

export function reporterName(t: ChatTicket): string {
  return String(t.reporter_name || "").trim() || "Unknown";
}

export type EventSide = "reporter" | "staff" | "note" | "system";

const REPORTER_EVENTS = new Set(["user_message", "ticket_created"]);
const STAFF_EVENTS = new Set(["admin_reply", "bot_reply", "admin_created_ticket", "resolution_added"]);
const NOTE_EVENTS = new Set(["internal_note", "call_note", "whatsapp_note", "email_note"]);

/** How to draw an event in the admin chat. Known message types are bubbles or notes; any other type is a grey line. */
export function eventSide(e: ChatEvent): EventSide {
  const et = String(e.event_type || "");
  if (NOTE_EVENTS.has(et)) return "note";
  if (REPORTER_EVENTS.has(et)) return "reporter";
  if (STAFF_EVENTS.has(et)) return "staff";
  // Every other event type (booking linked, status changed, assigned, escalated…) is a grey line, whoever caused it.
  if (et) return "system";
  const kind = String(e.author?.kind || "");
  if (kind === "reporter") return "reporter";
  if ((kind === "agent" || kind === "bot") && e.body) return "staff";
  return "system";
}

export function isBot(e: ChatEvent): boolean {
  return e.event_type === "bot_reply" || e.author?.kind === "bot";
}

/** Attachment urls are relative to the API base (`/api/v1`). */
export function attachmentPath(url?: string | null): string {
  const raw = String(url || "");
  if (raw.startsWith("/api/v1/")) return raw.slice("/api/v1".length);
  return raw;
}

export function rupees(paise?: number | null): string {
  if (paise === null || paise === undefined) return "";
  const n = Math.round(Number(paise)) / 100;
  const frac = Number.isInteger(n) ? 0 : 2;
  return `₹${n.toLocaleString("en-IN", { minimumFractionDigits: frac, maximumFractionDigits: frac })}`;
}

export function optionsOr(list: IdLabel[] | undefined, fallback: IdLabel[]): IdLabel[] {
  return Array.isArray(list) && list.length ? list : fallback;
}

export function errorMessage(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export function errorStatus(e: unknown): number {
  const s = (e as { status?: unknown } | null)?.status;
  return typeof s === "number" ? s : 0;
}

export function prettyToken(v?: string | null): string {
  const s = String(v || "").replace(/_/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}
