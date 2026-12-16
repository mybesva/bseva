import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { notifyBadgesChanged } from "@/components/NotificationBell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";

type OverrideBooking = { id: string; booking_number?: string | null; status: string; pujari_id?: string | null };
type OverrideAction = "start" | "complete";

/** Same minimum as the server (AdminOverrideIn.reason). */
const MIN_REASON = 5;

const COPY: Record<OverrideAction, { button: string; confirm: string; done: string; explain: string }> = {
  start: {
    button: "Start Puja (Override)",
    confirm: "Confirm Start",
    done: "Puja started (admin override)",
    explain:
      "moves to In Progress without the customer's start OTP. Use this only when the pujari cannot start the puja in the app.",
  },
  complete: {
    button: "Complete Puja (Override)",
    confirm: "Confirm Completion",
    done: "Puja completed (admin override)",
    explain:
      "is marked Completed without the customer's completion OTP. The pujari's settlement and notifications follow as for a normal completion.",
  },
};

/** Admin override the server allows: start a confirmed booking, complete one in progress (both need a pujari). */
function overrideFor(b: OverrideBooking): OverrideAction | null {
  if (!b.pujari_id) return null;
  if (b.status === "confirmed") return "start";
  if (b.status === "in_progress") return "complete";
  return null;
}

/**
 * "Start Puja (Override)" / "Complete Puja (Override)" for an admin booking row. Asks for a reason (saved in the
 * audit log) and a confirmation, then calls POST /bookings/{id}/admin/start or /admin/complete. Renders nothing
 * when the booking's status allows neither; the caller checks the admin's permission.
 */
export function BookingOverrideAction({ booking, onDone }: { booking: OverrideBooking; onDone: () => unknown }) {
  const action = overrideFor(booking);
  const [open, setOpen] = useState(false);
  // The dialog keeps the action it was opened for, even if the row's status changes behind it.
  const [opened, setOpened] = useState<OverrideAction>("start");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const copy = COPY[opened];
  const formId = `booking-override-${booking.id}`;
  if (!action && !open) return null;

  function close() {
    if (busy) return;
    setOpen(false);
    setReason("");
    setError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const text = reason.trim();
    if (text.length < MIN_REASON) {
      setError(`Enter a reason of at least ${MIN_REASON} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/bookings/${booking.id}/admin/${opened}`, { method: "POST", body: JSON.stringify({ reason: text }) });
    } catch (err: any) {
      setError(err?.message || "Could not update the booking");
      setBusy(false);
      return;
    }
    setBusy(false);
    setOpen(false);
    setReason("");
    toast.success(`${copy.done}: ${booking.booking_number || "booking"}`);
    notifyBadgesChanged();
    try {
      await onDone();
    } catch (err: any) {
      toast.error(err?.message || "Could not refresh the bookings");
    }
  }

  return (
    <>
      {action && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setOpened(action);
            setOpen(true);
          }}
        >
          {COPY[action].button}
        </Button>
      )}
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{copy.button}</DialogTitle>
            <DialogDescription>
              {`${booking.booking_number || "This booking"} ${copy.explain} Your reason is saved in the audit log.`}
            </DialogDescription>
          </DialogHeader>
          <form id={formId} onSubmit={submit} className="space-y-2">
            <Label htmlFor={`${formId}-reason`}>Reason (required)</Label>
            <Textarea
              id={`${formId}-reason`}
              rows={3}
              maxLength={500}
              value={reason}
              placeholder="e.g. Customer could not share the OTP; confirmed by phone"
              onChange={(e) => {
                setReason(e.target.value);
                setError(null);
              }}
              autoFocus
            />
            {error ? (
              <p className="text-sm text-destructive">{error}</p>
            ) : (
              <p className="text-xs text-muted-foreground">At least {MIN_REASON} characters.</p>
            )}
          </form>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" form={formId} disabled={busy}>
              {busy ? "Saving…" : copy.confirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
