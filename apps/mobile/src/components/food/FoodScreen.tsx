import { spacing } from "@bseva/tokens";
import { Ionicons } from "@expo/vector-icons";
import { Pressable, ScrollView, View } from "react-native";
import { ScreenHeader } from "@/components/ScreenHeader";
import { KitchenHome } from "@/components/food/KitchenHome";
import { KitchenList } from "@/components/food/KitchenList";
import { Switch2 } from "@/components/food/parts";
import { AppText, Card, LoadingBlock, Screen } from "@/components/ui";
import { saveFood, useFoodSaved } from "@/hooks/useFood";
import { useI18n } from "@/providers/I18nProvider";
import { useAppTheme } from "@/theme/ThemeContext";

/** The Food tab: order satvik food, or run a kitchen. One login does both. */
export function FoodScreen() {
  const { t } = useI18n();
  const saved = useFoodSaved();
  return (
    <Screen>
      <ScreenHeader title={t("food.tab")} notificationsHref="/customer/notifications" />
      {!saved ? (
        <LoadingBlock />
      ) : !saved.mode ? (
        <Choose />
      ) : (
        <>
          <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.md }}>
            <Switch2
              value={saved.mode}
              onChange={(mode) => saveFood({ mode })}
              options={[
                { id: "order", label: t("food.mode.order"), icon: "restaurant-outline" },
                { id: "kitchen", label: t("food.mode.kitchen"), icon: "storefront-outline" },
              ]}
            />
          </View>
          {saved.mode === "order" ? <KitchenList /> : <KitchenHome />}
        </>
      )}
    </Screen>
  );
}

function Choose() {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const choice = (mode: "order" | "kitchen", icon: keyof typeof Ionicons.glyphMap) => (
    <Pressable onPress={() => saveFood({ mode })} accessibilityRole="button">
      <Card style={{ flexDirection: "row", alignItems: "center", gap: spacing.lg, paddingVertical: spacing.xl }}>
        <View style={{ width: 60, height: 60, borderRadius: 30, backgroundColor: colors.secondary, alignItems: "center", justifyContent: "center" }}>
          <Ionicons name={icon} size={30} color={colors.primary} />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <AppText variant="h2">{t(`food.choose.${mode}`)}</AppText>
          <AppText color={colors.mutedForeground}>{t(`food.choose.${mode}Hint`)}</AppText>
        </View>
        <Ionicons name="chevron-forward" size={22} color={colors.primary} />
      </Card>
    </Pressable>
  );
  return (
    <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
      <View style={{ gap: 4, paddingVertical: spacing.sm }}>
        <AppText variant="h1">{t("food.choose.title")}</AppText>
        <AppText color={colors.mutedForeground}>{t("food.tagline")}</AppText>
      </View>
      {choice("order", "restaurant")}
      {choice("kitchen", "storefront")}
    </ScrollView>
  );
}
