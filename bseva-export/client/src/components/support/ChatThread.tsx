import { useEffect, useRef, useState } from "react";
import { FileText, Paperclip } from "lucide-react";
import { toast } from "sonner";
import {
  attachmentObjectUrl,
  chatTime,
  eventShape,
  fileSize,
  type ChatEvent,
} from "@/lib/supportChat";

type Labels = {
  you: string;
  seen: string;
  support: string;
  resolution?: string;
  internalNote?: string;
};

function AttachmentView({ a, dark }: { a: NonNullable<ChatEvent["attachment"]>; dark: boolean }) {
  const isImage = a.type.startsWith("image/");
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!isImage) return;
    let live = true;
    attachmentObjectUrl(a.url)
      .then((u) => live && setSrc(u))
      .catch(() => live && setSrc(null));
    return () => {
      live = false;
    };
  }, [a.url, isImage]);

  async function open() {
    try {
      window.open(await attachmentObjectUrl(a.url), "_blank", "noopener");
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  if (isImage) {
    return (
      <button type="button" onClick={() => void open()} className="block" data-testid="chat-attachment-image">
        {src ? (
          <img src={src} alt={a.name} className="max-h-60 max-w-full rounded-lg object-contain" />
        ) : (
          <span className="flex h-24 w-40 items-center justify-center rounded-lg bg-black/5 text-xs">{a.name}</span>
        )}
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => void open()}
      data-testid="chat-attachment-file"
      className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${dark ? "bg-white/10" : "bg-black/5"}`}
    >
      {a.type === "application/pdf" ? <FileText size={18} /> : <Paperclip size={18} />}
      <span className="min-w-0">
        <span className="block truncate font-medium">{a.name}</span>
        <span className="block text-[11px] opacity-70">{fileSize(a.size)}</span>
      </span>
    </button>
  );
}

/**
 * The conversation of one support chat. `viewer` decides which side each bubble sits on:
 * the reporter sees their own messages on the right; admins see B-Seva's replies on the right.
 */
export default function ChatThread({
  events,
  viewer,
  otherLastReadAt,
  labels,
  onQuickReply,
  canQuickReply = true,
}: {
  events: ChatEvent[];
  viewer: "reporter" | "admin";
  /** The other side's read marker: show "Seen" under own messages older than it. */
  otherLastReadAt?: string | null;
  labels: Labels;
  onQuickReply?: (text: string) => void;
  canQuickReply?: boolean;
}) {
  const endRef = useRef<HTMLDivElement | null>(null);
  const last = events[events.length - 1]?.id;
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [last]);
  const seenAt = otherLastReadAt ? new Date(otherLastReadAt).getTime() : 0;
  const lastBot = [...events].reverse().find((e) => eventShape(e) !== "line");

  return (
    <div className="flex flex-col gap-3" data-testid="chat-thread">
      {events.map((e) => {
        const shape = eventShape(e);
        if (shape === "line") {
          return (
            <div key={e.id} className="self-center rounded-full bg-[#F3EEE4] px-3 py-1 text-center text-xs text-muted-foreground dark:bg-white/10">
              {e.body}
              {e.created_at ? <span className="ml-1 opacity-70">· {chatTime(e.created_at)}</span> : null}
            </div>
          );
        }
        if (shape === "note") {
          return (
            <div key={e.id} className="rounded-xl border border-dashed border-yellow-500 bg-yellow-50 px-3.5 py-2.5 text-sm text-yellow-900 dark:bg-yellow-500/10 dark:text-yellow-200" data-testid="chat-note">
              <p className="whitespace-pre-wrap">
                <b>{e.event_type === "call_note" ? "Call log" : labels.internalNote || "Internal note"}</b>
                <span className="opacity-80"> (customer can't see)</span>
                {e.body ? <> — {e.body}</> : null}
              </p>
              {e.attachment ? <div className="mt-2"><AttachmentView a={e.attachment} dark={false} /></div> : null}
              <p className="mt-1 text-[11px] opacity-70">{e.actor_name || e.author?.name} · {chatTime(e.created_at)}</p>
            </div>
          );
        }
        const mine = viewer === "reporter" ? shape === "reporter" : shape === "team";
        const isBot = e.author?.kind === "bot";
        const who = viewer === "reporter"
          ? shape === "reporter" ? labels.you : e.author?.name || labels.support
          : shape === "team" ? (isBot ? e.author?.name : e.actor_name || e.author?.name) : e.actor_name || e.author?.name;
        const created = e.created_at ? new Date(e.created_at).getTime() : 0;
        const bubble = mine
          ? viewer === "reporter"
            ? "bg-[#F97316] text-white"
            : "bg-[#16233F] text-white"
          : "border border-[#EEE4D2] bg-white text-foreground dark:border-white/10 dark:bg-white/5";
        return (
          <div key={e.id} className={`flex flex-col ${mine ? "items-end" : "items-start"}`}>
            <div className={`max-w-[80%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${bubble} ${mine ? "rounded-tr-md" : "rounded-tl-md"}`} data-testid={mine ? "chat-bubble-mine" : "chat-bubble-theirs"}>
              {e.event_type === "resolution_added" ? (
                <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide opacity-80">{labels.resolution || "Resolution"}</p>
              ) : null}
              {e.attachment ? <div className={e.body ? "mb-2" : ""}><AttachmentView a={e.attachment} dark={mine} /></div> : null}
              {e.body ? <p className="whitespace-pre-wrap break-words">{e.body}</p> : null}
              {e.card ? (
                <div className={`mt-2 rounded-lg border px-3 py-2 ${mine ? "border-white/30" : "border-[#F1E3C8] bg-[#FFFBF3] dark:bg-white/5"}`}>
                  {e.card.title ? <p className="font-semibold">{e.card.title}</p> : null}
                  {e.card.subtitle ? <p className="text-xs opacity-80">{e.card.subtitle}</p> : null}
                </div>
              ) : null}
              <p className={`mt-1 text-[11px] ${mine ? "opacity-80" : "text-muted-foreground"}`}>
                {who} · {chatTime(e.created_at)}
                {mine && seenAt && created && created <= seenAt ? ` · ${labels.seen} ✓✓` : ""}
              </p>
            </div>
            {e.quick_replies?.length && !mine && canQuickReply && onQuickReply && lastBot?.id === e.id ? (
              <div className="mt-2 flex max-w-[80%] flex-wrap gap-1.5">
                {e.quick_replies.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => onQuickReply(q)}
                    className="rounded-full border border-[#FED7AA] bg-[#FFF7ED] px-3 py-1 text-xs font-medium text-[#9A3412] hover:bg-[#FFEDD5]"
                  >
                    {q}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
      <div ref={endRef} />
    </div>
  );
}
