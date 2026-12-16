import { isExpiredBooking, matchesPujariJobSegment, type PujariJobSegment } from "@bseva/config";
import type { Booking } from "@bseva/types";
import { useQuery } from "@tanstack/react-query";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { PujariBookingsFilter, type PujariStatusFilter } from "@/components/PujariBookingsFilter";
import { PujariDashboardBookingCard } from "@/components/PujariDashboardBookingCard";
import { AppText, EmptyState, LoadingBlock, Screen } from "@/components/ui";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { compareBookingsBySchedule, isActivePujariBooking, isReadyToStartBooking } from "@/utils/pujariBookings";
import { useI18n } from "@/providers/I18nProvider";
import { PullToRefresh } from "@/components/PullToRefresh";
import { isOngoingPuja } from "@/utils/ongoingBookings";

const STATUS_FILTERS: PujariStatusFilter[] = [
  "all",
  "ongoing",
  "pending",
  "confirmed",
  "in_progress",
  "completed",
  "cancelled",
  "expired",
];

function paramOne(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] || "";
  return value || "";
}

function parseSegment(value: string): PujariJobSegment {
  const segments: PujariJobSegment[] = ["all", "upcoming", "completed", "cancelled", "expired"];
  return segments.includes(value as PujariJobSegment) ? (value as PujariJobSegment) : "all";
}

function parseStatus(value: string): PujariStatusFilter {
  return STATUS_FILTERS.includes(value as PujariStatusFilter) ? (value as PujariStatusFilter) : "all";
}

export default function PujariJobs() {
  const { colors } = useAppTheme();
  const { t } = useI18n();
  const params = useLocalSearchParams<{
    tab?: string | string[];
    segment?: string | string[];
    status?: string | string[];
    q?: string | string[];
    from?: string | string[];
    to?: string | string[];
    nav?: string | string[];
  }>();

  const [segment, setSegment] = useState<PujariJobSegment>(() =>
    parseSegment(paramOne(params.tab) || paramOne(params.segment) || "all"),
  );
  const [status, setStatus] = useState<PujariStatusFilter>(() => parseStatus(paramOne(params.status) || "all"));
  const [from, setFrom] = useState(() => paramOne(params.from));
  const [to, setTo] = useState(() => paramOne(params.to));
  const [qtext, setQtext] = useState(() => paramOne(params.q));

  // Apply link filters only when a new link opens this tab, so returning from a booking
  // (or switching tabs) keeps the filters the pujari picked here.
  const paramsKey = [params.tab, params.segment, params.status, params.from, params.to, params.q, params.nav]
    .map((v) => paramOne(v))
    .join("|");
  const appliedParamsKey = useRef(paramsKey);

  useEffect(() => {
    if (appliedParamsKey.current === paramsKey) return;
    appliedParamsKey.current = paramsKey;
    setSegment(parseSegment(paramOne(params.tab) || paramOne(params.segment) || "all"));
    setStatus(parseStatus(paramOne(params.status) || "all"));
    setFrom(paramOne(params.from));
    setTo(paramOne(params.to));
    setQtext(paramOne(params.q));
  }, [paramsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const q = useQuery({ queryKey: ["bookings"], queryFn: () => apiClient.listBookings() });

  useFocusEffect(
    useCallback(() => {
      void q.refetch();
    }, [q.refetch]),
  );

  const now = useMemo(() => new Date(), [q.dataUpdatedAt]);

  const rows = useMemo(() => {
    const needle = qtext.trim().toLowerCase();
    return [...(q.data || [])]
      .filter((b) => matchesPujariJobSegment(segment, b.status, b.booking_date, b.start_time, now))
      .filter((b) => {
        if (status === "all") return true;
        // Same rule as the Ongoing Puja section on Home (opened from its View All).
        if (status === "ongoing") return isOngoingPuja(b, now);
        if (status === "expired") return isExpiredBooking(b.status, b.booking_date, b.start_time, now);
        if (status === "pending") {
          return (
            ["pending", "pending_acceptance"].includes(String(b.status || "")) &&
            !isExpiredBooking(b.status, b.booking_date, b.start_time, now)
          );
        }
        // A confirmed puja whose day has passed shows as Expired, so it is listed there and not under Confirmed.
        if (status === "confirmed") return isReadyToStartBooking(b, now);
        return String(b.status || "") === status;
      })
      .filter((b) => {
        if (!from && !to) return true;
        const d = String(b.booking_date || "").slice(0, 10);
        if (!d) return false;
        if (from && d < from) return false;
        if (to && d > to) return false;
        return true;
      })
      .filter((b) => {
        if (!needle) return true;
        return [b.service_name, b.booking_number, b.customer_name, b.location_label]
          .map((x) => String(x || "").toLowerCase())
          .some((x) => x.includes(needle));
      })
      .sort((a, b) => {
        if (segment === "upcoming" || status === "ongoing" || status === "pending" || status === "confirmed" || status === "in_progress") {
          return compareBookingsBySchedule(a, b, "asc");
        }
        // What still needs the pujari comes first, soonest first (a live puja is never buried under history);
        // then completed, cancelled and expired bookings, newest first.
        const activeA = isActivePujariBooking(a, now);
        const activeB = isActivePujariBooking(b, now);
        if (activeA !== activeB) return activeA ? -1 : 1;
        return compareBookingsBySchedule(a, b, activeA ? "asc" : "desc");
      });
  }, [q.data, segment, status, from, to, qtext, now]);

  const hasActiveFilters =
    segment !== "all" || status !== "all" || !!from || !!to || !!qtext.trim();

  function clearFilters() {
    setSegment("all");
    setStatus("all");
    setFrom("");
    setTo("");
    setQtext("");
  }

  function handleFromChange(iso: string) {
    setFrom(iso);
    if (to && iso && iso > to) setTo("");
  }

  function handleToChange(iso: string) {
    if (from && iso && iso < from) return;
    setTo(iso);
  }

  return (
    <Screen>
      <SafeAreaView edges={["top"]} style={{ paddingHorizontal: 16, paddingTop: 8 }}>
        <AppText variant="h2">{t("mobile.bookings")}</AppText>
        <AppText variant="small" color={colors.mutedForeground}>
          {t("mobile.bookingsHelp")}
        </AppText>
      </SafeAreaView>
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 12, gap: 12, paddingBottom: 100 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<PullToRefresh onRefresh={() => q.refetch()} />}
      >
        <PujariBookingsFilter
          segment={segment}
          status={status}
          from={from}
          to={to}
          qtext={qtext}
          count={rows.length}
          loading={q.isLoading}
          hasActiveFilters={hasActiveFilters}
          onSegmentChange={setSegment}
          onStatusChange={setStatus}
          onFromChange={handleFromChange}
          onToChange={handleToChange}
          onQtextChange={setQtext}
          onClear={clearFilters}
        />
        {q.isLoading ? <LoadingBlock /> : null}
        {!q.isLoading && rows.length === 0 ? <EmptyState title={t("mobile.noBookingsList")} /> : null}
        {rows.map((b: Booking) => (
          <PujariDashboardBookingCard key={b.id} booking={b} />
        ))}
      </ScrollView>
    </Screen>
  );
}
