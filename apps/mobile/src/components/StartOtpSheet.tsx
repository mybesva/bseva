import { Ionicons } from "@expo/vector-icons";
import type { Booking } from "@bseva/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, TextInput, View } from "react-native";
import { AppText, Card, ErrorBanner, PrimaryButton } from "@/components/ui";
import { useStartCodeOpen } from "@/hooks/useStartCodeOpen";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { showSuccessAlert } from "@/utils/actionFeedback";
import { refreshBookingQueries } from "@/utils/bookingQueries";
import { clockLabel, dayLabel, startCodeAt } from "@/utils/otpTiming";

/**
 * Start a puja in one step: the pujari types the customer's start code here, from the booking card or the
 * booking screen, instead of scrolling to the bottom of the booking details.
 */
/** "The customer gets the start code at 2:15 AM, 15 minutes before the puja starts." */
export function StartOtpTimeHint({ booking }: { booking: Pick<Booking, "id" | "booking_date" | "start_time"> }) {
  const { t, lang } = useI18n();
  const { colors } = useAppTheme();
  const q = useQuery({ queryKey: ["start-otp", String(booking.id)], queryFn: () => apiClient.getStartOtp(String(booking.id)) });
  const at = startCodeAt(booking, q.data?.window_minutes);
  if (!at) return null;
  return (
    <AppText variant="small" color={colors.mutedForeground}>
      {t("otp.startAtPujari", { time: clockLabel(at, lang), minutes: q.data?.window_minutes ?? 15 })}
    </AppText>
  );
}

/**
 * Before the customer has the start code: when the pujari can start, in place of a Start button the server would
 * refuse. A card on the booking screen, one line on the booking cards.
 */
export function StartOpensNote({
  opensAt,
  minutes,
  variant = "line",
}: {
  opensAt: Date | null;
  minutes: number;
  variant?: "line" | "card";
}) {
  const { t, lang } = useI18n();
  const { colors } = useAppTheme();
  if (!opensAt) return null;
  const when = t("otp.startOpensAt", { time: clockLabel(opensAt, lang), date: dayLabel(opensAt) });
  if (variant === "line") {
    return (
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
        <Ionicons name="time-outline" size={14} color={colors.mutedForeground} style={{ marginTop: 1 }} />
        <AppText variant="small" color={colors.mutedForeground} style={{ flex: 1 }}>
          {when}
        </AppText>
      </View>
    );
  }
  return (
    <Card style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Ionicons name="key-outline" size={18} color={colors.primary} />
        <AppText variant="h3">{t("otp.startTitle")}</AppText>
      </View>
      <AppText>{when}</AppText>
      <AppText variant="small" color={colors.mutedForeground}>
        {t("otp.startOpensWhy", { minutes })}
      </AppText>
    </Card>
  );
}

/**
 * The booking screen's start: the Start button and its sheet once the customer has the start code; before that,
 * when the pujari can start (the server refuses earlier).
 */
export function PujariStartAction({
  booking,
  onStarted,
}: {
  booking: Pick<Booking, "id" | "booking_date" | "start_time" | "service_name">;
  onStarted?: () => void;
}) {
  const { t } = useI18n();
  const [sheetOpen, setSheetOpen] = useState(false);
  const startCode = useStartCodeOpen(booking);
  if (!startCode.open) {
    return <StartOpensNote opensAt={startCode.opensAt} minutes={startCode.minutes} variant="card" />;
  }
  return (
    <>
      <PrimaryButton icon="key-outline" title={t("mobile.startWithOtp")} onPress={() => setSheetOpen(true)} />
      <StartOtpTimeHint booking={booking} />
      <StartOtpSheet
        booking={booking}
        bookingId={String(booking.id)}
        pujaName={booking.service_name}
        visible={sheetOpen}
        onClose={() => setSheetOpen(false)}
        onStarted={onStarted}
      />
    </>
  );
}

export function StartOtpSheet({
  booking,
  bookingId,
  pujaName,
  visible,
  onClose,
  onStarted,
}: {
  booking?: Pick<Booking, "id" | "booking_date" | "start_time">;
  bookingId: string;
  pujaName?: string | null;
  visible: boolean;
  onClose: () => void;
  onStarted?: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const qc = useQueryClient();
  // What the pujari typed or pasted, as typed. The box is not controlled: re-sending a filtered value on every key
  // made fast typing lose digits on iOS. The code is the digits in it (a pasted "Code: 123456" works too).
  const [code, setCode] = useState("");
  const digits = code.replace(/\D/g, "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"verify" | "resend" | null>(null);
  const [resendWait, setResendWait] = useState(0);

  // Each time the sheet opens: a new, empty box (its key) and no old error.
  const [openCount, setOpenCount] = useState(0);
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setOpenCount((n) => n + 1);
      setCode("");
      setError(null);
    }
  }

  useEffect(() => {
    if (resendWait <= 0) return;
    const id = setTimeout(() => setResendWait((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [resendWait]);

  async function verify() {
    setBusy("verify");
    setError(null);
    try {
      await apiClient.verifyStartOtp(bookingId, digits);
      void refreshBookingQueries(qc, bookingId);
      onClose();
      showSuccessAlert(t("mobile.pujaStartedSuccess"));
      onStarted?.();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : t("mobile.failed"));
    } finally {
      setBusy(null);
    }
  }

  async function resend() {
    setBusy("resend");
    setError(null);
    try {
      await apiClient.requestStartOtp(bookingId);
      setResendWait(60);
      showSuccessAlert(t("mobile.otpSentSuccess"));
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "";
      const m = msg.match(/(\d+)\s*s/);
      if (m) setResendWait(Number(m[1]));
      setError(msg || t("mobile.failed"));
    } finally {
      setBusy(null);
    }
  }

  const ready = digits.length >= 4;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.4)" }} onPress={onClose} accessibilityLabel={t("common.cancel")} />
        <View
          style={{
            backgroundColor: colors.background,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            padding: 20,
            paddingBottom: 34,
            gap: 14,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <View
              style={{
                width: 44,
                height: 44,
                borderRadius: 14,
                backgroundColor: "#FFF1E2",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Ionicons name="key-outline" size={22} color={colors.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <AppText variant="h3">{t("otp.startTitle")}</AppText>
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
          <AppText color={colors.mutedForeground}>{t("mobile.startOtpAskCustomer")}</AppText>
          {booking ? <StartOtpTimeHint booking={booking} /> : null}
          <ErrorBanner message={error} />
          {/* No `value` and no letterSpacing: iOS reuses this native box for other inputs, and its letter spacing
              went with it (the Bookings search placeholder was drawn spaced out). */}
          <TextInput
            key={openCount}
            onChangeText={setCode}
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoFocus
            placeholder="••••••"
            placeholderTextColor={colors.mutedForeground}
            accessibilityLabel={t("mobile.customerOtp")}
            onSubmitEditing={() => ready && !busy && void verify()}
            style={{
              borderWidth: 1.5,
              borderColor: colors.primary,
              borderRadius: 14,
              backgroundColor: colors.card,
              color: colors.foreground,
              fontSize: 30,
              fontWeight: "700",
              textAlign: "center",
              paddingVertical: 14,
            }}
          />
          <PrimaryButton
            icon="play"
            title={busy === "verify" ? t("mobile.verifying") : t("mobile.verifyStart")}
            loading={busy === "verify"}
            disabled={!ready || busy !== null}
            onPress={() => void verify()}
          />
          <PrimaryButton
            title={resendWait > 0 ? t("otp.cooldown", { seconds: resendWait }) : t("otp.resend")}
            variant="ghost"
            loading={busy === "resend"}
            disabled={busy !== null || resendWait > 0}
            onPress={() => void resend()}
          />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
