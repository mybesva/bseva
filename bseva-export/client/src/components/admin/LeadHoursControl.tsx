import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";

/** "48 hours (2 days)", "2 hours", "1 hour". */
export function leadHoursLabel(hours: number): string {
  const h = Math.max(1, Math.round(hours || 48));
  const base = `${h} hour${h === 1 ? "" : "s"}`;
  return h >= 24 && h % 24 === 0 ? `${base} (${h / 24} day${h === 24 ? "" : "s"})` : base;
}

/**
 * Minimum booking notice (Lead Hours) for one puja: how long before the puja starts customers can still book it.
 * Changed on its own, never by the normal puja save: Super Admin only, needs the MPIN, recorded in the security audit.
 */
export function LeadHoursControl({
  serviceId,
  value,
  isSuper,
  onSaved,
}: {
  serviceId: string;
  value: number | null | undefined;
  isSuper: boolean;
  onSaved: (hours: number) => void | Promise<void>;
}) {
  const current = Number(value) > 0 ? Number(value) : 48;
  const [open, setOpen] = useState(false);
  const [hours, setHours] = useState(String(current));
  const [mpin, setMpin] = useState("");
  const [saving, setSaving] = useState(false);
  const next = Number(hours);
  const valid = Number.isInteger(next) && next >= 1 && next <= 720;

  function start() {
    setHours(String(current));
    setMpin("");
    setOpen(true);
  }

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || mpin.length < 4) return;
    setSaving(true);
    try {
      await api(`/admin/services/${serviceId}/lead-hours`, {
        method: "PUT",
        body: JSON.stringify({ lead_hours: next, mpin }),
      });
      toast.success(`Booking notice is now ${leadHoursLabel(next)}.`);
      setOpen(false);
      await onSaved(next);
    } catch (err: any) {
      toast.error(err.message || "Couldn't change the booking notice");
    } finally {
      setSaving(false);
      setMpin("");
    }
  }

  return (
    <div className="space-y-2" data-testid="lead-hours-control">
      <Label>Minimum booking notice (Lead Hours)</Label>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-medium text-foreground">{leadHoursLabel(current)}</span>
        {isSuper ? (
          <Button type="button" variant="outline" size="sm" onClick={start}>
            Change
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        Customers can book this puja only for a time at least this far ahead.
        {isSuper ? " Changing it needs your MPIN and is recorded in the security log." : " Only a Super Admin can change it."}
      </p>

      <Dialog open={open} onOpenChange={(o) => !o && !saving && setOpen(false)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Change booking notice</DialogTitle>
          </DialogHeader>
          <form id="lead-hours-form" className="space-y-3" onSubmit={confirm}>
            <div className="space-y-1">
              <Label htmlFor="lead-hours-input">Lead Hours (1 to 720)</Label>
              <Input
                id="lead-hours-input"
                type="number"
                min={1}
                max={720}
                step={1}
                value={hours}
                onChange={(e) => setHours(e.target.value.replace(/\D/g, ""))}
                required
              />
              <p className="text-xs text-muted-foreground">
                Now {leadHoursLabel(current)}
                {valid && next !== current ? `, will be ${leadHoursLabel(next)}` : ""}. Real customers see the new
                limit straight away.
              </p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="lead-hours-mpin">Enter your MPIN to confirm</Label>
              <Input
                id="lead-hours-mpin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={12}
                value={mpin}
                onChange={(e) => setMpin(e.target.value.replace(/\D/g, ""))}
                required
              />
            </div>
          </form>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" form="lead-hours-form" disabled={saving || !valid || next === current || mpin.length < 4}>
              {saving ? "Saving…" : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
