import { useEffect, useState } from "react";
import { KeyRound, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

type Channel = "email" | "whatsapp" | "sms" | "widget";
type ChannelRow = { channel: Channel; label: string; selectable: boolean; configured: boolean };
type View = {
  selected: Channel;
  effective: Channel;
  channels: ChannelRow[];
  history: { actor_name: string; reason: string; created_at: string }[];
};

const HINTS: Record<Channel, string> = {
  email: "A 6-digit code to the email address.",
  whatsapp: "A code on WhatsApp from B-Seva's own number.",
  sms: "A code by SMS to the mobile number.",
  widget: "A code on WhatsApp through the MSG91 OTP widget (sent from MSG91's \"Verify\" number).",
};

function when(iso: string) {
  return new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Super Admin only: the one channel that sends registration and sign-in codes to customers and pujaris.
 * Changing it asks for the MPIN and is recorded in the security audit log. Password sign-in is always available.
 */
export default function LoginMethodsCard() {
  const [view, setView] = useState<View | null>(null);
  const [pending, setPending] = useState<ChannelRow | null>(null);
  const [mpin, setMpin] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<View>("/admin/security/otp-channel")
      .then(setView)
      .catch((e: Error) => toast.error(e.message || "Couldn't load the verification code setting"));
  }, []);

  function choose(row: ChannelRow) {
    if (!row.selectable || row.channel === view?.selected) return;
    setMpin("");
    setPending(row);
  }

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (!pending) return;
    setSaving(true);
    try {
      const next = await api<View>("/admin/security/otp-channel", {
        method: "PUT",
        body: JSON.stringify({ channel: pending.channel, mpin }),
      });
      setView(next);
      toast.success(`Codes now go by ${pending.label}.`);
      setPending(null);
    } catch (err: any) {
      toast.error(err.message || "Couldn't save the change");
    } finally {
      setSaving(false);
      setMpin("");
    }
  }

  return (
    <Card id="settings-login-methods" className="scroll-mt-24">
      <CardHeader>
        <CardTitle className="">Verification Codes</CardTitle>
        <p className="text-sm text-muted-foreground">
          Choose where customers and pujaris get their registration and sign-in codes. Password sign-in is always
          available. Changing this needs your MPIN.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {!view ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        <div role="radiogroup" aria-label="Verification code channel" className="space-y-3">
          {view?.channels.map((row) => {
            const selected = view.selected === row.channel;
            return (
              <button
                key={row.channel}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-disabled={!row.selectable}
                onClick={() => choose(row)}
                disabled={saving}
                className={cn(
                  "flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors",
                  selected && "border-primary ring-1 ring-primary",
                  row.selectable ? "hover:bg-muted/50" : "cursor-not-allowed opacity-60",
                )}
              >
                <span
                  className={cn(
                    "mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
                    selected ? "border-primary" : "border-muted-foreground/50",
                  )}
                  aria-hidden="true"
                >
                  {selected ? <span className="h-2 w-2 rounded-full bg-primary" /> : null}
                </span>
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-2 font-medium">
                    {row.label}
                    {!row.selectable ? (
                      <span className="rounded-full border px-2 py-0.5 text-xs font-normal text-muted-foreground">
                        Coming soon
                      </span>
                    ) : null}
                  </span>
                  <span className="block text-sm text-muted-foreground">{HINTS[row.channel]}</span>
                  {selected && !row.configured && row.selectable ? (
                    <span className="mt-1 flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300">
                      <TriangleAlert className="h-3.5 w-3.5" aria-hidden="true" />
                      Chosen, but the widget token isn't set on the server yet, so codes go by email for now.
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
        {view?.history.length ? (
          <div className="pt-2">
            <p className="mb-1 text-xs font-medium text-muted-foreground">Recent changes</p>
            <ul className="space-y-0.5 text-xs text-muted-foreground">
              {view.history.slice(0, 5).map((h, i) => (
                <li key={i}>
                  {when(h.created_at)} · {h.actor_name}: {h.reason}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>

      <Dialog open={Boolean(pending)} onOpenChange={(open) => !open && !saving && setPending(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="">{pending ? `Send codes by ${pending.label}?` : ""}</DialogTitle>
          </DialogHeader>
          <form id="otp-channel-mpin" className="space-y-2" onSubmit={confirm}>
            <Label htmlFor="otp-channel-mpin-input">Enter your MPIN to confirm</Label>
            <Input
              id="otp-channel-mpin-input"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={12}
              value={mpin}
              onChange={(e) => setMpin(e.target.value.replace(/\D/g, ""))}
              autoFocus
              required
            />
          </form>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setPending(null)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" form="otp-channel-mpin" disabled={saving || mpin.length < 4}>
              <KeyRound className="mr-2 h-4 w-4" aria-hidden="true" />
              {saving ? "Saving…" : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
