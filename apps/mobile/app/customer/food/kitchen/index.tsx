import { ScreenHeader } from "@/components/ScreenHeader";
import { KitchenHome } from "@/components/food/KitchenHome";
import { Screen } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";

/** Opened from a kitchen's notifications; the same view as Food > My Kitchen. */
export default function KitchenFromNotification() {
  const { t } = useI18n();
  return (
    <Screen>
      <ScreenHeader title={t("food.mode.kitchen")} back />
      <KitchenHome />
    </Screen>
  );
}
