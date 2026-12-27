import { rupees, type KitchenCard, type KitchenListItem } from "@bseva/config";
import { spacing } from "@bseva/tokens";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { Pressable, ScrollView, View } from "react-native";
import { AddressPicker } from "@/components/food/AddressPicker";
import { Failed, FoodImage, useFoodError } from "@/components/food/parts";
import { MoreMenuRow } from "@/components/MoreMenuRow";
import { PullToRefresh } from "@/components/PullToRefresh";
import { AppText, Card, EmptyState, LoadingBlock } from "@/components/ui";
import { useFoodAddress } from "@/hooks/useFood";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

/** "Home kitchen · Gachibowli · 3 km" */
export function useKitchenLine() {
  const { t } = useI18n();
  return (k: KitchenCard) =>
    [t(`food.type.${k.kitchen_type}`), k.locality || k.city, k.distance_km != null ? t("food.km", { km: k.distance_km }) : ""]
      .filter(Boolean)
      .join(" · ");
}

export function KitchenList() {
  const { t } = useI18n();
  const router = useRouter();
  const errorText = useFoodError();
  const { address, ready } = useFoodAddress();
  const q = useQuery({
    queryKey: ["food-kitchens", address?.id ?? null],
    queryFn: () => apiClient.foodKitchens(address?.id),
    enabled: ready,
  });
  return (
    <ScrollView
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
      refreshControl={<PullToRefresh onRefresh={() => q.refetch()} />}
    >
      <AddressPicker />
      <Card style={{ padding: 0 }}>
        <MoreMenuRow icon="receipt-outline" label={t("food.myOrders")} onPress={() => router.push("/customer/food/orders")} />
      </Card>
      {q.data ? (
        q.data.items.length ? (
          q.data.items.map((k) => <KitchenRow key={k.id} kitchen={k} />)
        ) : (
          <EmptyState title={t("food.noKitchens")} subtitle={t("food.noKitchensHint")} />
        )
      ) : q.error ? (
        <Failed message={errorText(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <LoadingBlock />
      )}
    </ScrollView>
  );
}

function KitchenRow({ kitchen: k }: { kitchen: KitchenListItem }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const router = useRouter();
  const line = useKitchenLine();
  // Without an address the distance is unknown, so show what the kitchen offers in general.
  const ways = [
    (k.distance_km == null ? k.delivers : k.can_deliver) ? t("food.delivers") : "",
    k.pickup ? t("food.pickup") : "",
  ].filter(Boolean);
  return (
    <Pressable onPress={() => router.push(`/customer/food/menu/${k.id}`)} accessibilityRole="button">
      <Card style={{ flexDirection: "row", gap: spacing.md, padding: spacing.md }}>
        <FoodImage url={k.photo_url} width={92} height={104} label={k.name} />
        <View style={{ flex: 1, gap: 3 }}>
          <AppText variant="h3" numberOfLines={1}>{k.name}</AppText>
          <AppText variant="small" color={colors.mutedForeground} numberOfLines={1}>{line(k)}</AppText>
          <AppText variant="small" numberOfLines={2}>{k.dish_names.join(", ")}</AppText>
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: spacing.sm }}>
            <AppText variant="small" style={{ fontWeight: "700" }}>{t("food.from", { price: rupees(k.from_paise) })}</AppText>
            <AppText variant="small" color={colors.success} numberOfLines={1} style={{ flexShrink: 1, fontWeight: "700" }}>{ways.join(" · ")}</AppText>
          </View>
        </View>
      </Card>
    </Pressable>
  );
}
