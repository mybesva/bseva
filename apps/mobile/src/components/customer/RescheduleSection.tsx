import { bookingLeadNotice, formatSlotTime, isSlotTooSoon, rupees } from "@bseva/config";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { DateTimeSlots } from "@/components/DateTimeSlots";
import { AppText, Card, ErrorBanner, PrimaryButton } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { openChargeCheckout } from "@/services/onlinePayment";
import { useAppTheme } from "@/theme/ThemeContext";
import { showSuccessAlert } from "@/utils/actionFeedback";
import { formatDisplayDate } from "@/utils/formatDate";

type Summary = {
  eligible: boolean;
  blocked_code?: string | null;
  blocked_message?: string | null;
  deadline: string;
  next_fee_paise: number;
  wallet_balance_paise: number;
  lead_hours: number;
  reschedule_count: number;
  pujari_performance?: {
    name: string;
    completed_pujas: number;
    rating: { average: number | null; count: number };
  } | null;
  history: {
    sequence: number;
    old_date: string;
    old_start_time: string;
    new_date: string;
    new_start_time: string;
    fee_paise: number;
    initiated_by_name: string;
    previous_pujari_name?: string | null;
    previous_pujari_rating?: number | null;
    created_at: string;
  }[];
};

const slot = (date: string, time: string) => `${formatDisplayDate(date)} ${formatSlotTime(time)}`;
const stamp = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
const feeText = (paise: number) => (paise ? `Fee ${rupees(paise)}` : "Free");

export function RescheduleSection({
  bookingId,
  timeZone = "Asia/Kolkata",
  durationMinutes,
  onChanged,
}: {
  bookingId: string;
  /** The puja's clock: the customer's own zone for a virtual puja. */
  timeZone?: string;
  durationMinutes?: number | null;
  onChanged: () => void;
}) {
  const { colors } = useAppTheme();
  const { t } = useI18n();
  const q = useQuery({
    queryKey: ["reschedule", bookingId],
    queryFn: () => apiClient.rescheduleSummary(bookingId) as Promise<Summary>,
  });
  // Customer wallet switched off by Super Admin: a reschedule fee is paid online (Cashfree) instead.
  const paymentConfigQ = useQuery({ queryKey: ["payment-config"], queryFn: () => apiClient.paymentConfig() });
  const walletEnabled = paymentConfigQ.data?.wallet_enabled !== false;
  const [step, setStep] = useState<"closed" | "slot" | "pay">("closed");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const info = q.data;
  if (!info || (info.blocked_code === "RESCHEDULE_NOT_ALLOWED" && !info.reschedule_count)) return null;
  const performance = info.pujari_performance;
  const fee = info.next_fee_paise;
  const shortfall = walletEnabled ? Math.max(0, fee - info.wallet_balance_paise) : 0;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const out = await apiClient.rescheduleBooking(bookingId, date, time, fee);
      if (out?.payment_required && out.checkout) {
        // The booking moves only once the payment is verified; the charge screen shows the result.
        const checkout = out.checkout;
        setStep("closed");
        setDate("");
        setTime("");
        router.push(`/customer/payment/charge/${checkout.payment_id}`);
        await openChargeCheckout(checkout);
        return;
      }
      setStep("closed");
      setDate("");
      setTime("");
      await q.refetch();
      onChanged();
      showSuccessAlert(
        fee
          ? `${rupees(fee)} was paid from your wallet. We are finding a pujari for the new time.`
          : "Your puja was rescheduled free of cost. We are finding a pujari for the new time.",
      );
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not reschedule");
      await q.refetch();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <View style={{ gap: 10 }}>
        <AppText variant="h3">Reschedule</AppText>
        <AppText>
          Rescheduled {info.reschedule_count} time{info.reschedule_count === 1 ? "" : "s"}
        </AppText>
        <AppText color={colors.mutedForeground}>
          {info.eligible ? `Available until ${stamp(info.deadline)}.` : info.blocked_message}
        </AppText>
        {info.eligible ? (
          <AppText>
            Rescheduling Charge: {rupees(fee)}
            {fee ? "" : " (Free)"}
          </AppText>
        ) : null}
        <ErrorBanner message={step === "slot" ? null : error} />
        {performance ? (
          <AppText color={colors.mutedForeground}>
            {performance.name}: {(performance.rating.average ?? 0).toFixed(1)}/5 ({performance.rating.count}) ·{" "}
            {performance.completed_pujas} pujas completed
          </AppText>
        ) : null}
        {info.eligible && step === "closed" ? (
          <PrimaryButton title="Reschedule Puja" variant="outline" onPress={() => setStep("slot")} />
        ) : null}
        {step === "slot" ? (
          <>
            <AppText color={colors.mutedForeground}>
              Your booking and payment stay the same. The current pujari is released and the puja goes out to available
              pujaris for the new time.
            </AppText>
            <DateTimeSlots
              date={date}
              time={time}
              onDateChange={(iso) => {
                setDate(iso);
                setError(null);
              }}
              onTimeChange={(hm) => {
                setTime(hm);
                setError(null);
              }}
              leadHours={info.lead_hours}
              timeZone={timeZone}
              durationMinutes={durationMinutes}
              dateLabel="New Date"
            />
            {/* Repeated here: the banner at the top of the card is off screen from this button. */}
            {error ? (
              <AppText variant="small" color={colors.destructive}>
                {error}
              </AppText>
            ) : null}
            <PrimaryButton
              title="Continue"
              faded={!date || !time}
              onPress={() => {
                const notice = bookingLeadNotice(info.lead_hours);
                const problem = !date
                  ? "Choose a new date"
                  : !time
                    ? t("web.muhurta.needTime")
                    : isSlotTooSoon(date, time, info.lead_hours, timeZone)
                      ? t(notice.key, notice.key === "booking.leadDays" ? { days: notice.days } : { count: notice.count })
                      : null;
                setError(problem);
                if (!problem) setStep("pay");
              }}
            />
            <PrimaryButton title="Cancel" variant="outline" onPress={() => setStep("closed")} />
          </>
        ) : null}
        {step === "pay" ? (
          <>
            <AppText variant="h3">{fee ? "Pay Rescheduling Charge" : "Free Rescheduling"}</AppText>
            <AppText>New Time: {slot(date, time)}</AppText>
            <AppText>Rescheduling Charge: {rupees(fee)}</AppText>
            {fee && walletEnabled ? (
              <AppText>Wallet Balance: {rupees(info.wallet_balance_paise)}</AppText>
            ) : fee ? (
              <AppText color={colors.mutedForeground}>{t("pay.onlineHint")}</AppText>
            ) : (
              <AppText color={colors.mutedForeground}>This reschedule is free of cost. Nothing will be charged.</AppText>
            )}
            {shortfall ? (
              <>
                <AppText color={colors.mutedForeground}>
                  Your wallet is {rupees(shortfall)} short. Add money to your wallet, then reschedule again.
                </AppText>
                <PrimaryButton title="Add Money to Wallet" onPress={() => router.push("/customer/wallet")} />
              </>
            ) : (
              <PrimaryButton
                title={
                  !fee
                    ? "Confirm Free Reschedule"
                    : walletEnabled
                      ? `Pay ${rupees(fee)} from Wallet`
                      : t("pay.charge.payAndReschedule", { amount: rupees(fee) })
                }
                loading={saving}
                onPress={() => void save()}
              />
            )}
            <PrimaryButton title="Back" variant="outline" disabled={saving} onPress={() => setStep("slot")} />
          </>
        ) : null}
        {info.history.map((row) => (
          <View key={row.sequence} style={{ gap: 2 }}>
            <AppText>
              #{row.sequence}: {slot(row.old_date, row.old_start_time)} → {slot(row.new_date, row.new_start_time)}
            </AppText>
            <AppText variant="small" color={colors.mutedForeground}>
              {stamp(row.created_at)} · by {row.initiated_by_name} · {feeText(row.fee_paise)}
            </AppText>
            {row.previous_pujari_name ? (
              <AppText variant="small" color={colors.mutedForeground}>
                Pujari at that time: {row.previous_pujari_name}
                {row.previous_pujari_rating != null ? ` (${row.previous_pujari_rating.toFixed(1)}/5)` : ""}
              </AppText>
            ) : null}
          </View>
        ))}
      </View>
    </Card>
  );
}
