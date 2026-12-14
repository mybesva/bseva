import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { AlertTriangle, ArrowLeft, BookOpen, CheckCircle2, Phone, Plus, Search, ShieldAlert, Undo2 } from "lucide-react";
import { toast } from "sonner";
import AdminLayout from "@/components/AdminLayout";
import CreateTicketDialog from "@/components/support/CreateTicketDialog";
import ChatThread from "@/components/support/ChatThread";
import ChatComposer, { type ComposerMode } from "@/components/support/ChatComposer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api } from "@/lib/api";
import { adminPath } from "@/const";
import { formatDisplayDate, formatDisplayDateTime } from "@/lib/formatDate";
import { asTicketList, priorityClass, statusClass, type SupportTicket } from "@/lib/supportTickets";
import { initials, shortAgo, uploadChatAttachment, type ChatEvent } from "@/lib/supportChat";
import { notifyBadgesChanged } from "@/components/NotificationBell";

type Option = { id: string; label: string };
type Meta = {
  agents?: { id: string; name?: string; role?: string }[];
  categories?: Option[];
  statuses?: Option[];
  priorities?: Option[];
  escalation_teams?: Option[];
  resolution_types?: Option[];
  quick_replies?: { label: string; text: string }[];
  me?: { id: string; role: string; is_super_admin: boolean };
  sla_hours?: Record<string, number>;
  rules?: {
    category_priority: (Option & { priority: string })[];
    urgent_before_start_hours: number;
    urgent_after_start_hours: number;
    reopen_by_reply_days: number;
  };
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
type Inbox = { mine: number; unassigned: number; escalated_to_me: number; unread: number };

const FILTERS: { id: string; label: string; params: Record<string, string> }[] = [
  { id: "open", label: "Open", params: { status: "active" } },
  { id: "mine", label: "Mine", params: { mine: "true", status: "active" } },
  { id: "unassigned", label: "Unassigned", params: { unassigned: "true", status: "active" } },
  { id: "urgent", label: "Urgent", params: { priority: "urgent", status: "active" } },
  { id: "escalated", label: "Escalated to me", params: { escalated_to_me: "true" } },
  { id: "waiting", label: "Waiting", params: { status: "waiting_for_user" } },
  { id: "resolved", label: "Resolved", params: { status: "resolved" } },
  { id: "all", label: "All", params: {} },
];
const ACTIVE = ["open", "in_progress", "waiting_for_user", "escalated"];
const AVATAR = ["bg-sky-500", "bg-violet-500", "bg-emerald-500", "bg-amber-500", "bg-rose-500", "bg-cyan-600"];

function avatarClass(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR[h % AVATAR.length];
}

function slaState(t: SupportTicket): { label: string; tone: "late" | "soon" } | null {
  if (!t.sla_due_at || !ACTIVE.includes(String(t.status))) return null;
  const ms = new Date(t.sla_due_at).getTime() - Date.now();
  if (Number.isNaN(ms)) return null;
  if (ms < 0) return { label: "SLA overdue", tone: "late" };
  if (ms < 2 * 3600 * 1000) return { label: `SLA ${Math.max(1, Math.round(ms / 60000))}m left`, tone: "soon" };
  return null;
}

function reporterKind(t: SupportTicket) {
  const r = String(t.user_role || t.reporter_type || "customer");
  return r === "pujari" || r === "head_pujari" ? "Pujari" : r === "customer" ? "Customer" : "Other";
}

function TicketRow({ t, active, onOpen }: { t: SupportTicket; active: boolean; onOpen: () => void }) {
  const sla = slaState(t);
  const name = t.reporter_name || t.guest_name || "Unknown";
  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="inbox-row"
      className={`flex w-full gap-3 border-b border-[#f3efe6] px-3.5 py-3 text-left hover:bg-[#FFF8EE] dark:border-white/10 dark:hover:bg-white/5 ${active ? "border-l-[3px] border-l-[#F97316] bg-[#FFF4E6] dark:bg-white/10" : ""}`}
    >
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${avatarClass(String(t.user_id || t.id))}`}>
        {initials(name)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <b className="truncate text-sm">{name}</b>
          <span className="shrink-0 text-[11px] text-muted-foreground">{shortAgo(t.last_activity_at || t.created_at)}</span>
        </span>
        <span className="block truncate text-[11.5px] text-muted-foreground">
          {reporterKind(t)} · {t.ticket_number}
        </span>
        <span className="mt-0.5 flex items-center justify-between gap-2">
          <span className="truncate text-[13px] text-foreground/80">{t.last_message?.body || t.subject}</span>
          {t.unread_count ? (
            <span className="shrink-0 rounded-full bg-[#F97316] px-1.5 text-[11px] font-bold text-white" data-testid="inbox-unread">{t.unread_count}</span>
          ) : null}
        </span>
        <span className="mt-1.5 flex flex-wrap gap-1">
          <Badge className={`${priorityClass(t.priority)} px-2 py-0 text-[10.5px]`}>{t.priority_label || t.priority}</Badge>
          <Badge className={`${statusClass(t.status)} px-2 py-0 text-[10.5px]`}>
            {t.status === "escalated" && t.escalated_to === "super_admin" ? "Escalated · Super Admin" : t.status_label}
          </Badge>
          {sla ? (
            <Badge className={`px-2 py-0 text-[10.5px] ${sla.tone === "late" ? "bg-red-600 text-white" : "bg-red-100 text-red-700"}`}>{sla.label}</Badge>
          ) : null}
        </span>
      </span>
    </button>
  );
}

function SelectRow({
  label,
  value,
  options,
  onChange,
  disabled,
  testId,
}: {
  label: string;
  value: string;
  options: Option[];
  onChange: (v: string) => void;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border bg-white px-3 py-1.5 text-sm dark:bg-transparent">
      <span className="text-muted-foreground">{label}</span>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger className="h-8 w-auto min-w-[8rem] border-0 bg-transparent font-semibold shadow-none" data-testid={testId}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.id} value={o.id}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export default function AdminSupport() {
  const [location, setLocation] = useLocation();
  const search = useSearch();
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const base = adminPath("/support");
  const pathId = location.startsWith(`${base}/`) ? decodeURIComponent(location.slice(base.length + 1)).split("/")[0] : "";
  const ticketId = pathId || params.get("ticket") || "";
  const filter = params.get("f") || "open";
  const qParam = params.get("q") || "";

  const [meta, setMeta] = useState<Meta>({});
  const [items, setItems] = useState<SupportTicket[]>([]);
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<SupportTicket | null>(null);
  const [history, setHistory] = useState<SupportTicket[]>([]);
  const [q, setQ] = useState(qParam);
  const [createOpen, setCreateOpen] = useState(false);
  const [escOpen, setEscOpen] = useState(false);
  const [escTo, setEscTo] = useState("super_admin");
  const [escReason, setEscReason] = useState("");
  const [resOpen, setResOpen] = useState(false);
  const [resType, setResType] = useState("information_provided");
  const [resDetails, setResDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [oldChats, setOldChats] = useState<any[]>([]);
  const [oldOpen, setOldOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);

  const me = meta.me;
  const lockedForMe = Boolean(
    detail && detail.status === "escalated" && detail.escalated_to === "super_admin" && !me?.is_super_admin,
  );

  function go(next: { f?: string; q?: string; ticket?: string | null }) {
    const sp = new URLSearchParams();
    const f = next.f ?? filter;
    const qq = next.q ?? qParam;
    if (f !== "open") sp.set("f", f);
    if (qq.trim()) sp.set("q", qq.trim());
    const id = next.ticket === undefined ? ticketId : next.ticket;
    const qs = sp.toString();
    setLocation(`${base}${id ? `/${encodeURIComponent(id)}` : ""}${qs ? `?${qs}` : ""}`);
  }

  const loadList = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      try {
        const f = FILTERS.find((x) => x.id === filter) || FILTERS[0];
        const qs = new URLSearchParams({ sort: "last_activity_at", dir: "desc", page_size: "100" });
        for (const [k, v] of Object.entries(f.params)) qs.set(k, v);
        if (qParam.trim()) qs.set("q", qParam.trim());
        const raw = await api<any>(`/support/tickets?${qs}`);
        setItems(asTicketList(raw).items);
        setInbox(raw?.inbox || null);
      } catch (e: any) {
        if (!quiet) toast.error(e.message);
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [filter, qParam],
  );

  const loadDetail = useCallback(async (id: string, quiet = false) => {
    try {
      const d = await api<SupportTicket>(`/support/tickets/${encodeURIComponent(id)}`);
      setDetail(d);
      notifyBadgesChanged();
      setItems((rows) => rows.map((r) => (r.id === id ? { ...r, unread_count: 0 } : r)));
    } catch (e: any) {
      if (!quiet) toast.error(e.message);
    }
  }, []);

  useEffect(() => {
    void api<Meta>("/support/tickets/meta").then(setMeta).catch(() => undefined);
    void api<any[]>("/support/conversations")
      .then((rows) => setOldChats((rows || []).filter((c) => !["closed", "resolved"].includes(String(c.status || "open")))))
      .catch(() => setOldChats([]));
  }, []);

  useEffect(() => {
    setQ(qParam);
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (ticketId) void loadDetail(ticketId);
    else setDetail(null);
  }, [ticketId, loadDetail]);

  // No push channel to the browser: refresh the open chat every 10 s and the list every 30 s.
  useEffect(() => {
    if (!ticketId) return;
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadDetail(ticketId, true);
    }, 10_000);
    return () => window.clearInterval(t);
  }, [ticketId, loadDetail]);
  useEffect(() => {
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadList(true);
    }, 30_000);
    return () => window.clearInterval(t);
  }, [loadList]);

  // Other chats by the same person, for the details panel.
  useEffect(() => {
    const key = detail?.reporter_public_id || detail?.reporter_phone;
    if (!key) {
      setHistory([]);
      return;
    }
    void api<any>(`/support/tickets?${new URLSearchParams({ q: String(key), page_size: "10", sort: "created_at", dir: "desc" })}`)
      .then((r) => setHistory(asTicketList(r).items.filter((t) => t.id !== detail?.id)))
      .catch(() => setHistory([]));
  }, [detail?.id, detail?.reporter_public_id, detail?.reporter_phone]);

  async function patch(body: Record<string, unknown>, ok: string) {
    if (!detail) return;
    setBusy(true);
    try {
      setDetail(await api<SupportTicket>(`/support/tickets/${detail.id}`, { method: "PATCH", body: JSON.stringify(body) }));
      toast.success(ok);
      void loadList(true);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function send(text: string, file: File | null, mode: ComposerMode) {
    if (!detail) return;
    if (file) await uploadChatAttachment(detail.id, file, text, mode !== "reply");
    else await api(`/support/tickets/${detail.id}/messages`, { method: "POST", body: JSON.stringify({ body: text, kind: mode }) });
    await loadDetail(detail.id, true);
    void loadList(true);
  }

  async function escalate() {
    if (!detail || escReason.trim().length < 5) {
      toast.error("Write the reason (at least 5 characters)");
      return;
    }
    setBusy(true);
    try {
      setDetail(
        await api<SupportTicket>(`/support/tickets/${detail.id}/escalate`, {
          method: "POST",
          body: JSON.stringify({ escalated_to: escTo, reason: escReason.trim() }),
        }),
      );
      toast.success(escTo === "super_admin" ? "Escalated to Super Admin. They have been notified." : "Ticket escalated");
      setEscOpen(false);
      setEscReason("");
      void loadList(true);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function resolve() {
    if (!detail || resDetails.trim().length < 5) {
      toast.error("Write what was done (at least 5 characters)");
      return;
    }
    setBusy(true);
    try {
      setDetail(
        await api<SupportTicket>(`/support/tickets/${detail.id}/resolve`, {
          method: "POST",
          body: JSON.stringify({ resolution_type: resType, resolution_details: resDetails.trim() }),
        }),
      );
      toast.success("Resolved. The customer can reply within 7 days to reopen it.");
      setResOpen(false);
      setResDetails("");
      void loadList(true);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  const agents = useMemo<Option[]>(
    () => [{ id: "none", label: "Unassigned" }, ...(meta.agents || []).map((a) => ({ id: a.id, label: `${a.name || "Admin"}${a.role === "super_admin" ? " (Super Admin)" : ""}` }))],
    [meta.agents],
  );
  const statuses = (meta.statuses || []).filter((s) => s.id !== "escalated" || detail?.status === "escalated");
  const filters = FILTERS.filter((f) => f.id !== "escalated" || me?.is_super_admin);
  const filterCount = (id: string) =>
    id === "mine" ? inbox?.mine : id === "unassigned" ? inbox?.unassigned : id === "escalated" ? inbox?.escalated_to_me : undefined;
  const events = (detail?.events || []) as ChatEvent[];
  const booking = detail?.booking as any;

  return (
    <AdminLayout>
      <div className="-m-4 flex h-[calc(100vh-4.5rem)] flex-col md:-m-6" data-testid="support-inbox">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F1E3C8] bg-[#FFFBF3] px-5 py-3 dark:border-white/10 dark:bg-transparent">
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-extrabold">Support Inbox</h1>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setRulesOpen(true)} data-testid="support-rules">
              <BookOpen size={14} /> Support rules
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {inbox ? (
              <span className="text-muted-foreground">
                {inbox.unread} unread · {inbox.mine} mine · {inbox.unassigned} unassigned
                {me?.is_super_admin && inbox.escalated_to_me ? ` · ${inbox.escalated_to_me} escalated to you` : ""}
              </span>
            ) : null}
            {oldChats.length ? (
              <button type="button" onClick={() => setOldOpen(true)} className="text-[#F97316] underline" data-testid="old-chats">
                Old live chats ({oldChats.length})
              </button>
            ) : null}
            <Button className="gap-1.5" onClick={() => setCreateOpen(true)} data-testid="new-ticket">
              <Plus size={16} /> New ticket
            </Button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* List */}
          <aside className={`w-full shrink-0 flex-col border-r border-[#F1E3C8] bg-white dark:border-white/10 dark:bg-transparent md:flex md:w-[340px] ${ticketId ? "hidden" : "flex"}`}>
            <form
              className="p-3"
              onSubmit={(e) => {
                e.preventDefault();
                go({ q });
              }}
            >
              <div className="relative">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, phone, ticket, booking" className="pl-8" data-testid="inbox-search" />
              </div>
            </form>
            <div className="flex flex-wrap gap-1.5 border-b border-[#f3efe6] px-3 pb-2.5 dark:border-white/10">
              {filters.map((f) => {
                const n = filterCount(f.id);
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => go({ f: f.id })}
                    data-testid={`inbox-filter-${f.id}`}
                    className={`rounded-full border px-2.5 py-1 text-xs ${filter === f.id ? "border-[#16233F] bg-[#16233F] text-white" : "bg-white dark:bg-transparent"}`}
                  >
                    {f.label}
                    {n ? ` ${n}` : ""}
                  </button>
                );
              })}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {loading ? <p className="p-4 text-sm text-muted-foreground">Loading…</p> : null}
              {!loading && !items.length ? <p className="p-4 text-sm text-muted-foreground">No chats here.</p> : null}
              {items.map((t) => (
                <TicketRow key={t.id} t={t} active={t.id === ticketId} onOpen={() => go({ ticket: t.id })} />
              ))}
            </div>
          </aside>

          {/* Chat */}
          <section className={`min-w-0 flex-1 flex-col ${ticketId ? "flex" : "hidden md:flex"}`}>
            {!detail ? (
              <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                {ticketId ? "Loading…" : "Pick a chat on the left."}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#F1E3C8] bg-white px-5 py-3 dark:border-white/10 dark:bg-transparent">
                  <div className="min-w-0">
                    <button type="button" className="mb-1 inline-flex items-center gap-1 text-xs text-muted-foreground md:hidden" onClick={() => go({ ticket: null })}>
                      <ArrowLeft size={13} /> All chats
                    </button>
                    <h2 className="flex flex-wrap items-center gap-2 text-base font-extrabold" data-testid="chat-subject">
                      {detail.subject}
                      <Badge className={priorityClass(detail.priority)}>{detail.priority_label}</Badge>
                      <Badge className={statusClass(detail.status)}>
                        {detail.status === "escalated" && detail.escalated_to ? `Escalated · ${detail.escalated_to_label}` : detail.status_label}
                      </Badge>
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      {detail.ticket_number} · {detail.reporter_name || detail.guest_name} · {detail.category_label}
                      {detail.sla_due_at ? ` · SLA due ${formatDisplayDateTime(detail.sla_due_at)}` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {me?.is_super_admin && detail.status === "escalated" ? (
                      <Button variant="outline" size="sm" className="gap-1" disabled={busy} onClick={() => void patch({ status: "in_progress" }, "Handed back. Pick an agent in Details if needed.")} data-testid="hand-back">
                        <Undo2 size={14} /> Hand back
                      </Button>
                    ) : null}
                    {detail.status !== "escalated" || me?.is_super_admin ? (
                      <Button variant="outline" size="sm" className="gap-1" disabled={busy || lockedForMe} onClick={() => setEscOpen(true)} data-testid="escalate">
                        <ShieldAlert size={14} /> Escalate
                      </Button>
                    ) : null}
                    {!["resolved", "closed"].includes(String(detail.status)) ? (
                      <Button variant="outline" size="sm" className="gap-1 border-emerald-300 text-emerald-700" disabled={busy || lockedForMe} onClick={() => setResOpen(true)} data-testid="resolve">
                        <CheckCircle2 size={14} /> Resolve
                      </Button>
                    ) : null}
                  </div>
                </div>
                {lockedForMe ? (
                  <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-5 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-200" data-testid="locked-banner">
                    <AlertTriangle size={14} /> Escalated to the Super Admin. You can reply and add notes; only a Super Admin can change status, agent or priority.
                  </div>
                ) : null}
                {booking ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[#FED7AA] bg-[#FFF7ED] px-5 py-2 text-[13px] dark:border-white/10 dark:bg-white/5">
                    <span>
                      📅 <b>{booking.service_name}</b> · {booking.booking_number} · {formatDisplayDate(booking.booking_date)} {String(booking.start_time || "").slice(0, 5)}
                    </span>
                    {booking.pujari_name ? <span>· Pujari {booking.pujari_name}</span> : null}
                    <Link href={adminPath(`/bookings/${booking.id}`)} className="font-semibold text-[#F97316]">
                      Open booking →
                    </Link>
                  </div>
                ) : null}
                <div className="min-h-0 flex-1 overflow-y-auto bg-[#FFFCF7] px-5 py-4 dark:bg-transparent">
                  <ChatThread
                    events={events}
                    viewer="admin"
                    otherLastReadAt={detail.reporter_last_read_at}
                    labels={{ you: "You", seen: "Seen", support: "B-Seva Support" }}
                  />
                </div>
                <ChatComposer
                  admin
                  quickReplies={meta.quick_replies || []}
                  onSend={send}
                  placeholder={`Reply to ${detail.reporter_name || "the customer"}… they see it in the app and get a notification`}
                  sendLabel="Send"
                  attachLabel="Attach photo or PDF"
                  problems={{ fileType: "Attach a photo (JPG, PNG, WebP) or a PDF", fileTooBig: "The file must be under 8 MB" }}
                />
              </>
            )}
          </section>

          {/* Details */}
          {detail ? (
            <aside className="hidden w-[310px] shrink-0 overflow-y-auto border-l border-[#F1E3C8] bg-white p-4 text-sm dark:border-white/10 dark:bg-transparent xl:block" data-testid="details-panel">
              <div className="flex items-center gap-3">
                <span className={`flex h-10 w-10 items-center justify-center rounded-full text-sm font-bold text-white ${avatarClass(String(detail.user_id || detail.id))}`}>
                  {initials(detail.reporter_name || detail.guest_name)}
                </span>
                <div className="min-w-0">
                  <b className="block truncate">{detail.reporter_name || detail.guest_name}</b>
                  <span className="text-xs text-muted-foreground">
                    {reporterKind(detail)} · {detail.reporter_public_id || "—"}
                  </span>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {detail.reporter_phone ? (
                  <>
                    <a href={`tel:${detail.reporter_phone}`} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-semibold">
                      <Phone size={13} /> Call
                    </a>
                    <a href={`https://wa.me/${String(detail.reporter_phone).replace(/\D/g, "")}`} target="_blank" rel="noreferrer" className="rounded-md border px-2.5 py-1.5 text-xs font-semibold">
                      WhatsApp
                    </a>
                  </>
                ) : null}
                {detail.user_id ? (
                  <Link
                    href={adminPath(reporterKind(detail) === "Pujari" ? `/pujaris/${detail.user_id}` : `/customers/${detail.user_id}`)}
                    className="rounded-md border px-2.5 py-1.5 text-xs font-semibold"
                  >
                    Profile
                  </Link>
                ) : null}
              </div>
              <h4 className="mb-1.5 mt-4 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Ticket</h4>
              <div className="space-y-1.5">
                <SelectRow label="Status" value={String(detail.status)} options={statuses} disabled={busy || lockedForMe} testId="detail-status"
                  onChange={(v) => void patch({ status: v }, "Status updated")} />
                <SelectRow label="Priority" value={String(detail.priority)} options={meta.priorities || []} disabled={busy || lockedForMe} testId="detail-priority"
                  onChange={(v) => void patch({ priority: v }, "Priority updated")} />
                <SelectRow label="Agent" value={String(detail.assigned_admin_id || "none")} options={agents} disabled={busy || lockedForMe} testId="detail-agent"
                  onChange={(v) => void patch(v === "none" ? { unassign: true } : { assigned_admin_id: v }, v === "none" ? "Unassigned" : "Assigned. They have been notified.")} />
                <SelectRow label="Category" value={String(detail.category)} options={meta.categories || []} disabled={busy} testId="detail-category"
                  onChange={(v) => void patch({ category: v }, "Category updated")} />
              </div>
              {detail.status === "escalated" && detail.escalation_reason ? (
                <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
                  <b>Escalated to {detail.escalated_to_label}</b>
                  <p className="mt-1 whitespace-pre-wrap">{detail.escalation_reason}</p>
                </div>
              ) : null}
              {booking ? (
                <>
                  <h4 className="mb-1.5 mt-4 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Linked booking</h4>
                  <div className="rounded-lg border border-[#F1E3C8] bg-[#FFFBF3] p-2.5 dark:bg-white/5">
                    <b>{booking.service_name}</b>
                    <p className="text-xs text-muted-foreground">
                      {booking.booking_number} · {formatDisplayDate(booking.booking_date)} · {booking.location_label || "—"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Customer {booking.customer_name || "—"} · Pujari {booking.pujari_name || "—"}
                    </p>
                    {booking.settlement ? (
                      <p className="mt-1 text-xs">
                        Settlement ₹{Math.round(Number(booking.settlement.settlement_amount_paise || 0) / 100).toLocaleString("en-IN")} · {booking.settlement.status}
                        {booking.settlement.payment_reference ? ` · ${String(booking.settlement.payment_method || "").toUpperCase()} ${booking.settlement.payment_reference}` : ""}
                      </p>
                    ) : null}
                  </div>
                </>
              ) : null}
              <h4 className="mb-1.5 mt-4 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Past chats ({history.length})</h4>
              {history.length ? (
                history.slice(0, 6).map((h) => (
                  <button key={h.id} type="button" onClick={() => go({ ticket: h.id })} className="flex w-full items-center justify-between gap-2 border-b border-[#f5f0e6] py-1.5 text-left text-xs dark:border-white/10">
                    <span className="truncate">{h.subject}</span>
                    <Badge className={`${statusClass(h.status)} px-2 py-0 text-[10px]`}>{h.status_label}</Badge>
                  </button>
                ))
              ) : (
                <p className="text-xs text-muted-foreground">None</p>
              )}
              {detail.rating ? (
                <p className="mt-3 text-xs">
                  Rated {"⭐".repeat(Number(detail.rating))} {detail.feedback ? `· “${detail.feedback}”` : ""}
                </p>
              ) : null}
            </aside>
          ) : null}
        </div>
      </div>

      <CreateTicketDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        agents={meta.agents || []}
        onCreated={(id) => {
          notifyBadgesChanged();
          go({ ticket: id });
          void loadList(true);
        }}
      />

      <Dialog open={rulesOpen} onOpenChange={setRulesOpen}>
        <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl" data-testid="support-rules-dialog">
          <DialogHeader>
            <DialogTitle>Support rules</DialogTitle>
          </DialogHeader>
          <div className="-mr-2 min-h-0 space-y-5 overflow-y-auto pr-2 text-sm">
            <section>
              <h3 className="mb-1 font-semibold">Time to resolve (SLA)</h3>
              <p className="mb-2 text-muted-foreground">Each chat is due this long after it starts. Changing the priority on a chat changes its due time.</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {(meta.priorities || []).map((p) => (
                  <div key={p.id} className="rounded-lg border p-2.5">
                    <Badge className={priorityClass(p.id)}>{p.label}</Badge>
                    <p className="mt-1 text-base font-bold">{meta.sla_hours?.[p.id] ?? "—"} hours</p>
                  </div>
                ))}
              </div>
            </section>

            {meta.rules ? (
              <section>
                <h3 className="mb-1 font-semibold">Starting priority</h3>
                <p className="mb-2 text-muted-foreground">
                  A chat about a booking whose puja starts within {meta.rules.urgent_before_start_hours} hours, or started less than{" "}
                  {meta.rules.urgent_after_start_hours} hours ago, starts as <b>Urgent</b>. Otherwise it starts by category:
                </p>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {meta.rules.category_priority.map((c) => (
                    <div key={c.id} className="flex items-center justify-between rounded-lg border px-2.5 py-1.5">
                      <span>{c.label}</span>
                      <Badge className={priorityClass(c.priority)}>{cap(c.priority)}</Badge>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            <section>
              <h3 className="mb-1 font-semibold">Escalation</h3>
              <p className="text-muted-foreground">
                Escalate a chat to: {(meta.escalation_teams || []).map((t) => t.label).join(", ") || "Super Admin"}. A chat escalated to Super Admin is
                locked for admins until a Super Admin hands it back; admins can still add internal notes.
              </p>
            </section>

            {meta.rules ? (
              <section>
                <h3 className="mb-1 font-semibold">Resolved chats</h3>
                <p className="text-muted-foreground">
                  The customer or pujari can reply to a resolved chat for {meta.rules.reopen_by_reply_days} days, and the reply reopens it. After that they
                  raise a new ticket.
                </p>
              </section>
            ) : null}

            {meta.quick_replies?.length ? (
              <section>
                <h3 className="mb-2 font-semibold">Quick replies</h3>
                <div className="space-y-2">
                  {meta.quick_replies.map((q) => (
                    <div key={q.label} className="rounded-lg border p-2.5">
                      <b>{q.label}</b>
                      <p className="text-muted-foreground">{q.text}</p>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={oldOpen} onOpenChange={setOldOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Old live chats</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Chats started in the old live-chat box. Move one to the inbox to answer it there; its messages come with it.
          </p>
          <div className="max-h-80 space-y-2 overflow-y-auto">
            {oldChats.map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-2 rounded-lg border p-2.5 text-sm">
                <span className="min-w-0">
                  <b className="block truncate">{c.customer_name || c.subject || "Live chat"}</b>
                  <span className="text-xs text-muted-foreground">{formatDisplayDateTime(c.updated_at || c.created_at)}</span>
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    try {
                      const res = await api<{ id: string }>(`/support/conversations/${c.id}/to-ticket`, { method: "POST", body: JSON.stringify({}) });
                      setOldChats((rows) => rows.filter((r) => r.id !== c.id));
                      setOldOpen(false);
                      go({ ticket: res.id });
                      void loadList(true);
                    } catch (e: any) {
                      toast.error(e.message);
                    }
                  }}
                >
                  Move to inbox
                </Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={escOpen} onOpenChange={setEscOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Escalate ticket</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label>Escalate to</Label>
              <Select value={escTo} onValueChange={setEscTo}>
                <SelectTrigger data-testid="escalate-to">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(meta.escalation_teams || [{ id: "super_admin", label: "Super Admin" }]).map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {escTo === "super_admin" ? (
                <p className="text-xs text-muted-foreground">
                  Every Super Admin is notified. Until one hands it back, other admins can only reply and add notes.
                </p>
              ) : null}
            </div>
            <div className="space-y-1">
              <Label>Reason (internal; the customer only sees that it was passed to a senior team member)</Label>
              <Textarea value={escReason} onChange={(e) => setEscReason(e.target.value)} rows={3} data-testid="escalate-reason" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEscOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void escalate()} disabled={busy} data-testid="escalate-confirm">
              Escalate
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={resOpen} onOpenChange={setResOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Resolve ticket</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label>What was done</Label>
              <Select value={resType} onValueChange={setResType}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(meta.resolution_types || []).map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Message to the customer (shown in the chat)</Label>
              <Textarea value={resDetails} onChange={(e) => setResDetails(e.target.value)} rows={3} data-testid="resolve-details" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void resolve()} disabled={busy} data-testid="resolve-confirm">
              Resolve
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AdminLayout>
  );
}
