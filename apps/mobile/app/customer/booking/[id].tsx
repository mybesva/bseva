import { Ionicons } from "@expo/vector-icons";
import { formatDisplayAddress, hasBookingStarted, isExpiredBooking, isPujariRole, pujariBookingDisplayStatus, rupees } from "@bseva/config";
import { formatPujaTitleText } from "@bseva/locales";
import type { ChargeCheckout } from "@bseva/api-client";
import type { Booking, BookingPreparation, PreparationItem } from "@bseva/types";
import { normalizePreparationSections, PREPARATION_SECTION_KEYS } from "@bseva/types";
import { formatPujaDuration } from "@bseva/locales";
import * as Location from "expo-location";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Alert, Linking, Pressable, ScrollView, Share, StyleSheet, View } from "react-native";
import { SamagriPdfButtons } from "@/components/SamagriPdfButtons";
import { bookingSamagriPdf } from "@/utils/samagriListPdf";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LegalAcceptRow } from "@/components/LegalAcceptRow";
import { ScreenHeader } from "@/components/ScreenHeader";
import { PujaTitle } from "@/components/PujaTitle";
import { PujariBookingBadges, PujariTeamNotice } from "@/components/PujariBookingBadges";
import { BookingContactSupport } from "@/components/customer/BookingContactSupport";
import { RescheduleSection } from "@/components/customer/RescheduleSection";
import { LiveTrackCard } from "@/components/LiveTrackCard";
import { TrackingMap } from "@/components/TrackingMap";
import { PujariStartAction } from "@/components/StartOtpSheet";
import { CompleteOtpCard } from "@/components/CompleteOtpPanel";
import { StarRatingInput } from "@/components/StarRatingInput";
import { clockLabel, completeCodeAt, customerStartCodeHint, startCodeAt } from "@/utils/otpTiming";
import { AppText, Card, ErrorBanner, Field, LoadingBlock, PrimaryButton, Screen, StatusBadge } from "@/components/ui";
import { useAuth } from "@/providers/AuthProvider";
import { apiClient } from "@/services/api";
import { openChargeCheckout } from "@/services/onlinePayment";
import { isPujariTrackingStarted } from "@/services/pujariTracking";
import { useAppTheme } from "@/theme/ThemeContext";
import { confirmDestructiveAction, showSuccessAlert } from "@/utils/actionFeedback";
import { formatDisplaySlot } from "@/utils/formatDate";
import { openMapsDirections } from "@/utils/maps";
import { useI18n } from "@/providers/I18nProvider";
import { navigateBackToBookingList } from "@/utils/bookingNavigation";
import { liveBookingPollInterval, refreshBookingQueries } from "@/utils/bookingQueries";
import { text as ctext } from "@/content/compliance";

type BusyAction =
  | "accept"
  | "reject"
  | "pay"
  | "cancel"
  | "cancel-series"
  | "verify-start"
  | "verify-complete"
  | "resend-start"
  | "resend-complete"
  | "rate"
  | "general"
  | null;

function CustomerStartOtp({ booking }: { booking: Booking }) {
  const bookingId = String(booking.id);
  const { t, lang } = useI18n();
  const { colors } = useAppTheme();
  const otpQ = useQuery({
    queryKey: ["start-otp", bookingId],
    queryFn: () => apiClient.getStartOtp(bookingId),
    refetchInterval: 30_000,
  });
  if (!otpQ.data) return null;
  return (
    <Card>
      <AppText variant="h3">{t("otp.startTitle")}</AppText>
      {otpQ.data.code ? (
        <>
          <AppText variant="h1" color={colors.primary} style={{ letterSpacing: 4 }}>
            {otpQ.data.code}
          </AppText>
          <AppText variant="small" color={colors.mutedForeground}>
            {t("otp.startShare")}
          </AppText>
        </>
      ) : (
        <AppText variant="small" color={colors.mutedForeground}>
          {(() => {
            const at = startCodeAt(booking, otpQ.data.window_minutes);
            return at
              ? customerStartCodeHint(t, at, otpQ.data.window_minutes ?? 15, lang)
              : otpQ.data.message || t("track.notAvailable");
          })()}
        </AppText>
      )}
    </Card>
  );
}

/** Customer, once the puja has started: when the pujari gets the completion code. */
function CustomerCompleteTiming({ bookingId }: { bookingId: string }) {
  const { t, lang } = useI18n();
  const { colors } = useAppTheme();
  const q = useQuery({ queryKey: ["complete-otp", bookingId], queryFn: () => apiClient.getCompleteOtp(bookingId), refetchInterval: 30_000 });
  const timing = completeCodeAt(q.data?.expected_end_at, q.data?.window_minutes);
  return (
    <AppText variant="small" color={colors.mutedForeground}>
      {timing ? t("otp.completeAtCustomer", { time: clockLabel(timing.at, lang) }) : t("otp.completeEnter")}
    </AppText>
  );
}

/** "Checklist will be confirmed shortly" only makes sense while the puja is still ahead. */
function prepPendingOver(status?: string | null) {
  return ["completed", "cancelled", "rejected"].includes(String(status));
}

/** Item name and quantity, without repeating the quantity that is already part of `label`. */
function prepItemParts(item: PreparationItem): { name: string; qty: string } {
  const label = String(item.label || "");
  const name = String(item.name || label.split(" — ")[0] || "");
  const fromLabel = label.includes(" — ") ? label.split(" — ").slice(1).join(" — ") : "";
  const fallback = item.quantity != null ? `${item.quantity}${item.unit ? ` ${item.unit}` : ""}` : "";
  return { name, qty: String(item.quantity_text || fromLabel || fallback) };
}

export default function BookingDetail() {
  const { id, returnTo } = useLocalSearchParams<{ id: string; returnTo?: string }>();
  const { user } = useAuth();
  const { colors } = useAppTheme();
  const { t, lang } = useI18n();
  const qc = useQueryClient();
  const router = useRouter();
  const pujariRole = isPujariRole(user?.role);
  function goBackToList() {
    navigateBackToBookingList(
      router,
      returnTo ?? (pujariRole ? "/pujari/(tabs)/jobs" : undefined),
    );
  }
  const q = useQuery({
    queryKey: ["booking", id],
    queryFn: () => apiClient.getBooking(id),
    enabled: !!id,
    // Live puja (about to start or in progress): re-check so the other side's start/completion shows up here.
    refetchInterval: (query) => liveBookingPollInterval(query.state.data),
  });
  // Each time this screen is shown (opened, or back from payment, a notification, another screen): this booking's
  // status, codes and reschedule count as they are now, not as cached.
  useFocusEffect(
    useCallback(() => {
      if (id) void refreshBookingQueries(qc, id, { lists: false });
    }, [id, qc]),
  );
  const config = useQuery({
    queryKey: ["public-config"],
    queryFn: () => apiClient.publicConfig(),
    enabled: pujariRole,
  });
  const prep = useQuery({ queryKey: ["prep", id], queryFn: () => apiClient.bookingPreparation(id), enabled: !!id });
  const paymentConfigQ = useQuery({ queryKey: ["payment-config"], queryFn: () => apiClient.paymentConfig() });
  const walletEnabled = paymentConfigQ.data?.wallet_enabled !== false;
  const [completeCode, setCompleteCode] = useState("");
  const [stars, setStars] = useState("5");
  const [comment, setComment] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelReasonError, setCancelReasonError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [resendWait, setResendWait] = useState(0);
  const [pujariOrigin, setPujariOrigin] = useState<{ lat: number; lng: number } | null>(null);
  const b = q.data as Booking | undefined;
  const pujari = isPujariRole(user?.role);

  useEffect(() => {
    if (resendWait <= 0) return;
    const tmr = setTimeout(() => setResendWait((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(tmr);
  }, [resendWait]);

  useEffect(() => {
    if (!pujari) return;
    void Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced })
      .then((pos) => setPujariOrigin({ lat: pos.coords.latitude, lng: pos.coords.longitude }))
      .catch(() => undefined);
  }, [pujari]);

  const busy = busyAction != null;

  async function refreshBookingData() {
    await q.refetch();
    void qc.invalidateQueries({ queryKey: ["bookings"] });
    void qc.invalidateQueries({ queryKey: ["start-otp"] });
    void qc.invalidateQueries({ queryKey: ["complete-otp"] });
    void qc.invalidateQueries({ queryKey: ["booking-loc"] });
  }

  async function run(action: BusyAction, fn: () => Promise<unknown>, onSuccess?: () => void) {
    setBusyAction(action);
    setError(null);
    try {
      await fn();
      await refreshBookingData();
      onSuccess?.();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : t("web.booking.actionFailed"));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAcceptBooking() {
    if (!b || busy) return;
    setBusyAction("accept");
    setError(null);
    try {
      await apiClient.acceptBooking(b.id);
      await refreshBookingData();
      showSuccessAlert(t("mobile.bookingAcceptedTitle"), t("mobile.bookingAcceptedMessage"), [
        { text: t("mobile.viewBooking") },
        {
          text: t("mobile.backToList"),
          onPress: goBackToList,
        },
      ]);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : t("mobile.acceptBookingFailed"));
    } finally {
      setBusyAction(null);
    }
  }

  function handleRejectPress() {
    if (!b || busy) return;
    confirmDestructiveAction(
      t("mobile.rejectBookingQuestion"),
      t("mobile.rejectBookingMessage"),
      t("mobile.rejectBookingConfirm"),
      () => void performRejectBooking(),
      t("common.cancel"),
    );
  }

  async function performPujariCancel() {
    if (!b) return;
    setBusyAction("cancel");
    setError(null);
    try {
      await apiClient.cancelBooking(b.id, cancelReason.trim());
      // The pujari may lose access to this booking, so don't wait on a re-fetch (same as reject).
      void qc.invalidateQueries({ queryKey: ["bookings"] });
      showSuccessAlert(t("mobile.bookingCancelledSuccess"), undefined, [
        {
          text: t("mobile.backToList"),
          onPress: goBackToList,
        },
      ]);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : t("web.booking.actionFailed"));
    } finally {
      setBusyAction(null);
    }
  }

  async function performRejectBooking() {
    if (!b) return;
    setBusyAction("reject");
    setError(null);
    try {
      await apiClient.rejectBooking(b.id, rejectReason);
      // The pujari may lose access to this booking after rejecting, so don't wait on a re-fetch
      // (a 403 would be retried with back-off and leave the screen spinning).
      void qc.invalidateQueries({ queryKey: ["bookings"] });
      showSuccessAlert(t("mobile.bookingRejectedSuccess"), undefined, [
        {
          text: t("mobile.backToList"),
          onPress: goBackToList,
        },
      ]);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : t("mobile.rejectBookingFailed"));
    } finally {
      setBusyAction(null);
    }
  }

  async function resendOtp(kind: "start" | "complete") {
    await run(kind === "start" ? "resend-start" : "resend-complete", async () => {
      try {
        if (kind === "start") await apiClient.requestStartOtp(b!.id);
        else await apiClient.requestCompleteOtp(b!.id);
        setResendWait(60);
        showSuccessAlert(t("mobile.otpSentSuccess"));
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : "";
        const m = msg.match(/(\d+)\s*s/);
        if (m) setResendWait(Number(m[1]));
        throw e;
      }
    });
  }

  function navigateToPuja() {
    if (destLat == null || destLng == null) return;
    void openMapsDirections({ destLat, destLng, originLat: pujariOrigin?.lat, originLng: pujariOrigin?.lng });
  }

  async function shareBooking() {
    try {
      await Share.share({
        title: b!.booking_number || t("mobile.bookingTitle"),
        message: `${t("web.booking.confirmed")}\n${formatPujaTitleText(b!.service_name) || ""}\n${formatDisplaySlot(b!.booking_date, b!.start_time)}\n#${b!.booking_number || b!.id}`,
      });
    } catch {
      Alert.alert(t("mobile.bookingTitle"), t("web.booking.shareFailed"));
    }
  }

  if (q.isLoading) {
    return (
      <Screen>
        <ScreenHeader title={t("mobile.bookingTitle")} back />
        <LoadingBlock />
      </Screen>
    );
  }
  if (!b) {
    return (
      <Screen>
        <ScreenHeader title={t("mobile.bookingTitle")} back />
        <View style={{ padding: 16 }}>
          <ErrorBanner message={q.error instanceof Error ? q.error.message : t("mobile.bookingNotFound")} />
        </View>
      </Screen>
    );
  }

  const destLat = b.latitude != null ? Number(b.latitude) : null;
  const destLng = b.longitude != null ? Number(b.longitude) : null;
  const destReady = destLat != null && destLng != null && Number.isFinite(destLat) && Number.isFinite(destLng);
  // Past bookings take no live actions (the server refuses them too). Pujari: a request expires at its start time,
  // an accepted booking once its day is over ("Expired", as on the pujari website). Customer: the server marks an
  // open booking whose day is over "date_passed"; cancel and reschedule close at the start time.
  const expired = pujari && isExpiredBooking(b.status, b.booking_date, b.start_time);
  const datePassed = !pujari && b.customer_display_status === "date_passed";
  const customerStarted = !pujari && hasBookingStarted(b.booking_date, b.start_time);
  const displayStatus = !pujari
    ? String(b.customer_display_status || b.status)
    : pujariBookingDisplayStatus(b.status, b.booking_date, b.start_time);
  const preparation = prep.data as BookingPreparation | undefined;
  const prepSections = normalizePreparationSections(preparation);
  const selections = preparation?.selections || preparation?.selected_addons || [];
  // Nothing for the pujari to bring: only say so, as on the pujari website, instead of the customer's own list.
  const customerArranges =
    pujari && !prepSections.included_bseva.length && !selections.some((item) => item.selected);

  // For the pujari, in plain words: they bring the samagri, plus any other extra the customer took.
  const pujariBrings = selections.some((item) => item.selected && item.key === "samagri") && prepSections.included_bseva.length > 0;
  const otherExtras = selections.filter((item) => item.selected && item.key !== "samagri");

  return (
    <Screen>
      <ScreenHeader title={b.booking_number || t("mobile.bookingTitle")} back onBack={goBackToList} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 48 }}>
        <ErrorBanner message={error} />
        <Card style={{ gap: 8 }}>
          {/* Full width for the puja name so long names wrap between words; status goes underneath. */}
          <PujaTitle name={b.service_name} variant="h2" />
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <StatusBadge status={displayStatus} />
            {pujari ? <PujariBookingBadges booking={b} showStandard /> : null}
          </View>
          {pujari ? <PujariTeamNotice booking={b} /> : null}
          <AppText>{formatDisplaySlot(b.booking_date, b.start_time)}</AppText>
          {b.duration_minutes ? <AppText>{t("web.booking.pujaDuration")}: {formatPujaDuration(lang, b.duration_minutes)}</AppText> : null}
          <AppText color={colors.mutedForeground}>{formatDisplayAddress(b.location_label || b.address)}</AppText>
          {pujari && b.customer_name ? <AppText>{t("mobile.customer", { name: b.customer_name })}</AppText> : null}
          {!pujari && b.pujari_details_visible && b.pujari_name ? (
            <AppText>{t("mobile.pujari", { name: b.pujari_name })}</AppText>
          ) : null}
          {!pujari && !b.pujari_details_visible && (b.pujari_reveal_note || b.awaiting_pujari_assignment) ? (
            <AppText variant="small" color={colors.mutedForeground}>
              {String(b.pujari_reveal_note || (b.awaiting_pujari_assignment ? t("booking.confirmedAssign") : t("booking.pujariSharedLater")))}
            </AppText>
          ) : null}
          {/* The customer's total and payment status; the server hides both from the pujari, so they are not shown there. */}
          {!pujari ? (
            <>
              <AppText variant="price" color={colors.primary} style={{ marginTop: 4 }}>
                {rupees(b.total_paise)}
              </AppText>
              <AppText variant="small">{t("mobile.paymentStatus", {
                  status: b.payment_status
                    ? t(`status.${b.payment_status}`) === `status.${b.payment_status}`
                      ? String(b.payment_status)
                      : t(`status.${b.payment_status}`)
                    : "—",
                })}</AppText>
            </>
          ) : null}
          {pujari && !expired && destReady && (b.status === "confirmed" || b.status === "in_progress") ? (
            <View style={{ gap: 8, marginTop: 4 }}>
              {/* Where the puja happens, with a map pin; Directions to Puja opens the route in Maps. */}
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <View
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: 12,
                    backgroundColor: "#FFF1E2",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Ionicons name="map" size={22} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <AppText variant="h3">{t("detail.pujaLocation")}</AppText>
                  {b.location_label || b.address ? (
                    <AppText variant="small" color={colors.mutedForeground} numberOfLines={2}>
                      {formatDisplayAddress(b.location_label || b.address)}
                    </AppText>
                  ) : null}
                </View>
              </View>
              {/* Map preview of the puja location; tapping it or the button opens turn-by-turn directions in Maps. */}
              <Pressable
                onPress={navigateToPuja}
                accessibilityRole="button"
                accessibilityLabel={t("mobile.navigateToPuja")}
              >
                <View pointerEvents="none">
                  <TrackingMap latitude={destLat!} longitude={destLng!} height={150} pin />
                </View>
              </Pressable>
              <PrimaryButton icon="navigate" title={t("mobile.navigateToPuja")} onPress={navigateToPuja} />
              <AppText variant="small" color={colors.mutedForeground}>
                {t("mobile.mapsRouteHint")}
              </AppText>
            </View>
          ) : null}
          {pujari && b.status === "confirmed" && isPujariTrackingStarted() ? (
            <AppText variant="small" color={colors.mutedForeground}>
              {t("mobile.trackingPermission")}
            </AppText>
          ) : null}
          {b.meeting_url && b.meeting_link_visible !== false ? (
            <PrimaryButton title={t("mobile.joinMeet")} variant="outline" onPress={() => void Linking.openURL(String(b.meeting_url))} />
          ) : null}
          {!pujari && b.mode === "virtual" && !b.meeting_url && b.meeting_reveal_note ? (
            <AppText variant="small" color={colors.mutedForeground}>{String(b.meeting_reveal_note)}</AppText>
          ) : null}
          {b.public_invite_url ? (
            <PrimaryButton title={t("mobile.inviteLink")} variant="ghost" onPress={() => void Linking.openURL(String(b.public_invite_url))} />
          ) : null}
          {!pujari ? <PrimaryButton title={t("mobile.share")} variant="ghost" onPress={() => void shareBooking()} /> : null}
        </Card>

        {/* The puja's day is over without it being started: the team follows it up (customer and pujari). */}
        {datePassed || (expired && b.status === "confirmed") ? (
          <Card style={{ gap: 8 }}>
            <AppText variant="h3">{t(datePassed ? "status.date_passed" : "status.expired")}</AppText>
            <AppText variant="small" color={colors.mutedForeground}>
              {t("booking.datePassedNote")}
            </AppText>
            {datePassed ? (
              <PrimaryButton
                icon="chatbubbles-outline"
                title={t("chat.newChat")}
                variant="outline"
                onPress={() => router.push(`/customer/support/new?booking=${encodeURIComponent(String(b.id))}` as never)}
              />
            ) : null}
          </Card>
        ) : null}

        {!pujari && !datePassed && b.awaiting_pujari_assignment && !b.pujari_details_visible ? (
          <Card style={{ gap: 8 }}>
            <AppText variant="h3">{t("web.booking.confirmedAssignmentPending")}</AppText>
            <AppText variant="small" color={colors.mutedForeground}>
              {t("web.booking.assignmentPendingBody")}
            </AppText>
            {b.assignment_status === "offers_sent" || Number(b.offers_sent || 0) > 0 ? (
              <AppText variant="small" color={colors.mutedForeground}>{t("booking.confirmedNearby")}</AppText>
            ) : b.admin_assignment_required ? (
              <AppText variant="small" color={colors.mutedForeground}>{t("booking.confirmedAssign")}</AppText>
            ) : null}
            <PrimaryButton
              title={t("web.booking.connectAdmin")}
              variant="outline"
              onPress={() => router.push(`/customer/support/new?booking=${encodeURIComponent(String(b.id))}` as never)}
            />
          </Card>
        ) : null}

        {!pujari && !datePassed && b.pujari_details_visible && b.status === "confirmed" ? <CustomerStartOtp booking={b} /> : null}
        {pujari && b.status === "in_progress" ? <CompleteOtpCard bookingId={String(b.id)} /> : null}

        {/* Start the puja from the top of the screen (the start-code sheet is also on the booking cards), once the
            customer has the start code; until then, when that is. */}
        {pujari && !expired && b.status === "confirmed" ? (
          <PujariStartAction booking={b} onStarted={() => void q.refetch()} />
        ) : null}

        {/* Track Pujari Live is for the customer; the pujari has Navigate to Puja above. */}
        {!pujari && !datePassed && b.mode !== "virtual" && b.pujari_details_visible === true && (b.status === "confirmed" || b.status === "in_progress") ? (
          <LiveTrackCard bookingId={b.id} role="customer" />
        ) : null}

        {preparation && customerArranges ? (
          <Card style={{ gap: 8 }}>
            <AppText variant="h3">{t("mobile.preparation")}</AppText>
            <AppText>
              {String(config.data?.pujari_customer_arranges_samagri_text || "").trim() || t("web.booking.customerArranges")}
            </AppText>
          </Card>
        ) : preparation ? (
          <Card style={{ gap: 8 }}>
            <AppText variant="h3">{t("mobile.preparation")}</AppText>
            {pujari ? (
              <>
                {pujariBrings ? (
                  <AppText>{t(b.package_type === "premium" ? "pujari.booking.premiumBring" : "pujari.booking.kitBring")}</AppText>
                ) : null}
                {otherExtras.length ? (
                  <AppText>
                    {t("pujari.booking.alsoIncluded", { items: otherExtras.map((item) => t(`booking.${item.key}`)).join(", ") })}
                  </AppText>
                ) : null}
              </>
            ) : selections.some((item) => item.selected) ? (
              <AppText variant="small">
                {t("web.preparation.selections")}: {selections.filter((item) => item.selected).map((item) => item.label || item.key).join(" · ")}
              </AppText>
            ) : null}
            {typeof preparation.kit_note === "string" && preparation.kit_note ? (
              <AppText variant="small" style={{ fontWeight: "700" }}>
                {preparation.kit_note}
              </AppText>
            ) : null}
            {PREPARATION_SECTION_KEYS.map((section) =>
              prepSections[section]?.length ? (
                <View key={section} style={{ marginTop: 6 }}>
                  <AppText variant="h3" style={{ marginBottom: 4 }}>
                    {t(pujari && section === "included_bseva" ? "pujari.booking.bringWithYou" : `web.preparation.section.${section}`)}
                  </AppText>
                  {prepSections[section].map((item, index) => {
                    const { name, qty } = prepItemParts(item);
                    return (
                      <View
                        key={`${section}-${index}`}
                        style={{
                          flexDirection: "row",
                          alignItems: "flex-start",
                          gap: 12,
                          paddingVertical: 8,
                          borderTopWidth: index ? StyleSheet.hairlineWidth : 0,
                          borderTopColor: colors.border,
                        }}
                      >
                        <View style={{ flex: 1, gap: 2 }}>
                          <AppText style={{ lineHeight: 20 }}>{name}</AppText>
                          {item.notes ? (
                            <AppText variant="small" color={colors.mutedForeground}>
                              {String(item.notes)}
                            </AppText>
                          ) : null}
                        </View>
                        {qty ? (
                          <AppText style={{ fontWeight: "700", textAlign: "right", minWidth: 64 }} color={colors.foreground}>
                            {qty}
                          </AppText>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null
            )}
            {!preparation.verified && preparation.pending_message && !prepPendingOver(b.status) ? (
              <AppText variant="small" color={colors.mutedForeground}>{preparation.pending_message}</AppText>
            ) : null}
            {preparation.verified && (!pujari || prepSections.included_bseva.length) ? (
              <SamagriPdfButtons pdf={bookingSamagriPdf({ id: String(b.id), booking_number: b.booking_number })} />
            ) : null}
          </Card>
        ) : null}

        {!pujari ? (
          <PrimaryButton
            title={t("web.booking.receipt")}
            variant="outline"
            onPress={() => router.push(`/customer/receipt/${b.id}`)}
          />
        ) : null}

        {/* Invoices belong to the customer; Pujaris never see the customer's invoice. */}
        {!pujari && b.invoice_id ? (
          <PrimaryButton
            title={t("mobile.viewInvoice")}
            variant="outline"
            onPress={() => router.push(`/customer/invoice/${b.invoice_id}`)}
          />
        ) : null}

        {!pujari && !datePassed && b.payment_status === "pending" ? (
          <PrimaryButton
            title={
              busyAction === "pay"
                ? t("mobile.processing")
                : walletEnabled && b.status !== "awaiting_payment"
                  ? t("mobile.payWallet")
                  : t("pay.charge.payOnline", { amount: rupees(Number(b.total_paise)) })
            }
            loading={busyAction === "pay"}
            disabled={busy}
            onPress={() => {
              // A new booking whose online payment was not finished: its own payment screen can continue it.
              if (b.status === "awaiting_payment") {
                router.push(`/customer/payment/${b.id}`);
                return;
              }
              let checkout: ChargeCheckout | null | undefined;
              void run(
                "pay",
                async () => {
                  const out = await apiClient.payBooking(b.id);
                  // Wallet off: the server opens (or resumes) a Cashfree order instead of charging the wallet.
                  if (out?.payment_required && out.checkout) checkout = out.checkout;
                },
                () => {
                  if (checkout) {
                    router.push(`/customer/payment/charge/${checkout.payment_id}`);
                    void openChargeCheckout(checkout);
                  } else {
                    showSuccessAlert(t("mobile.paymentSuccess"));
                  }
                },
              );
            }}
          />
        ) : null}

        <BookingContactSupport bookingNumber={String(b.booking_number || b.id)} bookingId={String(b.id)} />

        {/* No reschedule or cancel once the puja's start time has passed: the server refuses both (support helps). */}
        {!pujari && !datePassed && !customerStarted ? (
          <RescheduleSection
            bookingId={b.id}
            timeZone={b.mode === "virtual" && b.customer_timezone ? String(b.customer_timezone) : undefined}
            durationMinutes={b.duration_minutes}
            onChanged={() => void refreshBookingQueries(qc, id)}
          />
        ) : null}

        {!pujari && !datePassed && !customerStarted && ["pending", "pending_acceptance", "confirmed"].includes(b.status) ? (
          <>
            <Field
              label={t("mobile.cancelReasonOptional")}
              value={cancelReason}
              onChangeText={(text) => {
                setCancelReason(text);
                setCancelReasonError(null);
              }}
              error={cancelReasonError}
              required
            />
            <PrimaryButton
              title={t("booking.cancel")}
              variant="outline"
              loading={busyAction === "cancel"}
              disabled={busy}
              onPress={() =>
                void (async () => {
                  if (cancelReason.trim().length < 5) {
                    setCancelReasonError(t("mobile.cancelReasonMin"));
                    return;
                  }
                  try {
                    const preview = (await apiClient.cancelPreview(b.id)) as {
                      refund_paise?: number;
                      fee_paise?: number;
                      message?: string;
                      allowed?: boolean;
                    };
                    if (preview.allowed === false) {
                      Alert.alert(t("mobile.cancelBookingQuestion"), preview.message, [{ text: t("mobile.keepBooking") }]);
                      return;
                    }
                    Alert.alert(
                      t("mobile.cancelBookingQuestion"),
                      preview.message ||
                        (pujari
                          ? `Fee ${rupees(preview.fee_paise)}. This booking will go back to available pujaris.`
                          : `Fee ${rupees(preview.fee_paise)} · Refund ${rupees(preview.refund_paise)}. Fees are calculated by the server.`),
                      [
                        { text: t("mobile.keepBooking") },
                        {
                          text: t("booking.cancel"),
                          style: "destructive",
                          onPress: () =>
                            pujari
                              ? void performPujariCancel()
                              : void run("cancel", () => apiClient.cancelBooking(b.id, cancelReason.trim()), () =>
                                  showSuccessAlert(t("mobile.bookingCancelledSuccess")),
                                ),
                        },
                      ],
                    );
                  } catch (e: unknown) {
                    setError(e instanceof Error ? e.message : "Could not preview cancellation");
                  }
                })()
              }
            />
          </>
        ) : null}

        {!pujari && b.recurring_series_id ? (
          <PrimaryButton
            title={t("mobile.cancelSeries")}
            variant="ghost"
            loading={busyAction === "cancel-series"}
            disabled={busy}
            onPress={() =>
              void run("cancel-series", () => apiClient.cancelRecurring(String(b.recurring_series_id)), () =>
                showSuccessAlert(t("mobile.seriesCancelledSuccess")),
              )
            }
          />
        ) : null}

        {!pujari && b.pujari_details_visible && b.pujari_id ? (
          <PrimaryButton title={t("mobile.viewPujari")} variant="outline" onPress={() => router.push(`/pujari-public/${b.pujari_id}`)} />
        ) : null}

        {!pujari && b.status === "in_progress" ? (
          <Card style={{ gap: 8 }}>
            <AppText variant="h3">{t("mobile.verifyCompletion")}</AppText>
            <CustomerCompleteTiming bookingId={String(b.id)} />
            <Field label={t("mobile.otp")} value={completeCode} onChangeText={setCompleteCode} keyboardType="number-pad" maxLength={8} />
            <PrimaryButton
              title={busyAction === "verify-complete" ? t("mobile.verifying") : t("mobile.completePuja")}
              loading={busyAction === "verify-complete"}
              disabled={busy || completeCode.trim().length < 4}
              onPress={() =>
                void run("verify-complete", () => apiClient.verifyCompleteOtp(b.id, completeCode.trim()), () =>
                  showSuccessAlert(t("mobile.pujaCompletedSuccess")),
                )
              }
            />
          </Card>
        ) : null}

        {!pujari && b.status === "completed" && !b.my_rating ? (
          <>
            <AppText variant="small">{t("mobile.rating")}</AppText>
            <StarRatingInput value={Number(stars)} onChange={(n) => setStars(String(n))} />
            <Field label={t("mobile.comment")} value={comment} onChangeText={setComment} />
            <PrimaryButton
              title={t("mobile.submitRating")}
              loading={busyAction === "rate"}
              disabled={busy}
              onPress={() =>
                void run("rate", () => apiClient.rateBooking(b.id, { stars: Number(stars), comment }), () =>
                  showSuccessAlert(t("mobile.ratingSubmitted")),
                )
              }
            />
            <PrimaryButton
              title={t("mobile.skipRating")}
              variant="ghost"
              loading={busyAction === "rate"}
              disabled={busy}
              onPress={() => void run("rate", () => apiClient.rateBooking(b.id, { skip: true }))}
            />
          </>
        ) : null}

        {pujari && !expired && (b.status === "pending_acceptance" || b.pujari_offer_invited || b.pujari_accept_required) && !["confirmed", "in_progress", "completed", "cancelled", "rejected"].includes(b.status) ? (
          <>
            <LegalAcceptRow accepted={acceptTerms} onAcceptedChange={setAcceptTerms} />
            <PrimaryButton
              title={busyAction === "accept" ? t("mobile.accepting") : t("mobile.acceptBooking")}
              loading={busyAction === "accept"}
              disabled={busy || !acceptTerms}
              onPress={() => void handleAcceptBooking()}
            />
            <Field label={t("mobile.rejectReason")} value={rejectReason} onChangeText={setRejectReason} />
            <PrimaryButton
              title={busyAction === "reject" ? t("mobile.rejecting") : t("mobile.reject")}
              variant="outline"
              loading={busyAction === "reject"}
              disabled={busy}
              onPress={handleRejectPress}
            />
          </>
        ) : null}

        {pujari && !expired && b.status === "confirmed" ? (
          <>
            <Field
              label={t("mobile.cancelReasonOptional")}
              value={cancelReason}
              onChangeText={(text) => {
                setCancelReason(text);
                setCancelReasonError(null);
              }}
              error={cancelReasonError}
              required
            />
            <PrimaryButton
              title={t("mobile.cancelServerPolicy")}
              variant="ghost"
              loading={busyAction === "cancel"}
              disabled={busy}
              onPress={() => {
                if (cancelReason.trim().length < 5) {
                  setCancelReasonError(t("mobile.cancelReasonMin"));
                  return;
                }
                confirmDestructiveAction(
                  t("mobile.cancelBookingQuestion"),
                  t("mobile.pujariCancelMessage"),
                  t("booking.cancel"),
                  () =>
                    void run("cancel", () => apiClient.cancelBooking(b.id, cancelReason.trim()), () =>
                      showSuccessAlert(t("mobile.bookingCancelledSuccess")),
                    ),
                  t("mobile.keepBooking"),
                );
              }}
            />
          </>
        ) : null}

        {pujari && b.status === "in_progress" ? (
          <>
            <AppText variant="small" color={colors.mutedForeground}>
              {t("mobile.waitingCompletion")}
            </AppText>
            <PrimaryButton
              title={resendWait > 0 ? t("otp.cooldown", { seconds: resendWait }) : t("otp.resend")}
              variant="outline"
              loading={busyAction === "resend-complete"}
              disabled={busy || resendWait > 0}
              onPress={() => void resendOtp("complete")}
            />
          </>
        ) : null}

        {pujari && b.status === "completed" && !b.my_rating ? (
          <>
            <StarRatingInput value={Number(stars)} onChange={(n) => setStars(String(n))} />
            <Field label={t("mobile.comment")} value={comment} onChangeText={setComment} />
            <PrimaryButton
              title={t("mobile.rateCustomer")}
              loading={busyAction === "rate"}
              disabled={busy}
              onPress={() =>
                void run("rate", () => apiClient.rateBooking(b.id, { stars: Number(stars), comment }), () =>
                  showSuccessAlert(t("mobile.ratingSubmitted")),
                )
              }
            />
          </>
        ) : null}

        <PrimaryButton
          title={ctext.report}
          variant="ghost"
          onPress={() =>
            router.push({
              pathname: "/account/report",
              params: {
                booking_id: b.id,
                label: `#${b.booking_number || b.id}`,
                ...(pujari
                  ? b.customer_id
                    ? { customer_id: b.customer_id }
                    : {}
                  : b.pujari_id
                    ? { pujari_id: b.pujari_id }
                    : {}),
              },
            })
          }
        />
        <PrimaryButton title={t("mobile.backToList")} variant="ghost" onPress={goBackToList} />
      </ScrollView>
    </Screen>
  );
}
