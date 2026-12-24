import type { Booking } from "@bseva/types";
import { View } from "react-native";
import { AppText } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { useAppTheme } from "@/theme/ThemeContext";

export function BookingMetaBadge({ label, tone = "neutral" }: { label: string; tone?: "neutral" | "accent" | "premium" }) {
  const { colors } = useAppTheme();
  const bg = tone === "accent" ? "#FFF0E0" : tone === "premium" ? "#F0EBF8" : colors.secondary;
  const fg = tone === "accent" ? "#FF7A00" : tone === "premium" ? "#6B4FA0" : colors.mutedForeground;
  return (
    <View style={{ backgroundColor: bg, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
      <AppText variant="small" color={fg} style={{ fontSize: 10, fontWeight: "700" }}>
        {label}
      </AppText>
    </View>
  );
}

/** Samagri, in-person / virtual, package and (when more than one) pujaris of a booking, the same on the pujari's Home cards and booking page. */
export function PujariBookingBadges({ booking, showStandard = false }: { booking: Booking; showStandard?: boolean }) {
  const { t } = useI18n();
  const isVirtual = String(booking.mode || "").toLowerCase() === "virtual";
  const packageType = String(booking.package_type || "").toLowerCase();
  const isPremium = packageType === "premium";
  const extraPujaris = Number(booking.additional_pujaris_required ?? 0);
  return (
    <>
      {booking.samagri_requested ? (
        <BookingMetaBadge label={t(isPremium ? "pujari.booking.samagriIncluded" : "pujari.dashboard.samagriSelected")} tone="accent" />
      ) : null}
      <BookingMetaBadge label={t(isVirtual ? "mobile.virtual" : "mobile.inPerson")} />
      {isPremium ? <BookingMetaBadge label={t("mobile.premium")} tone="premium" /> : null}
      {showStandard && packageType === "standard" ? <BookingMetaBadge label={t("mobile.standard")} /> : null}
      {extraPujaris > 0 ? (
        <BookingMetaBadge label={t("pujari.dashboard.pujarisRequired", { count: String(extraPujaris + 1) })} />
      ) : null}
    </>
  );
}

/** Only for a puja that needs more than one pujari: the pujari who takes it brings the others. */
export function PujariTeamNotice({ booking }: { booking: Booking }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const additional = Number(booking.additional_pujaris_required ?? 0);
  if (additional < 1) return null;
  return (
    <View style={{ borderWidth: 1, borderColor: colors.primary, borderRadius: 12, padding: 12, gap: 4 }}>
      <AppText style={{ fontWeight: "700" }}>
        {t("web.booking.teamAcceptNotice", { total: String(additional + 1), additional: String(additional) })}
      </AppText>
      <AppText variant="small">{t("web.booking.teamPaymentNotice")}</AppText>
    </View>
  );
}
