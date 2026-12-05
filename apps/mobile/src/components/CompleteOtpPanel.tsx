import { Ionicons } from "@expo/vector-icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Modal, Pressable, Text, View } from "react-native";
import { AppText, PrimaryButton } from "@/components/ui";
import { OtpCodeBox } from "@/components/OtpCodeBox";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { showSuccessAlert } from "@/utils/actionFeedback";
import { clockLabel, completeCodeAt } from "@/utils/otpTiming";

/**
 * The pujari's Completion OTP once the puja has started: when it arrives (minutes before the expected end), the
 * code when it is there (to share with the customer at the end), and Send / Resend.
 */
function CompleteOtpBody({ bookingId }: { bookingId: string }) {
  const { t, lang } = useI18n();
  const { colors } = useAppTheme();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["complete-otp", bookingId],
    queryFn: () => apiClient.getCompleteOtp(bookingId),
    refetchInterval: 30_000,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (wait <= 0) return;
    const id = setTimeout(() => setWait((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);

  const data = q.data;
  const code = data?.code ? String(data.code) : null;
  const timing = completeCodeAt(data?.expected_end_at, data?.window_minutes);
  const inWindow = timing ? Date.now() >= timing.at.getTime() : false;

  async function send() {
    setBusy(true);
    setError(null);
    try {
      await apiClient.requestCompleteOtp(bookingId);
      setWait(60);
      await qc.invalidateQueries({ queryKey: ["complete-otp", bookingId] });
      showSuccessAlert(t("mobile.otpSentSuccess"));
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "";
      const m = msg.match(/(\d+)\s*s/);
      if (m) setWait(Number(m[1]));
      setError(msg || t("mobile.failed"));
    } finally {
      setBusy(false);
    }
  }

  if (!data) return null;
  const hint = code
    ? t("otp.completeShare")
    : timing
      ? t("otp.completeAtPujari", {
            time: clockLabel(timing.at, lang),
            minutes: data.window_minutes ?? 15,
            end: clockLabel(timing.end, lang),
          })
      : data.message || t("mobile.waitingCompletion");
  return (
    <OtpCodeBox title={t("otp.completeTitle")} icon="checkmark-done-outline" code={code} hint={inWindow && !code ? null : hint}>
      {error ? <Text style={{ color: "#FCA5A5", fontSize: 13 }}>{error}</Text> : null}
      {inWindow && !code ? (
        <PrimaryButton
          title={wait > 0 ? t("otp.cooldown", { seconds: wait }) : t("otp.sendNow")}
          loading={busy}
          disabled={busy || wait > 0}
          onPress={() => void send()}
        />
      ) : null}
      {code ? (
        // Small text link, so the code stays the focus of the box.
        <Pressable
          onPress={() => void send()}
          disabled={busy || wait > 0}
          hitSlop={8}
          accessibilityRole="button"
          style={{ alignSelf: "flex-end", opacity: busy || wait > 0 ? 0.5 : 1 }}
        >
          <Text style={{ color: "#FF7A00", fontSize: 13, fontWeight: "700" }}>
            {wait > 0 ? t("otp.cooldown", { seconds: wait }) : t("otp.resend")}
          </Text>
        </Pressable>
      ) : null}
    </OtpCodeBox>
  );
}

/** Inline form, for the pujari's booking cards (Home and Bookings). */
export const CompleteOtpInline = CompleteOtpBody;

/** For the booking screen. */
export function CompleteOtpCard({ bookingId }: { bookingId: string }) {
  return <CompleteOtpBody bookingId={bookingId} />;
}

/** Bottom-sheet form, opened from the Completion OTP button on a booking card. */
export function CompleteOtpSheet({
  bookingId,
  pujaName,
  visible,
  onClose,
}: {
  bookingId: string;
  pujaName?: string | null;
  visible: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.4)" }} onPress={onClose} accessibilityLabel={t("common.cancel")} />
      <View style={{ backgroundColor: colors.background, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: 34, gap: 14 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: "#FFF1E2", alignItems: "center", justifyContent: "center" }}>
            <Ionicons name="checkmark-done-outline" size={22} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <AppText variant="h3">{t("otp.completeTitle")}</AppText>
            {pujaName ? (
              <AppText variant="small" color={colors.mutedForeground} numberOfLines={1}>
                {pujaName}
              </AppText>
            ) : null}
          </View>
          <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel={t("common.cancel")}>
            <Ionicons name="close" size={24} color={colors.mutedForeground} />
          </Pressable>
        </View>
        {visible ? <CompleteOtpBody bookingId={bookingId} /> : null}
      </View>
    </Modal>
  );
}

/** One line under the card's Completion OTP button: when the code arrives, or that it is ready. */
export function CompleteOtpTimeHint({ bookingId }: { bookingId: string }) {
  const { t, lang } = useI18n();
  const { colors } = useAppTheme();
  const q = useQuery({
    queryKey: ["complete-otp", bookingId],
    queryFn: () => apiClient.getCompleteOtp(bookingId),
    refetchInterval: 60_000,
  });
  if (!q.data) return null;
  const timing = completeCodeAt(q.data.expected_end_at, q.data.window_minutes);
  const text = q.data.code
    ? t("otp.completeReadyShort")
    : timing
      ? Date.now() >= timing.at.getTime()
        ? t("otp.completeTapToSend")
        : t("otp.completeAtShort", { time: clockLabel(timing.at, lang) })
      : null;
  if (!text) return null;
  return (
    <AppText variant="small" color={q.data.code ? colors.primary : colors.mutedForeground} style={{ textAlign: "center" }}>
      {text}
    </AppText>
  );
}
