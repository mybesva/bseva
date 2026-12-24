import { isLangCode, mapNotificationLinkToMobile } from "@bseva/config";
import { useQueryClient } from "@tanstack/react-query";
import * as Notifications from "expo-notifications";
import { useRouter } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";
import { useAuth } from "@/providers/AuthProvider";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useReportAppVersion } from "@/services/appVersionReport";
import { notificationLink, registerPushToken, unregisterPushToken } from "@/services/push";
import { stopPujariTracking, syncPujariTracking } from "@/services/pujariTracking";
import { refreshBookingQueries } from "@/utils/bookingQueries";

export function SessionEffects() {
  const { user, isAuthenticated } = useAuth();
  const { lang, setLang } = useI18n();
  const router = useRouter();
  useReportAppVersion(user?.id);
  const qc = useQueryClient();

  useEffect(() => {
    const pref = user?.preferred_language;
    if (isLangCode(pref) && pref !== lang) setLang(pref);
    // Sync only when the account preference changes. Depending on `lang` here
    // re-applies a stale server value while LanguagePicker is saving a new one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, user?.preferred_language, setLang]);

  useEffect(() => {
    if (!isAuthenticated) return;
    void registerPushToken();
  }, [isAuthenticated, user?.id]);

  useEffect(() => {
    if (!isAuthenticated) return;
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      // Opened from a notification: what it is about (a booking started, completed, rescheduled…) may have
      // changed since the screens last loaded, so reload them before showing the booking.
      void refreshBookingQueries(qc);
      void qc.invalidateQueries({ queryKey: ["notifications-unread"] });
      const link = notificationLink(response.notification.request.content.data as Record<string, unknown>);
      const path = mapNotificationLinkToMobile(link, "consumer");
      if (path) router.push(path as never);
    });
    return () => sub.remove();
  }, [isAuthenticated, router, qc]);

  useEffect(() => {
    if (!isAuthenticated) return;
    // A push while the app is open means something changed on the server (the other side started or completed
    // the puja, a reschedule, a payment): reload the bookings on screen and the bell's count.
    const sub = Notifications.addNotificationReceivedListener(() => {
      void refreshBookingQueries(qc);
      void qc.invalidateQueries({ queryKey: ["notifications-unread"] });
      void qc.invalidateQueries({ queryKey: ["notifications"] });
    });
    return () => sub.remove();
  }, [isAuthenticated, qc]);

  useEffect(() => {
    if (!isAuthenticated) return;
    // Back from the background: pushes that arrived meanwhile were not seen by the listener above, and bookings
    // loaded less than 30 s ago would not refetch on their own.
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void refreshBookingQueries(qc);
    });
    return () => sub.remove();
  }, [isAuthenticated, qc]);

  useEffect(() => {
    if (!isAuthenticated || !user || (user.role !== "pujari" && user.role !== "head_pujari")) {
      void stopPujariTracking();
      return;
    }
    let cancelled = false;
    async function tick() {
      try {
        const row = await apiClient.pujariTrackingAssignments();
        if (cancelled) return;
        const first = row.items?.[0];
        if (first?.booking_id) {
          await syncPujariTracking({
            bookingId: first.booking_id,
            intervalMs: (first.gps_interval_seconds || row.gps_interval_seconds || 60) * 1000,
          });
        } else {
          await stopPujariTracking();
        }
      } catch {
        /* keep last watcher; retry next tick */
      }
    }
    void tick();
    const t = setInterval(() => void tick(), 30_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [isAuthenticated, user?.id, user?.role]);

  return null;
}

export { unregisterPushToken };
