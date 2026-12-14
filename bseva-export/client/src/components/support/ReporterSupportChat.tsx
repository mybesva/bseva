import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { ArrowLeft, MessageCircle, Paperclip, Phone, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import ChatThread from "@/components/support/ChatThread";
import ChatComposer from "@/components/support/ChatComposer";
import { WhatsAppIcon } from "@/components/MarketingLayout";
import { api, apiBookings } from "@/lib/api";
import { useI18n } from "@/i18n/I18nProvider";
import { telHref, usePublicConfig, whatsappHref } from "@/hooks/usePublicConfig";
import { formatDisplayDate } from "@/lib/formatDate";
import { asTicketList, CATEGORY_LABELS, type SupportTicket } from "@/lib/supportTickets";
import { ATTACH_ACCEPT, attachmentProblem, shortAgo, uploadChatAttachment, type ChatEvent } from "@/lib/supportChat";

const STATUS_TONE: Record<string, string> = {
  open: "bg-sky-100 text-sky-800",
  in_progress: "bg-violet-100 text-violet-800",
  waiting_for_user: "bg-amber-100 text-amber-900",
  escalated: "bg-orange-100 text-orange-800",
  resolved: "bg-emerald-100 text-emerald-800",
  closed: "bg-gray-100 text-gray-700",
};

/** Select items cannot use an empty value, so "not about a booking" gets its own. */
const NO_BOOKING = "__none__";

function rupees(p?: number | null) {
  return `₹${Math.round(Number(p || 0) / 100).toLocaleString("en-IN")}`;
}

/**
 * Help & Support for customers and pujaris: their chats on the left, the open chat on the right
 * (one column on phones). `basePath` is /customer/support or /pujari/support; a chat is basePath/{id}.
 */
export default function ReporterSupportChat({
  basePath,
  categories,
  pujari = false,
}: {
  basePath: string;
  categories: readonly string[];
  pujari?: boolean;
}) {
  const { t } = useI18n();
  const { config } = usePublicConfig();
  const [location, setLocation] = useLocation();
  const search = useSearch();
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const pathId = location.startsWith(`${basePath}/`) ? location.slice(basePath.length + 1).split("/")[0] : "";
  const chatId = pathId && pathId !== "new" ? decodeURIComponent(pathId) : params.get("ticket") || "";
  const creating = pathId === "new" || params.get("new") === "1";

  const [items, setItems] = useState<SupportTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [chat, setChat] = useState<SupportTicket | null>(null);
  const [bookings, setBookings] = useState<any[]>([]);
  const [topic, setTopic] = useState<string>(categories[0]);
  const [bookingId, setBookingId] = useState<string>(params.get("booking") || "");
  const [message, setMessage] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [rating, setRating] = useState(0);

  const label = (k: string, fallback: string) => {
    const v = t(k);
    return v === k ? fallback : v;
  };
  const topicLabel = (id: string) => {
    const key = `web.support.category.${id}`;
    const v = t(key);
    return v === key ? CATEGORY_LABELS[id] || id : v;
  };
  const statusLabel = (s: string) => label(`chat.status.${s}`, s);

  const loadList = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      setItems(asTicketList(await api("/support/tickets?sort=last_activity_at&dir=desc&page_size=50")).items);
    } catch (e: any) {
      if (!quiet) toast.error(e.message);
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  const loadChat = useCallback(async (id: string, quiet = false) => {
    try {
      setChat(await api<SupportTicket>(`/support/tickets/${encodeURIComponent(id)}`));
      setItems((rows) => rows.map((r) => (r.id === id ? { ...r, unread_count: 0 } : r)));
    } catch (e: any) {
      if (!quiet) toast.error(e.message);
    }
  }, []);

  useEffect(() => {
    void loadList();
    apiBookings<any>(1, 30)
      .then((r: any) => setBookings(Array.isArray(r) ? r : r?.items || []))
      .catch(() => setBookings([]));
  }, [loadList]);

  useEffect(() => {
    if (chatId) void loadChat(chatId);
    else setChat(null);
  }, [chatId, loadChat]);

  useEffect(() => {
    if (!chatId) return;
    const iv = window.setInterval(() => document.visibilityState === "visible" && void loadChat(chatId, true), 10_000);
    return () => window.clearInterval(iv);
  }, [chatId, loadChat]);
  useEffect(() => {
    const iv = window.setInterval(() => document.visibilityState === "visible" && void loadList(true), 30_000);
    return () => window.clearInterval(iv);
  }, [loadList]);

  function open(id: string | null) {
    setLocation(id ? `${basePath}/${encodeURIComponent(id)}` : basePath);
  }

  async function startChat() {
    if (message.trim().length < 10) {
      toast.error(label("chat.messageHint", "At least 10 characters"));
      return;
    }
    setSending(true);
    try {
      const res = await api<{ id: string }>("/support/tickets", {
        method: "POST",
        body: JSON.stringify({ category: topic, description: message.trim(), related_booking_id: bookingId || null }),
      });
      if (file) {
        try {
          await uploadChatAttachment(res.id, file);
        } catch (e: any) {
          toast.error(e.message);
        }
      }
      setMessage("");
      setFile(null);
      await loadList(true);
      open(res.id);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSending(false);
    }
  }

  async function send(text: string, f: File | null) {
    if (!chat) return;
    if (f) await uploadChatAttachment(chat.id, f, text);
    else await api(`/support/tickets/${chat.id}/messages`, { method: "POST", body: JSON.stringify({ body: text }) });
    await loadChat(chat.id, true);
    void loadList(true);
  }

  async function rate(stars: number, resolved: "yes" | "no") {
    if (!chat) return;
    try {
      await api(`/support/tickets/${chat.id}/feedback`, { method: "POST", body: JSON.stringify({ rating: stars || null, resolved }) });
      toast.success(label("chat.rateThanks", "Thank you for your feedback 🙏"));
      if (resolved === "no") {
        await api(`/support/tickets/${chat.id}/messages`, { method: "POST", body: JSON.stringify({ body: label("chat.stillNeedHelp", "Still need help") }) });
      }
      await loadChat(chat.id, true);
      void loadList(true);
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  const booking = chat?.booking as any;
  const settlement = booking?.settlement;
  const events = (chat?.events || []) as ChatEvent[];
  const showRating = chat?.status === "resolved" && !chat?.rating;
  const phone = config.support_phone || config.bseva_whatsapp_number;
  const bookingOptions = useMemo(() => bookings.slice(0, 20), [bookings]);

  const listPane = (
    <aside className={`w-full shrink-0 flex-col rounded-2xl border border-[#F1E3C8] bg-white dark:border-white/10 dark:bg-transparent lg:flex lg:w-[340px] ${chatId || creating ? "hidden" : "flex"}`}>
      <div className="space-y-2 border-b border-[#f3efe6] p-3 dark:border-white/10">
        <Button className="w-full gap-2" onClick={() => setLocation(`${basePath}/new`)} data-testid="chat-new">
          <MessageCircle size={16} /> {label("chat.newChat", "Start a new chat")}
        </Button>
        <div className="grid grid-cols-2 gap-2">
          <a href={telHref(phone)} className="inline-flex items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-sm font-medium">
            <Phone size={14} /> {label("chat.call", "Call")}
          </a>
          <a href={whatsappHref(config.bseva_whatsapp_number)} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-sm font-medium">
            <span className="text-[#25D366]"><WhatsAppIcon size="1rem" /></span> WhatsApp
          </a>
        </div>
      </div>
      <p className="px-3.5 pt-3 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{label("chat.yourChats", "Your chats")}</p>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? <p className="p-4 text-sm text-muted-foreground">…</p> : null}
        {!loading && !items.length ? <p className="p-4 text-sm text-muted-foreground">{label("chat.empty", "No chats yet.")}</p> : null}
        {items.map((it) => (
          <button
            key={it.id}
            type="button"
            onClick={() => open(it.id)}
            data-testid="reporter-chat-row"
            className={`block w-full border-b border-[#f3efe6] px-3.5 py-3 text-left hover:bg-[#FFF8EE] dark:border-white/10 dark:hover:bg-white/5 ${it.id === chatId ? "border-l-[3px] border-l-[#F97316] bg-[#FFF4E6] dark:bg-white/10" : ""}`}
          >
            <span className="flex items-center justify-between gap-2">
              <b className="truncate text-sm">{it.subject}</b>
              {it.unread_count ? <span className="shrink-0 rounded-full bg-[#F97316] px-1.5 text-[11px] font-bold text-white">{it.unread_count}</span> : null}
            </span>
            <span className="mt-0.5 block truncate text-xs text-muted-foreground">
              {it.last_message?.author_kind === "reporter" ? `${label("chat.you", "You")}: ` : it.last_message ? `${label("chat.supportName", "B-Seva Support")}: ` : ""}
              {it.last_message?.body || ""}
            </span>
            <span className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <span className={`rounded-full px-2 py-0.5 font-semibold ${STATUS_TONE[it.status] || STATUS_TONE.open}`}>{statusLabel(it.status)}</span>
              {it.booking_number ? `· ${it.booking_number}` : ""} · {shortAgo(it.last_activity_at || it.created_at)}
            </span>
          </button>
        ))}
      </div>
      <p className="border-t border-[#f3efe6] p-3 text-xs text-muted-foreground dark:border-white/10">{label("chat.replyTime", "We usually reply within 1 hour")}</p>
    </aside>
  );

  const newPane = (
    <section className="flex min-w-0 flex-1 flex-col overflow-y-auto rounded-2xl border border-[#F1E3C8] bg-white p-5 dark:border-white/10 dark:bg-transparent [&>*]:shrink-0" data-testid="chat-new-form">
      <button type="button" className="mb-3 inline-flex items-center gap-1 self-start text-sm text-muted-foreground" onClick={() => open(null)}>
        <ArrowLeft size={14} /> {label("chat.yourChats", "Your chats")}
      </button>
      <h2 className="text-lg font-extrabold">{label("chat.newChat", "Start a new chat")}</h2>
      <p className="mb-4 text-sm text-muted-foreground">{label("chat.replyTime", "")}</p>
      <p className="mb-2 text-sm font-semibold">{label("chat.topicQuestion", "What do you need help with?")}</p>
      <div className="mb-4 flex flex-wrap gap-2">
        {categories.map((c) => (
          <button key={c} type="button" onClick={() => setTopic(c)} data-testid={`chat-topic-${c}`}
            className={`rounded-full border px-3 py-1.5 text-sm ${topic === c ? "border-[#16233F] bg-[#16233F] text-white" : "bg-white dark:bg-transparent"}`}>
            {topicLabel(c)}
          </button>
        ))}
      </div>
      {bookingOptions.length ? (
        <>
          <p className="mb-2 text-sm font-semibold">{label("chat.bookingQuestion", "Which booking? (optional)")}</p>
          <Select value={bookingId || NO_BOOKING} onValueChange={(v) => setBookingId(v === NO_BOOKING ? "" : v)}>
            <SelectTrigger className="mb-4 h-auto min-h-10 w-full sm:max-w-md *:data-[slot=select-value]:min-w-0" data-testid="chat-booking-select">
              <SelectValue placeholder={label("chat.noBooking", "Not about a booking")} />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              <SelectItem value={NO_BOOKING}>{label("chat.noBooking", "Not about a booking")}</SelectItem>
              {bookingOptions.map((b) => (
                <SelectItem key={b.id} value={String(b.id)} data-testid="chat-booking-option">
                  <span className="truncate">{b.service_name || b.service?.name || "Puja"} · {b.booking_number} · {formatDisplayDate(b.booking_date)}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </>
      ) : null}
      <p className="mb-2 text-sm font-semibold">{label("chat.messageLabel", "Your message")}</p>
      <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={5} placeholder={label("chat.messagePlaceholder", "Tell us what happened…")} data-testid="chat-first-message" />
      <p className={`mt-1 text-xs ${message.trim().length && message.trim().length < 10 ? "text-destructive" : "text-muted-foreground"}`}>{label("chat.messageHint", "At least 10 characters")}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-2 text-sm">
          <Paperclip size={14} /> {label("chat.attach", "Photo or PDF")}
          <input type="file" className="hidden" accept={ATTACH_ACCEPT} data-testid="chat-first-file" onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            const p = attachmentProblem(f);
            if (p) toast.error(label(`chat.${p}`, p));
            else setFile(f);
          }} />
        </label>
        {file ? (
          <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs">
            {file.name}
            <button type="button" onClick={() => setFile(null)} aria-label="Remove"><X size={12} /></button>
          </span>
        ) : null}
      </div>
      <Button className="mt-5 self-start px-8" onClick={() => void startChat()} disabled={sending} data-testid="chat-start">
        {sending ? "…" : label("chat.send", "Send")}
      </Button>
    </section>
  );

  const chatPane = (
    <section className={`min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[#F1E3C8] bg-white dark:border-white/10 dark:bg-transparent ${chatId ? "flex" : "hidden lg:flex"}`}>
      {!chat ? (
        <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
          {chatId ? "…" : items.length ? label("chat.pickChat", "Pick a chat on the left, or start a new one.") : label("chat.empty", "No chats yet.")}
        </div>
      ) : (
        <>
          <div className="border-b border-[#F1E3C8] px-5 py-3 dark:border-white/10">
            <button type="button" className="mb-1 inline-flex items-center gap-1 text-xs text-muted-foreground lg:hidden" onClick={() => open(null)}>
              <ArrowLeft size={13} /> {label("chat.yourChats", "Your chats")}
            </button>
            <h2 className="flex flex-wrap items-center gap-2 font-extrabold" data-testid="reporter-chat-subject">
              {chat.subject}
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONE[chat.status] || STATUS_TONE.open}`}>{statusLabel(chat.status)}</span>
            </h2>
            <p className="text-xs text-muted-foreground">{chat.ticket_number}</p>
          </div>
          {booking ? (
            <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-5 py-2 text-[13px] ${settlement ? "border-emerald-200 bg-emerald-50 dark:bg-emerald-500/10" : "border-[#FED7AA] bg-[#FFF7ED] dark:bg-white/5"}`}>
              {settlement && pujari ? (
                <span data-testid="chat-settlement-strip">
                  💰 <b>{label("chat.settlement", "Settlement")}</b> · {booking.booking_number} · {rupees(settlement.settlement_amount_paise)} ·{" "}
                  <b>{settlement.status === "settled" ? label("chat.settlementPaid", "Settlement paid") : label("chat.settlementPending", "Settlement pending")}</b>
                  {settlement.payment_reference ? ` · ${String(settlement.payment_method || "").toUpperCase()} ${settlement.payment_reference}` : ""}
                </span>
              ) : (
                <span>
                  📅 <b>{booking.service_name}</b> · {booking.booking_number} · {formatDisplayDate(booking.booking_date)} {String(booking.start_time || "").slice(0, 5)}
                </span>
              )}
              <Link href={pujari ? (settlement ? "/pujari/earnings" : `/pujari/bookings/${booking.id}`) : `/booking/${booking.id}`} className="font-semibold text-[#F97316]">
                {pujari && settlement ? label("chat.viewEarnings", "View earnings") : label("chat.viewBooking", "View booking")} →
              </Link>
            </div>
          ) : null}
          <div className="min-h-0 flex-1 overflow-y-auto bg-[#FFFCF7] px-5 py-4 dark:bg-transparent">
            <ChatThread
              events={events}
              viewer="reporter"
              otherLastReadAt={chat.team_last_read_at}
              labels={{ you: label("chat.you", "You"), seen: label("chat.seen", "Seen"), support: label("chat.supportName", "B-Seva Support") }}
              onQuickReply={(q) => void send(q, null)}
              canQuickReply={chat.can_reply !== false}
            />
            {showRating ? (
              <div className="mx-auto mt-4 max-w-sm rounded-2xl border border-[#F1E3C8] bg-white p-4 text-center dark:bg-white/5" data-testid="chat-rating">
                <b>{label("chat.rateTitle", "Did we solve your problem?")}</b>
                <div className="my-2 text-2xl">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button key={n} type="button" onClick={() => setRating(n)} aria-label={`${n}`} className={n <= rating ? "" : "opacity-30 grayscale"}>⭐</button>
                  ))}
                </div>
                <div className="flex justify-center gap-2">
                  <Button variant="outline" size="sm" onClick={() => void rate(rating, "no")}>{label("chat.stillNeedHelp", "Still need help")}</Button>
                  <Button size="sm" onClick={() => void rate(rating || 5, "yes")} data-testid="chat-rate-yes">{label("chat.yesThanks", "Yes, thanks")}</Button>
                </div>
              </div>
            ) : null}
          </div>
          {chat.can_reply === false ? (
            <div className="border-t border-[#F1E3C8] px-5 py-3 text-sm text-muted-foreground dark:border-white/10" data-testid="chat-closed-note">
              {label("chat.closedNote", "This chat is closed. Start a new chat if you still need help.")}{" "}
              <button type="button" className="font-semibold text-[#F97316]" onClick={() => setLocation(`${basePath}/new`)}>{label("chat.newChat", "Start a new chat")}</button>
            </div>
          ) : (
            <>
              {chat.status === "resolved" ? (
                <p className="border-t border-[#F1E3C8] px-5 pt-2 text-xs text-muted-foreground dark:border-white/10">{label("chat.resolvedNote", "")}</p>
              ) : null}
              <ChatComposer
                onSend={(txt, f) => send(txt, f)}
                placeholder={label("chat.typeMessage", "Message…")}
                sendLabel={label("chat.send", "Send")}
                attachLabel={label("chat.attach", "Photo or PDF")}
                problems={{ fileType: label("chat.fileType", "Attach a photo or a PDF"), fileTooBig: label("chat.fileTooBig", "The file must be under 8 MB") }}
              />
            </>
          )}
        </>
      )}
    </section>
  );

  return (
    <div className="flex h-[calc(100vh-14rem)] min-h-[520px] gap-4" data-testid="reporter-support">
      {listPane}
      {creating ? newPane : chatPane}
    </div>
  );
}
