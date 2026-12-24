import {
  HEAD_BOOKING_TABS,
  headBookingLimit,
  headBookingStanding,
  type HeadBooking,
  type HeadBookingList,
  type HeadBookingTab,
} from "@bseva/config";
import { formatPujaDuration, formatTime } from "@bseva/locales";
import { Ionicons } from "@expo/vector-icons";
import { keepPreviousData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Alert, Modal, Pressable, ScrollView, Switch, View } from "react-native";
import { PujaTitle } from "@/components/PujaTitle";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, ChoiceChips, EmptyState, ErrorBanner, Field, LoadingBlock, PrimaryButton, Screen } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { formatHumanDate } from "@/utils/formatDate";

const PAGE_SIZE = 20;

/** Head Pujari: every paid puja at any distance, to take or to give to another pujari. */
export default function HeadBookings() {
  const router = useRouter();
  const { t } = useI18n();
  const client = useQueryClient();
  const [tab, setTab] = useState<HeadBookingTab>("needs");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [taking, setTaking] = useState<HeadBooking | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);

  const list = useInfiniteQuery({
    queryKey: ["head-bookings", tab, search],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      apiClient.api<HeadBookingList>(
        `/head/bookings?tab=${tab}&page=${pageParam}&page_size=${PAGE_SIZE}&q=${encodeURIComponent(search)}`,
      ),
    getNextPageParam: (last, all) => (all.length * PAGE_SIZE < last.total ? all.length + 1 : undefined),
    placeholderData: keepPreviousData,
  });
  // Another pujari may have accepted meanwhile, and the assign screen returns here.
  useFocusEffect(
    useCallback(() => {
      void client.invalidateQueries({ queryKey: ["head-bookings"] });
    }, [client]),
  );

  const counts = list.data?.pages[0]?.counts;
  const switching = list.isPlaceholderData;
  const rows = switching ? [] : list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Screen>
      <ScreenHeader title={t("nav.allPujas")} back />
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<PullToRefresh onRefresh={() => list.refetch()} />}
      >
        <ChoiceChips
          options={HEAD_BOOKING_TABS.map((id) => ({
            id,
            label: `${t(`head.pujas.tab.${id}`)}${counts ? ` (${counts[id]})` : ""}`,
          }))}
          value={tab}
          onChange={(next) => setTab(next as HeadBookingTab)}
        />
        <Field label={t("common.search")} placeholder={t("head.pujas.search")} value={q} onChangeText={setQ} />
        <ErrorBanner message={list.error instanceof Error ? list.error.message : null} />
        {list.isLoading || switching ? <LoadingBlock /> : null}
        {!list.isLoading && !switching && !list.error && rows.length === 0 ? <EmptyState title={t("head.pujas.empty")} /> : null}
        {rows.map((b) => (
          <PujaCard
            key={b.id}
            booking={b}
            onTake={() => setTaking(b)}
            onAssign={() => router.push(`/pujari/head/bookings/${b.id}` as never)}
            onOpen={() => router.push(`/pujari/booking/${b.id}` as never)}
          />
        ))}
        {!switching && list.hasNextPage ? (
          <PrimaryButton
            title={t("head.pujas.more")}
            variant="outline"
            loading={list.isFetchingNextPage}
            onPress={() => void list.fetchNextPage()}
          />
        ) : null}
      </ScrollView>
      {taking ? <TakeSheet booking={taking} onClose={() => setTaking(null)} /> : null}
    </Screen>
  );
}

function PujaCard({
  booking: b,
  onTake,
  onAssign,
  onOpen,
}: {
  booking: HeadBooking;
  onTake: () => void;
  onAssign: () => void;
  onOpen: () => void;
}) {
  const { t, lang } = useI18n();
  const { colors } = useAppTheme();
  const limit = headBookingLimit(b, t);
  const virtual = b.mode === "virtual";
  const line = (icon: keyof typeof Ionicons.glyphMap, text: string) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Ionicons name={icon} size={16} color={colors.primary} />
      <AppText style={{ flex: 1 }}>{text}</AppText>
    </View>
  );
  return (
    <Card style={{ gap: 8 }}>
      <PujaTitle name={b.service_name} variant="h3" />
      <AppText variant="small" color={colors.mutedForeground}>
        {b.booking_number}
      </AppText>
      {line("calendar-outline", formatHumanDate(b.booking_date))}
      {line(
        "time-outline",
        [formatTime(b.start_time, lang), formatPujaDuration(lang, b.duration_minutes)].filter(Boolean).join(" · "),
      )}
      {line(virtual ? "videocam-outline" : "location-outline", virtual ? t("mobile.virtual") : b.area || "—")}
      <AppText style={{ fontWeight: "600" }} color={b.needs_pujari ? colors.destructive : colors.foreground}>
        {headBookingStanding(b, t)}
      </AppText>
      {limit ? (
        <AppText variant="small" color={colors.mutedForeground}>
          {limit}
        </AppText>
      ) : null}
      {b.can_take ? <PrimaryButton title={t(b.assigned_to_me ? "head.pujas.accept" : "head.pujas.take")} onPress={onTake} /> : null}
      {b.can_change ? (
        <PrimaryButton
          title={t(b.needs_pujari ? "head.pujas.assign" : "head.pujas.change")}
          variant="outline"
          onPress={onAssign}
        />
      ) : null}
      {b.assigned_to_me ? <PrimaryButton title={t("head.pujas.view")} variant="ghost" onPress={onOpen} /> : null}
    </Card>
  );
}

function TakeSheet({ booking, onClose }: { booking: HeadBooking; onClose: () => void }) {
  const { t, lang } = useI18n();
  const { colors } = useAppTheme();
  const client = useQueryClient();
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function take() {
    setBusy(true);
    setError(null);
    try {
      await apiClient.api(`/head/bookings/${booking.id}/take`, {
        method: "POST",
        body: JSON.stringify({ terms_accepted: true }),
      });
      onClose();
      Alert.alert(t("head.pujas.taken"));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("head.pujas.failed"));
    } finally {
      setBusy(false);
      void client.invalidateQueries({ queryKey: ["head-bookings"] });
      void client.invalidateQueries({ queryKey: ["bookings"] });
    }
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => !busy && onClose()}>
      <View style={{ flex: 1, justifyContent: "flex-end" }}>
        <Pressable
          style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.45)" }}
          accessibilityLabel={t("common.close")}
          onPress={() => !busy && onClose()}
        />
        <View
          style={{
            backgroundColor: colors.background,
            borderTopLeftRadius: 16,
            borderTopRightRadius: 16,
            padding: 16,
            paddingBottom: 32,
            gap: 12,
          }}
        >
          <AppText variant="h2">{t("head.pujas.takeTitle")}</AppText>
          <PujaTitle name={booking.service_name} variant="h3" />
          <AppText>{`${formatHumanDate(booking.booking_date)}, ${formatTime(booking.start_time, lang)}`}</AppText>
          <AppText>{booking.mode === "virtual" ? t("mobile.virtual") : booking.area || "—"}</AppText>
          <AppText color={colors.mutedForeground}>{t("head.pujas.takeBody")}</AppText>
          <ErrorBanner message={error} />
          <View style={{ flexDirection: "row", gap: 10, alignItems: "center" }}>
            <Switch
              value={agreed}
              onValueChange={setAgreed}
              trackColor={{ true: colors.primary }}
              accessibilityLabel={t("head.pujas.takeTerms")}
            />
            <AppText variant="small" style={{ flex: 1 }}>
              {t("head.pujas.takeTerms")}
            </AppText>
          </View>
          <PrimaryButton title={t("head.pujas.takeOk")} disabled={!agreed} loading={busy} onPress={() => void take()} />
          <PrimaryButton title={t("common.cancel")} variant="ghost" disabled={busy} onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}
