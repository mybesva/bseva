import { useState } from "react";
import { View } from "react-native";
import { AdminFormModal } from "@/components/admin/AdminFormModal";
import { apiErr } from "@/components/admin/payments/PayoutModal";
import { AppText, ErrorBanner, Field, PrimaryButton } from "@/components/ui";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

/** "48 hours (2 days)", "2 hours", "1 hour". */
export function leadHoursLabel(hours: number): string {
  const h = Math.max(1, Math.round(hours || 48));
  const base = `${h} hour${h === 1 ? "" : "s"}`;
  return h >= 24 && h % 24 === 0 ? `${base} (${h / 24} day${h === 24 ? "" : "s"})` : base;
}

/**
 * Minimum booking notice (Lead Hours) for one puja. Changed on its own, never by the normal puja save:
 * Super Admin only, needs the MPIN, recorded in the security audit. Mirrors web LeadHoursControl.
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
  const { colors } = useAppTheme();
  const current = Number(value) > 0 ? Number(value) : 48;
  const [open, setOpen] = useState(false);
  const [hours, setHours] = useState(String(current));
  const [mpin, setMpin] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = Number(hours);
  const valid = Number.isInteger(next) && next >= 1 && next <= 720;

  function start() {
    setHours(String(current));
    setMpin("");
    setError(null);
    setOpen(true);
  }

  async function confirm() {
    if (!valid || next === current || mpin.length !== 6) return;
    setSaving(true);
    setError(null);
    try {
      await apiClient.api(`/admin/services/${serviceId}/lead-hours`, {
        method: "PUT",
        body: JSON.stringify({ lead_hours: next, mpin }),
      });
      setOpen(false);
      await onSaved(next);
    } catch (e) {
      setError(apiErr(e).message);
    } finally {
      setSaving(false);
      setMpin("");
    }
  }

  return (
    <View style={{ gap: 6 }}>
      <AppText variant="small" color={colors.mutedForeground}>
        Minimum booking notice (Lead Hours)
      </AppText>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <AppText>{leadHoursLabel(current)}</AppText>
        {isSuper ? <PrimaryButton title="Change" variant="outline" onPress={start} /> : null}
      </View>
      <AppText variant="small" color={colors.mutedForeground}>
        Customers can book this puja only for a time at least this far ahead.
        {isSuper ? " Changing it needs your MPIN." : " Only a Super Admin can change it."}
      </AppText>

      <AdminFormModal
        visible={open}
        title="Change booking notice"
        onClose={() => !saving && setOpen(false)}
        submitLabel={saving ? "Saving…" : "Confirm"}
        onSubmit={() => void confirm()}
        loading={saving}
        disabled={!valid || next === current || mpin.length !== 6}
      >
        <ErrorBanner message={error} />
        <Field
          label="Lead Hours (1 to 720)"
          value={hours}
          onChangeText={(v) => setHours(v.replace(/\D/g, "").slice(0, 3))}
          keyboardType="number-pad"
        />
        <AppText variant="small" color={colors.mutedForeground}>
          {`Now ${leadHoursLabel(current)}${valid && next !== current ? `, will be ${leadHoursLabel(next)}` : ""}. Real customers see the new limit straight away.`}
        </AppText>
        <Field
          label="MPIN"
          value={mpin}
          onChangeText={(v) => setMpin(v.replace(/\D/g, "").slice(0, 6))}
          secureTextEntry
          keyboardType="number-pad"
          maxLength={6}
          autoComplete="off"
        />
        <PrimaryButton title="Cancel" variant="ghost" onPress={() => setOpen(false)} disabled={saving} />
      </AdminFormModal>
    </View>
  );
}
