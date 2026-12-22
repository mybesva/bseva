import { headPujariDistance, searchAndSortPujaris, type AssignablePujari } from "@bseva/config";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert, ScrollView, View } from "react-native";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, EmptyState, ErrorBanner, Field, LoadingBlock, PrimaryButton, Screen } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

type Available = {
  current_pujari_id?: string | null;
  declined_pujari_id?: string | null;
  primary_ring_km?: number;
  nearby_pujaris?: AssignablePujari[];
  other_pujaris?: AssignablePujari[];
};

/** Head Pujari picks a pujari for a puja, nearest first, as Admin does. The pujari must then accept. */
export default function HeadAssignPujari() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ["head-available-pujaris", id],
    queryFn: () => apiClient.api<Available>(`/head/bookings/${id}/available-pujaris`),
    enabled: Boolean(id),
    retry: false,
    gcTime: 0,
  });

  async function assign(p: AssignablePujari) {
    setBusyId(p.id);
    setError(null);
    try {
      await apiClient.api(`/head/bookings/${id}/assign`, {
        method: "POST",
        body: JSON.stringify({ pujari_id: p.id, force_assign: Boolean(p.schedule_conflict) }),
      });
      Alert.alert(t("head.pujas.sent", { name: p.name || "" }));
      router.back();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("head.pujas.failed"));
      setBusyId(null);
    }
  }

  function choose(p: AssignablePujari) {
    if (!p.schedule_conflict) return void assign(p);
    Alert.alert(t("head.pujas.busy"), t("head.pujas.busyAsk", { name: p.name || "" }), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("head.pujas.assignAnyway"), onPress: () => void assign(p) },
    ]);
  }

  const ring = list.data?.primary_ring_km ?? 10;
  const near = list.data?.nearby_pujaris ?? [];
  const far = list.data?.other_pujaris ?? [];
  const nearShown = searchAndSortPujaris(near, query);
  const farShown = searchAndSortPujaris(far, query);
  const row = (p: AssignablePujari) => (
    <Card key={p.id} style={{ gap: 6 }}>
      <AppText variant="h3">{p.name}</AppText>
      <AppText color={colors.mutedForeground}>
        {[headPujariDistance(p.distance_km, t), p.city || p.location_label].filter(Boolean).join(" · ")}
      </AppText>
      {p.id === list.data?.declined_pujari_id ? <AppText color={colors.destructive}>{t("head.pujas.declined")}</AppText> : null}
      {p.schedule_conflict ? <AppText color={colors.destructive}>{t("head.pujas.busy")}</AppText> : null}
      {p.id === list.data?.current_pujari_id ? (
        <AppText style={{ fontWeight: "600" }}>{t("head.pujas.current")}</AppText>
      ) : (
        <PrimaryButton
          title={t(p.schedule_conflict ? "head.pujas.assignAnyway" : "head.pujas.assignOne")}
          variant={p.schedule_conflict ? "outline" : "primary"}
          loading={busyId === p.id}
          disabled={busyId !== null}
          onPress={() => choose(p)}
        />
      )}
    </Card>
  );
  return (
    <Screen>
      <ScreenHeader title={t("head.pujas.pickTitle")} back />
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<PullToRefresh onRefresh={() => list.refetch()} />}
      >
        <ErrorBanner message={error || (list.error instanceof Error ? list.error.message : null)} />
        {list.isLoading ? <LoadingBlock /> : null}
        {list.data && near.length + far.length === 0 ? <EmptyState title={t("head.pujas.nobody")} /> : null}
        {near.length + far.length > 0 ? (
          <View style={{ gap: 12 }}>
            <Field label={t("common.search")} placeholder={t("head.pujas.pickSearch")} value={query} onChangeText={setQuery} />
            <AppText variant="h3">{t("head.pujas.within", { km: ring })}</AppText>
            {nearShown.length ? (
              nearShown.map(row)
            ) : (
              <AppText color={colors.mutedForeground}>{t("head.pujas.noneWithin", { km: ring })}</AppText>
            )}
            {farShown.length ? <AppText variant="h3">{t("head.pujas.farther")}</AppText> : null}
            {farShown.map(row)}
          </View>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
