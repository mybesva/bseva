import { pujariEarningsStats, rupees } from "@bseva/config";
import type { Booking } from "@bseva/types";
import { useQuery } from "@tanstack/react-query";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useMemo } from "react";
import { ScrollView } from "react-native";
import { PujariDashboardSection } from "@/components/PujariDashboardSection";
import { HomeBrandBar } from "@/components/ScreenHeader";
import { PujariQuickActions } from "@/components/PujariQuickActions";
import { PujariPhotoPrompt } from "@/components/PujariPhotoPrompt";
import { PujariPayoutConsentPrompt } from "@/components/PujariPayoutConsentPrompt";
import { PujariStatGrid } from "@/components/PujariStatGrid";
import { PujariTodaySchedule } from "@/components/PujariTodaySchedule";
import { PujariVerificationAlert } from "@/components/PujariVerificationAlert";
import { PujariWelcomeHero, pujariGreetingName } from "@/components/PujariWelcomeHero";
import { LoadingBlock, Screen } from "@/components/ui";
import { useAuth } from "@/providers/AuthProvider";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { liveBookingPollInterval } from "@/utils/bookingQueries";
import { pujariTodayScheduleBookings } from "@/utils/pujariTodaySchedule";
import {
  filterAndSortBookings,
  isOngoingBooking,
  isPendingAcceptanceBooking,
  isReadyToStartBooking,
  PUJARI_DASHBOARD_FEATURED_LIMIT,
  pujariBookingsHref,
  pujariDashboardStats,
} from "@/utils/pujariBookings";
import { shouldShowPujariVerificationAlert } from "@/utils/pujariVerification";
import { PullToRefresh } from "@/components/PullToRefresh";

type FeaturedSection = {
  title: string;
  bookings: Booking[];
  viewAllHref: ReturnType<typeof pujariBookingsHref>;
  emptyText?: string;
};

/** Upcoming pujas below the stat cards. Ongoing pujas have their own section above the cards. */
function buildFeaturedSection(readyToStart: Booking[], t: (key: string) => string): FeaturedSection | null {
  if (readyToStart.length > 0) {
    return {
      title: t("pujari.dashboard.upcomingPuja"),
      bookings: readyToStart.slice(0, PUJARI_DASHBOARD_FEATURED_LIMIT),
      viewAllHref: pujariBookingsHref("upcoming", "confirmed"),
    };
  }
  return null;
}

export default function PujariHome() {
  const { user } = useAuth();
  const { t } = useI18n();
  const router = useRouter();
  const profile = useQuery({ queryKey: ["pujari-profile"], queryFn: () => apiClient.getPujariProfile() });
  const bookings = useQuery({
    queryKey: ["bookings"],
    queryFn: () => apiClient.listBookings(),
    // While a puja is live, pick up the customer's completion (or a change from admin) without a pull-to-refresh.
    refetchInterval: (query) => liveBookingPollInterval(query.state.data),
  });

  useFocusEffect(
    useCallback(() => {
      void bookings.refetch();
    }, [bookings.refetch]),
  );

  const now = useMemo(() => new Date(), [bookings.dataUpdatedAt]);
  const allBookings = bookings.data || [];
  const p = profile.data || {};
  const showVerificationAlert = shouldShowPujariVerificationAlert(p);

  const stats = useMemo(() => pujariDashboardStats(allBookings, now), [allBookings, now]);
  // Same Dakshina rule and data as the Earnings tab, so "this month" matches there.
  const earnings = useMemo(() => pujariEarningsStats(allBookings, [], now), [allBookings, now]);

  const ongoing = useMemo(
    () => filterAndSortBookings(allBookings, (b) => isOngoingBooking(b, now), now),
    [allBookings, now],
  );

  const ongoingIds = useMemo(() => new Set(ongoing.map((b) => b.id)), [ongoing]);

  const readyToStart = useMemo(
    () =>
      filterAndSortBookings(
        allBookings,
        (b) => isReadyToStartBooking(b, now) && !ongoingIds.has(b.id),
        now,
      ),
    [allBookings, now, ongoingIds],
  );

  const pendingAcceptance = useMemo(
    () => filterAndSortBookings(allBookings, (b) => isPendingAcceptanceBooking(b, now), now),
    [allBookings, now],
  );

  const pendingPreview = useMemo(
    () => pendingAcceptance.slice(0, PUJARI_DASHBOARD_FEATURED_LIMIT),
    [pendingAcceptance],
  );

  const featuredSection = useMemo(
    () => buildFeaturedSection(readyToStart, t),
    [readyToStart, t],
  );

  const todaySchedule = useMemo(
    () => pujariTodayScheduleBookings(allBookings, now, 3),
    [allBookings, now],
  );

  const pujariName = pujariGreetingName(
    String(p.full_name || user?.name || ""),
    t("auth.pujari"),
  );

  return (
    <Screen>
      {/* Fixed header: logo, notifications and profile; content scrolls underneath. */}
      <HomeBrandBar notificationsHref="/pujari/notifications" profileHref="/pujari/profile" photoKind="pujari" />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 14, gap: 16, paddingBottom: 100 }}
        refreshControl={
          <PullToRefresh
            onRefresh={() =>
              Promise.all([
                bookings.refetch(),
                profile.refetch(),
              ])
            }
          />
        }
      >
        {profile.isLoading ? <LoadingBlock /> : null}
        <PujariPhotoPrompt profile={profile.data as Record<string, unknown> | undefined} />
        <PujariPayoutConsentPrompt
          profile={profile.data as Record<string, unknown> | undefined}
          onDone={() => void profile.refetch()}
        />

        <PujariWelcomeHero pujariName={pujariName} />

        {showVerificationAlert ? <PujariVerificationAlert profile={p} /> : null}

        {/* Ongoing puja above the cards, only when there is one; View All opens the ongoing pujas only. */}
        {ongoing.length > 0 ? (
          <PujariDashboardSection
            title={t("priest.ongoingPuja")}
            bookings={ongoing.slice(0, PUJARI_DASHBOARD_FEATURED_LIMIT)}
            viewAllHref={pujariBookingsHref("all", "ongoing")}
            featured
          />
        ) : null}

        <PujariStatGrid
          requestCount={stats.requestCount}
          scheduledCount={stats.scheduledCount}
          monthDakshina={rupees(earnings.thisMonth)}
          totalDakshina={rupees(earnings.completed + earnings.pending)}
          completedCount={stats.completedCount}
          completedEarnings={rupees(earnings.completed)}
        />

        {featuredSection ? (
          <PujariDashboardSection
            title={featuredSection.title}
            bookings={featuredSection.bookings}
            viewAllHref={featuredSection.viewAllHref}
            emptyText={featuredSection.emptyText}
            featured
          />
        ) : (
          <PujariDashboardSection
            title={t("pujari.dashboard.upcomingPuja")}
            bookings={[]}
            viewAllHref={pujariBookingsHref("upcoming", "all")}
            emptyText={t("mobile.noBookingsList")}
            featured
          />
        )}

        {pendingPreview.length > 0 ? (
          <PujariDashboardSection
            title={t("pujari.dashboard.newPujaRequests")}
            bookings={pendingPreview}
            viewAllHref={pujariBookingsHref("upcoming", "pending")}
            cardVariant="request"
          />
        ) : null}

        <PujariQuickActions />

        <PujariTodaySchedule bookings={todaySchedule} onViewCalendar={() => router.push("/pujari/schedule")} />
      </ScrollView>
    </Screen>
  );
}
