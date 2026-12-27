import { formatFoodTime, rupees } from "@bseva/config";
import { spacing } from "@bseva/tokens";
import { useQuery } from "@tanstack/react-query";
import { ScrollView, View } from "react-native";
import { Failed, Line, useFoodError } from "@/components/food/parts";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, LoadingBlock, Screen } from "@/components/ui";
import { useMyKitchen } from "@/hooks/useFood";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

export default function KitchenEarningsScreen() {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const errorText = useFoodError();
  const percent = useMyKitchen().data?.commission_percent;
  const q = useQuery({ queryKey: ["kitchen-earnings"], queryFn: () => apiClient.kitchenEarnings(), staleTime: 0 });
  const e = q.data;
  return (
    <Screen>
      <ScreenHeader title={t("food.k.earnings")} back />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<PullToRefresh onRefresh={() => q.refetch()} />}
      >
        {!e ? (
          q.error ? <Failed message={errorText(q.error)} onRetry={() => void q.refetch()} /> : <LoadingBlock />
        ) : (
          <>
            <Card style={{ alignItems: "center", gap: 4, borderColor: colors.primary, borderWidth: 2 }}>
              <AppText>{t("food.earn.due")}</AppText>
              <AppText variant="display">{rupees(e.due_paise)}</AppText>
            </Card>
            <Card style={{ gap: spacing.sm }}>
              <Line label={t("food.earn.coming")} value={rupees(e.coming_paise)} />
              <Line label={t("food.earn.paid")} value={rupees(e.paid_paise)} />
            </Card>
            {percent != null ? <AppText variant="small" color={colors.mutedForeground}>{t("food.earn.commission", { percent })}</AppText> : null}
            <AppText variant="h3">{t("food.earn.payouts")}</AppText>
            {e.payouts.length ? (
              e.payouts.map((p) => (
                <Card key={p.id} style={{ flexDirection: "row", justifyContent: "space-between", gap: spacing.md }}>
                  <View style={{ flex: 1 }}>
                    <AppText>{formatFoodTime(p.paid_at)}</AppText>
                    <AppText variant="small" color={colors.mutedForeground}>{p.reference}</AppText>
                  </View>
                  <AppText style={{ fontWeight: "700" }}>{rupees(p.amount_paise)}</AppText>
                </Card>
              ))
            ) : (
              <AppText color={colors.mutedForeground}>{t("food.earn.none")}</AppText>
            )}
          </>
        )}
      </ScrollView>
    </Screen>
  );
}
