import type { ReactNode } from "react";
import { View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { TrackingMap } from "@/components/TrackingMap";
import { AppText, Card, PrimaryButton } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { openMapsDirections, openMapsSearch } from "@/utils/maps";

export type LocationPing = {
  available?: boolean;
  tracking_active?: boolean;
  latitude?: number | null;
  longitude?: number | null;
  recorded_at?: string | null;
  message?: string | null;
  poll_interval_seconds?: number;
  distance_m?: number | null;
  destination_latitude?: number | null;
  destination_longitude?: number | null;
  arrived?: boolean;
  stale?: boolean;
};

export function lastUpdatedLabel(iso: string | null | undefined) {
  // A missing timestamp is unknown, never "just now" (BUG-19).
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

/**
 * Track Pujari Live: the pujari's latest location on a map, refreshed on the server's poll interval.
 * `embedded` draws it as a dashed box inside another card (customer home Ongoing Puja, like the web dashboard);
 * otherwise it is its own card (booking details).
 */
export function LiveTrackCard({
  bookingId,
  role,
  embedded = false,
}: {
  bookingId: string;
  role: "customer" | "pujari";
  embedded?: boolean;
}) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const loc = useQuery({
    queryKey: ["booking-loc", bookingId],
    queryFn: () => apiClient.getBookingLocation(bookingId) as Promise<LocationPing>,
    refetchInterval: (q) => {
      const secs = (q.state.data as LocationPing | undefined)?.poll_interval_seconds || 60;
      return Math.max(15_000, secs * 1000);
    },
  });
  // A plain function, not a component, so the map is not remounted on every refresh.
  const box = (children: ReactNode) =>
    embedded ? (
      <View
        style={{
          gap: 8,
          borderWidth: 1,
          borderStyle: "dashed",
          borderColor: colors.warning,
          borderRadius: 12,
          padding: 12,
          backgroundColor: colors.card,
        }}
      >
        {children}
      </View>
    ) : (
      <Card style={{ gap: 8 }}>{children}</Card>
    );

  const ping = loc.data;
  const lat = ping?.latitude != null ? Number(ping.latitude) : null;
  const lng = ping?.longitude != null ? Number(ping.longitude) : null;
  const destLat = ping?.destination_latitude != null ? Number(ping.destination_latitude) : null;
  const destLng = ping?.destination_longitude != null ? Number(ping.destination_longitude) : null;
  const hasCoords = lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng);
  const trackingOn = ping?.tracking_active !== false && ping?.available !== false;

  if (!ping && loc.isLoading) return null;
  if (!trackingOn && !hasCoords) {
    return box(
      <>
        <AppText variant="h3">{t("track.title")}</AppText>
        <AppText variant="small" color={colors.mutedForeground}>
          {ping?.message || t("track.notAvailable")}
        </AppText>
      </>,
    );
  }

  const km = ping?.distance_m != null ? `${(Number(ping.distance_m) / 1000).toFixed(1)} km` : null;

  return box(
    <>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <AppText variant="h3">{t("track.title")}</AppText>
          {hasCoords ? (
            <AppText variant="small" color={ping?.stale ? "#92400E" : "#047857"} style={{ fontWeight: "700" }}>
              {ping?.stale ? t("track.lastKnown") : t("track.live")}
            </AppText>
          ) : null}
          <AppText variant="small" color={colors.mutedForeground}>
            {hasCoords ? `${t("track.lastUpdated")}: ${lastUpdatedLabel(ping?.recorded_at)}` : t("track.waitingPujari")}
          </AppText>
        </View>
        <PrimaryButton title={t("track.refresh")} variant="outline" onPress={() => void loc.refetch()} />
      </View>
      {km ? (
        <AppText variant="small">
          {t("track.distance")}: {km}
        </AppText>
      ) : null}
      {ping?.stale || ping?.message ? (
        <AppText variant="small" color={colors.mutedForeground}>
          {ping.message || t("track.stale")}
        </AppText>
      ) : null}
      {hasCoords ? (
        <>
          <TrackingMap latitude={lat!} longitude={lng!} destLat={destLat} destLng={destLng} />
          {role === "customer" ? (
            <PrimaryButton title={t("track.openMaps")} variant="outline" onPress={() => void openMapsSearch(lat!, lng!)} />
          ) : destLat != null && destLng != null ? (
            <PrimaryButton
              title={t("mobile.directionsToPuja")}
              variant="outline"
              onPress={() => void openMapsDirections({ destLat, destLng, originLat: lat, originLng: lng })}
            />
          ) : null}
        </>
      ) : null}
    </>,
  );
}
