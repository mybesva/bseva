import { apiBase, getToken } from "@/lib/api";

/** One message / event in a support chat, as the server sends it (see backend/app/routers/tickets.py). */
export type ChatEvent = {
  id: string;
  event_type: string;
  body?: string | null;
  created_at?: string;
  visibility?: string;
  actor_name?: string | null;
  author?: { kind: "reporter" | "agent" | "bot" | "system" | string; name?: string } | null;
  message_kind?: string | null;
  attachment?: { name: string; type: string; size?: number | null; url: string } | null;
  card?: { title?: string; subtitle?: string; link?: string } | null;
  quick_replies?: string[] | null;
};

const REPORTER_EVENTS = new Set(["user_message", "ticket_created"]);
const TEAM_EVENTS = new Set(["admin_reply", "bot_reply", "admin_created_ticket", "resolution_added"]);
const NOTE_EVENTS = new Set(["internal_note", "call_note", "whatsapp_note", "email_note"]);

/** How to draw an event: a bubble from one side, an internal note, or a centered line. Unknown types are lines. */
export function eventShape(e: ChatEvent): "reporter" | "team" | "note" | "line" {
  if (NOTE_EVENTS.has(e.event_type)) return "note";
  if (REPORTER_EVENTS.has(e.event_type)) return "reporter";
  if (TEAM_EVENTS.has(e.event_type)) return "team";
  return "line";
}

export const OPEN_STATUSES = ["open", "in_progress", "waiting_for_user", "escalated"];

export function chatTime(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  if (sameDay) return time;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday ${time}`;
  return `${d.toLocaleDateString("en-IN", { day: "numeric", month: "short" })} ${time}`;
}

export function shortAgo(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso).getTime();
  if (Number.isNaN(d)) return "";
  const s = Math.max(0, (Date.now() - d) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

export function initials(name?: string | null): string {
  const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "?") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export const ATTACH_ACCEPT = ".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf";
export const ATTACH_MAX = 8 * 1024 * 1024;

/** "" when the file can be sent, else the reason (keys into chat.* texts). */
export function attachmentProblem(file: File): "" | "fileType" | "fileTooBig" {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (!["jpg", "jpeg", "png", "webp", "pdf"].includes(ext)) return "fileType";
  if (file.size > ATTACH_MAX) return "fileTooBig";
  return "";
}

export async function uploadChatAttachment(ticketId: string, file: File, caption = "", internal = false) {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const body = new FormData();
  body.append("file", file);
  body.append("caption", caption);
  if (internal) body.append("internal", "true");
  const res = await fetch(`${apiBase()}/api/v1/support/tickets/${encodeURIComponent(ticketId)}/attachments`, {
    method: "POST",
    headers,
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const d = (data as { detail?: unknown }).detail;
    throw new Error(typeof d === "string" ? d : "Upload failed");
  }
  return data as { ok: boolean; id: string };
}

const blobCache = new Map<string, Promise<string>>();

/** Object URL for a chat attachment (fetched with the session token; cached for this page). */
export function attachmentObjectUrl(url: string): Promise<string> {
  let p = blobCache.get(url);
  if (!p) {
    p = (async () => {
      const headers = new Headers();
      const token = getToken();
      if (token) headers.set("Authorization", `Bearer ${token}`);
      const res = await fetch(`${apiBase()}/api/v1${url}`, { headers });
      if (!res.ok) throw new Error("Could not open the file");
      return URL.createObjectURL(await res.blob());
    })();
    blobCache.set(url, p);
    p.catch(() => blobCache.delete(url));
  }
  return p;
}

export function fileSize(n?: number | null): string {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
