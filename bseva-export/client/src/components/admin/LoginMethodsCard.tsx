import { useEffect, useState } from "react";
import { KeyRound, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

type Channel = "email" | "whatsapp" | "sms" | "widget";
type ChannelRow = { channel: Channel; label: string; selectable: boolean; configured: boolean };
type View = {
  selected: Channel;
  effective: Channel;
  /** Customers and pujaris may also sign in with a code (off: password only). Missing on older APIs. */
  login_code_enabled?: boolean;
  /** Second channel customers and pujaris may ask for when a code doesn't arrive. null: no fallback. Missing on
   *  older APIs. fallback_effective is null while the chosen fallback can't deliver. */
  fallback_selected?: Channel | null;
  fallback_effective?: Channel | null;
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
 * Super Admin only: whether customers and pujaris may sign in with a code (off by default: password only), the
 * main channel that sends registration and sign-in codes, and an optional fallback channel. Each change asks for the MPIN and is recorded in the
 * security audit log. Password sign-in is always available.
 */
export default function LoginMethodsCard() {
  const [view, setView] = useState<View | null>(null);
  const [pending, setPending] = useState<ChannelRow | null>(null);
  const [pendingLoginCode, setPendingLoginCode] = useState<boolean | null>(null);
  const [pendingFallback, setPendingFallback] = useState<Channel | "none" | null>(null);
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

  function toggleLoginCode(enabled: boolean) {
    setMpin("");
    setPendingLoginCode(enabled);
  }

  function chooseFallback(value: Channel | "none") {
    if (value === (view?.fallback_selected ?? "none")) return;
    setMpin("");
    setPendingFallback(value);
  }

  function closeDialog() {
    setPending(null);
    setPendingLoginCode(null);
    setPendingFallback(null);
  }

  const labelOf = (c: Channel) => view?.channels.find((r) => r.channel === c)?.label ?? c;
  const fallbackOptions: { value: Channel | "none"; label: string }[] = view
    ? [
        { value: "none", label: "No fallback" },
        ...view.channels
          .filter((r) => r.selectable && r.channel !== view.selected)
          .map((r) => ({ value: r.channel, label: r.label })),
      ]
    : [];
  const dialogOpen = Boolean(pending) || pendingLoginCode !== null || pendingFallback !== null;

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (!pending && pendingLoginCode === null && pendingFallback === null) return;
    setSaving(true);
    try {
      if (pendingFallback !== null) {
        const next = await api<View>("/admin/security/otp-channel/fallback", {
          method: "PUT",
          body: JSON.stringify({ channel: pendingFallback, mpin }),
        });
        setView(next);
        toast.success(pendingFallback === "none" ? "Fallback turned off." : `Fallback is now ${labelOf(pendingFallback)}.`);
      } else if (pendingLoginCode !== null) {
        const next = await api<View>("/admin/security/otp-channel/login-code", {
          method: "PUT",
          body: JSON.stringify({ enabled: pendingLoginCode, mpin }),
        });
        setView(next);
        toast.success(pendingLoginCode ? "Customers and pujaris can now sign in with a code." : "Sign-in is now password only.");
      } else if (pending) {
        const next = await api<View>("/admin/security/otp-channel", {
          method: "PUT",
          body: JSON.stringify({ channel: pending.channel, mpin }),
        });
        setView(next);
        toast.success(`Codes now go by ${pending.label}.`);
      }
      closeDialog();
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
          Choose whether customers and pujaris can sign in with a code, and where their registration and sign-in
          codes go. Password sign-in is always available. Each change needs your MPIN.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {!view ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {view ? (
          <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
            <div className="min-w-0">
              <Label htmlFor="login-code-switch" className="font-medium">
                Sign in with a code
              </Label>
              <p className="text-sm text-muted-foreground">
                {view.login_code_enabled
                  ? "On: customers and pujaris can sign in with their password or a code sent by the channel below."
                  : "Off: customers and pujaris sign in with their password only. Registration codes still go by the channel below."}
              </p>
            </div>
            <Switch
              id="login-code-switch"
              checked={Boolean(view.login_code_enabled)}
              onCheckedChange={toggleLoginCode}
              disabled={saving}
            />
          </div>
        ) : null}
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
        {view ? (
          <div className="space-y-2 rounded-lg border p-3">
            <div>
              <p className="font-medium">Fallback channel</p>
              <p className="text-sm text-muted-foreground">
                If a code doesn't arrive on the main channel above, customers and pujaris can tap "Didn't get the code?"
                and get it here instead. Both channels then work.
              </p>
            </div>
            <div role="radiogroup" aria-label="Fallback channel" className="flex flex-wrap gap-2">
              {fallbackOptions.map((opt) => {
                const selected = (view.fallback_selected ?? "none") === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => chooseFallback(opt.value)}
                    disabled={saving}
                    className={cn(
                      "rounded-full border px-3 py-1.5 text-sm transition-colors",
                      selected ? "border-primary bg-primary/10 font-medium text-foreground ring-1 ring-primary" : "hover:bg-muted/50",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {view.fallback_selected && !view.fallback_effective ? (
              <p className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300">
                <TriangleAlert className="h-3.5 w-3.5" aria-hidden="true" />
                Chosen, but it can't send codes yet (widget token not set), so no fallback is offered for now.
              </p>
            ) : null}
          </div>
        ) : null}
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

      <Dialog open={dialogOpen} onOpenChange={(open) => !open && !saving && closeDialog()}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="">
              {pendingFallback !== null
                ? pendingFallback === "none"
                  ? "Turn off the fallback?"
                  : `Use ${labelOf(pendingFallback)} as the fallback?`
                : pendingLoginCode !== null
                ? pendingLoginCode
                  ? "Turn on sign in with a code?"
                  : "Make sign-in password only?"
                : pending
                  ? `Send codes by ${pending.label}?`
                  : ""}
            </DialogTitle>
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
            <Button type="button" variant="outline" onClick={closeDialog} disabled={saving}>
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
