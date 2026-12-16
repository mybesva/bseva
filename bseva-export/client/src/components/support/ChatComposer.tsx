import { useRef, useState } from "react";
import { Paperclip, Send, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ATTACH_ACCEPT, attachmentProblem } from "@/lib/supportChat";

export type ComposerMode = "reply" | "internal_note" | "call_note";

/**
 * Message box for a support chat. Admins get Reply / Internal note / Call log and quick replies;
 * customers and pujaris get a plain box. Enter sends, Shift+Enter adds a line.
 */
export default function ChatComposer({
  onSend,
  placeholder,
  sendLabel,
  attachLabel,
  problems,
  admin = false,
  quickReplies = [],
  disabled = false,
}: {
  onSend: (text: string, file: File | null, mode: ComposerMode) => Promise<void>;
  placeholder: string;
  sendLabel: string;
  attachLabel: string;
  problems: { fileType: string; fileTooBig: string };
  admin?: boolean;
  quickReplies?: { label: string; text: string }[];
  disabled?: boolean;
}) {
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<ComposerMode>("reply");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  async function send() {
    const body = text.trim();
    if ((!body && !file) || busy) return;
    setBusy(true);
    try {
      await onSend(body, file, mode);
      setText("");
      setFile(null);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  function pick(f: File | undefined | null) {
    if (!f) return;
    const p = attachmentProblem(f);
    if (p) {
      toast.error(problems[p]);
      return;
    }
    setFile(f);
  }

  const note = mode !== "reply";
  return (
    <div className="border-t border-[#F1E3C8] bg-white px-4 py-3 dark:border-white/10 dark:bg-transparent" data-testid="chat-composer">
      {admin ? (
        <div className="mb-2 inline-flex overflow-hidden rounded-lg border text-xs font-semibold">
          {([
            ["reply", "Reply to customer"],
            ["internal_note", "Internal note"],
            ["call_note", "Call log"],
          ] as [ComposerMode, string][]).map(([m, label]) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={`px-3 py-1.5 ${mode === m ? (m === "reply" ? "bg-[#16233F] text-white" : "bg-yellow-400 text-yellow-950") : "bg-white text-foreground dark:bg-transparent"}`}
              data-testid={`composer-mode-${m}`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {file ? (
        <div className="mb-2 flex items-center gap-2 rounded-lg bg-muted px-3 py-1.5 text-sm">
          <Paperclip size={14} />
          <span className="min-w-0 flex-1 truncate">{file.name}</span>
          <button type="button" onClick={() => setFile(null)} aria-label="Remove file">
            <X size={14} />
          </button>
        </div>
      ) : null}
      <div className={`flex items-end gap-2 rounded-xl border px-2 py-1.5 ${note ? "border-yellow-400 bg-yellow-50 dark:bg-yellow-500/10" : ""}`}>
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          rows={1}
          placeholder={note ? "Only B-Seva admins see this…" : placeholder}
          className="min-h-[40px] flex-1 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0"
          disabled={disabled || busy}
          data-testid="chat-input"
        />
        <input
          ref={fileRef}
          type="file"
          accept={ATTACH_ACCEPT}
          className="hidden"
          data-testid="chat-file-input"
          onChange={(e) => {
            pick(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <Button type="button" variant="ghost" size="icon" onClick={() => fileRef.current?.click()} aria-label={attachLabel} title={attachLabel} disabled={disabled || busy}>
          <Paperclip size={18} />
        </Button>
        <Button type="button" onClick={() => void send()} disabled={disabled || busy || (!text.trim() && !file)} data-testid="chat-send">
          <Send size={16} className="mr-1" />
          {busy ? "…" : sendLabel}
        </Button>
      </div>
      {admin && quickReplies.length && mode === "reply" ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {quickReplies.map((q) => (
            <button
              key={q.label}
              type="button"
              onClick={() => setText((t) => (t.trim() ? `${t.trim()}\n${q.text}` : q.text))}
              className="inline-flex items-center gap-1 rounded-full border border-[#FED7AA] bg-[#FFF7ED] px-2.5 py-1 text-xs text-[#9A3412] hover:bg-[#FFEDD5]"
              title={q.text}
            >
              <Zap size={11} /> {q.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
