import { rupees } from "@bseva/config";
import { spacing } from "@bseva/tokens";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { ScrollView } from "react-native";
import { Failed, OrderRow, useFoodError } from "@/components/food/parts";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ScreenHeader } from "@/components/ScreenHeader";
import { EmptyState, LoadingBlock, Screen } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";

export default function MyFoodOrders() {
  const { t } = useI18n();
  const router = useRouter();
  const errorText = useFoodError();
  const q = useQuery({ queryKey: ["food-orders"], queryFn: () => apiClient.foodOrders(), staleTime: 0 });
  return (
    <Screen>
      <ScreenHeader title={t("food.myOrders")} back />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<PullToRefresh onRefresh={() => q.refetch()} />}
      >
        {q.data ? (
          q.data.items.length ? (
            q.data.items.map((o) => (
              <OrderRow key={o.id} order={o} title={o.kitchen_name} amount={rupees(o.total_paise)} onPress={() => router.push(`/customer/food/orders/${o.id}`)} />
            ))
          ) : (
            <EmptyState title={t("food.noOrders")} subtitle={t("food.tagline")} />
          )
        ) : q.error ? (
          <Failed message={errorText(q.error)} onRetry={() => void q.refetch()} />
        ) : (
          <LoadingBlock />
        )}
      </ScrollView>
    </Screen>
  );
}
