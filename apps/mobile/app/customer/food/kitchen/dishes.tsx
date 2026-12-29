import { rupees, type DishStatus, type MyDish } from "@bseva/config";
import { spacing } from "@bseva/tokens";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { Pressable, ScrollView, View } from "react-native";
import { Failed, FoodImage, OnOff, Pill, useFoodError } from "@/components/food/parts";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, EmptyState, ErrorBanner, LoadingBlock, PrimaryButton, Screen } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

export default function MyDishes() {
  const { t } = useI18n();
  const router = useRouter();
  const errorText = useFoodError();
  const q = useQuery({ queryKey: ["my-dishes"], queryFn: () => apiClient.myDishes() });
  return (
    <Screen>
      <ScreenHeader title={t("food.k.dishes")} back />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
        refreshControl={<PullToRefresh onRefresh={() => q.refetch()} />}
      >
        <PrimaryButton title={t("food.d.add")} icon="add" onPress={() => router.push("/customer/food/kitchen/dish/new")} />
        {q.data ? (
          q.data.length ? q.data.map((d) => <DishRow key={d.id} dish={d} />) : <EmptyState title={t("food.d.none")} />
        ) : q.error ? (
          <Failed message={errorText(q.error)} onRetry={() => void q.refetch()} />
        ) : (
          <LoadingBlock />
        )}
      </ScrollView>
    </Screen>
  );
}

function DishRow({ dish: d }: { dish: MyDish }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const router = useRouter();
  const client = useQueryClient();
  const errorText = useFoodError();
  const available = useMutation({
    mutationFn: (on: boolean) => apiClient.setDishAvailable(d.id, on),
    onSuccess: () => client.invalidateQueries({ queryKey: ["my-dishes"] }),
  });
  const color: Record<DishStatus, string> = { pending: colors.warning, approved: colors.success, rejected: colors.destructive };
  return (
    <Card style={{ gap: spacing.sm, padding: spacing.md }}>
      <Pressable
        onPress={() => router.push(`/customer/food/kitchen/dish/${d.id}`)}
        accessibilityRole="button"
        accessibilityLabel={`${t("food.d.edit")}: ${d.name}`}
        style={{ flexDirection: "row", gap: spacing.md }}
      >
        <FoodImage url={d.photo_url} width={84} height={84} label={d.name} />
        <View style={{ flex: 1, gap: 4 }}>
          <AppText variant="h3">{d.name}</AppText>
          <AppText>{[rupees(d.price_paise), d.portion].filter(Boolean).join(" · ")}</AppText>
          <Pill label={t(`food.d.${d.status}`)} color={color[d.status]} />
          {d.status_note ? <AppText variant="small">{t("food.reason", { text: d.status_note })}</AppText> : null}
        </View>
      </Pressable>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <AppText>{t("food.d.available")}</AppText>
        <OnOff
          value={available.isPending ? Boolean(available.variables) : d.is_available}
          label={`${t("food.d.available")}: ${d.name}`}
          disabled={available.isPending}
          onChange={(on) => available.mutate(on)}
        />
      </View>
      <ErrorBanner message={errorText(available.error)} />
    </Card>
  );
}
