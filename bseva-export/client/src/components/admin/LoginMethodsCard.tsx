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

type Method = "email_otp" | "whatsapp_otp" | "sms_otp" | "password";
type MethodRow = { method: Method; label: string; enabled: boolean; configured: boolean };
type View = { methods: MethodRow[]; history: { actor_name: string; reason: string; created_at: string }[] };

const HINTS: Record<Method, string> = {
  email_otp: "A code sent to the account's email.",
  whatsapp_otp: "A code on WhatsApp to the registered mobile (MSG91 OTP widget).",
  sms_otp: "A code by SMS to the registered mobile (MSG91 OTP widget).",
  password: "Email or phone with the account password.",
};

function when(iso: string) {
  return new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Super Admin only: which sign-in methods customers and pujaris get. Every change asks for the Super Admin MPIN
 * and is recorded in the security audit log. Admin sign-in is not affected.
 */
export default function LoginMethodsCard() {
  const [view, setView] = useState<View | null>(null);
  const [pending, setPending] = useState<{ row: MethodRow; enabled: boolean } | null>(null);
  const [mpin, setMpin] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<View>("/admin/security/login-methods")
      .then(setView)
      .catch((e: Error) => toast.error(e.message || "Couldn't load sign-in methods"));
  }, []);

  function ask(row: MethodRow, enabled: boolean) {
    const othersOn = (view?.methods || []).some((m) => m.method !== row.method && m.enabled);
    if (!enabled && !othersOn) {
      toast.error("Keep at least one sign-in method on.");
      return;
    }
    setMpin("");
    setPending({ row, enabled });
  }

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (!pending) return;
    setSaving(true);
    try {
      const next = await api<View>(`/admin/security/login-methods/${pending.row.method}`, {
        method: "PUT",
        body: JSON.stringify({ enabled: pending.enabled, mpin }),
      });
      setView(next);
      toast.success(`${pending.row.label} turned ${pending.enabled ? "on" : "off"}.`);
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
        <CardTitle className="">Sign-in Methods</CardTitle>
        <p className="text-sm text-muted-foreground">
          Choose how customers and pujaris can sign in. Each change needs your MPIN. Admins always sign in with their
          password.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {!view ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {view?.methods.map((row) => (
          <div key={row.method} className="flex items-start justify-between gap-4 rounded-lg border p-3">
            <div className="min-w-0">
              <p className="font-medium">{row.label}</p>
              <p className="text-sm text-muted-foreground">{HINTS[row.method]}</p>
              {row.enabled && !row.configured ? (
                <p className="mt-1 flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300">
                  <TriangleAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  On, but not offered yet: its MSG91 widget isn't configured on the server.
                </p>
              ) : null}
            </div>
            <Switch
              checked={row.enabled}
              onCheckedChange={(on) => ask(row, on)}
              disabled={saving}
              aria-label={`${row.label} sign-in`}
            />
          </div>
        ))}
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
            <DialogTitle className="">
              {pending ? `Turn ${pending.enabled ? "on" : "off"} ${pending.row.label}?` : ""}
            </DialogTitle>
          </DialogHeader>
          <form id="login-method-mpin" className="space-y-2" onSubmit={confirm}>
            <Label htmlFor="login-method-mpin-input">Enter your MPIN to confirm</Label>
            <Input
              id="login-method-mpin-input"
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
            <Button type="submit" form="login-method-mpin" disabled={saving || mpin.length < 4}>
              <KeyRound className="mr-2 h-4 w-4" aria-hidden="true" />
              {saving ? "Saving…" : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
