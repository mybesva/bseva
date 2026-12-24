import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { rupees } from "@/lib/api";

/**
 * Per puja: can customers buy the samagri kit on Standard and virtual bookings? Off by default. Turning it on
 * asks for confirmation first because customers can then be charged for the kit; turning it off does not.
 */
export function SamagriKitAddonSwitch({
  id,
  pujaName,
  checked,
  samagriOffered,
  pricePaise,
  onChange,
}: {
  id: string;
  pujaName: string;
  checked: boolean;
  /** "Samagri on Booking" for this puja; when it is off there is no kit to sell. */
  samagriOffered: boolean;
  pricePaise: number;
  onChange: (on: boolean) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="flex items-start justify-between gap-4 rounded-md border bg-card p-3">
      <div className="min-w-0">
        <Label htmlFor={id}>Sell Samagri Kit on Standard and Virtual Bookings</Label>
        <p className="text-xs text-muted-foreground mt-1">
          {!samagriOffered
            ? "Samagri is off for this puja, so there is no kit to sell."
            : checked
              ? "On: customers can add the kit and pay for it, or download the samagri list."
              : "Off: customers can only download the samagri list. Premium at home still includes the kit."}
        </p>
      </div>
      <Switch
        id={id}
        className="mt-0.5"
        checked={checked && samagriOffered}
        disabled={!samagriOffered}
        onCheckedChange={(on) => (on ? setConfirming(true) : onChange(false))}
      />
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sell the samagri kit for {pujaName || "this puja"}?</AlertDialogTitle>
            <AlertDialogDescription>
              Customers booking Standard or virtual will be able to add the kit for{" "}
              {pricePaise > 0 ? rupees(pricePaise) : "the platform default price"}, added to their total. Premium at
              home doesn’t change. This takes effect when you save the puja.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => onChange(true)}>Turn On</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
