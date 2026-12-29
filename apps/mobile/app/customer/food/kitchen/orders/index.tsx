import { rupees } from "@bseva/config";
import { spacing } from "@bseva/tokens";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView } from "react-native";
import { Failed, OrderRow, Switch2, useFoodError } from "@/components/food/parts";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ScreenHeader } from "@/components/ScreenHeader";
import { EmptyState, LoadingBlock, Screen } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";

export default function KitchenOrders() {
  const { t } = useI18n();
  const router = useRouter();
  const errorText = useFoodError();
  const [view, setView] = useState<"open" | "past">("open");
  const q = useQuery({
    queryKey: ["kitchen-orders", view],
    queryFn: () => apiClient.kitchenOrders(view),
    staleTime: 0,
    refetchInterval: view === "open" ? 30_000 : false,
  });
  return (
    <Screen>
      <ScreenHeader title={t("food.k.orders")} back />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<PullToRefresh onRefresh={() => q.refetch()} />}
      >
        <Switch2 value={view} onChange={setView} options={[{ id: "open", label: t("food.k.current") }, { id: "past", label: t("food.k.past") }]} />
        {q.data ? (
          q.data.length ? (
            q.data.map((o) => (
              <OrderRow key={o.id} order={o} title={o.order_number} amount={rupees(o.kitchen_paise)} onPress={() => router.push(`/customer/food/kitchen/orders/${o.id}`)} />
            ))
          ) : (
            <EmptyState title={t("food.noOrders")} />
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
