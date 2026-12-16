import { Ionicons } from "@expo/vector-icons";
import { Pressable, View } from "react-native";
import { useI18n } from "@/providers/I18nProvider";

const STARS = [1, 2, 3, 4, 5];

/** 1–5 star rating picker, the same stars as the support ticket rating. Each star is read as "3 out of 5 stars". */
export function StarRatingInput({ value, onChange }: { value: number; onChange: (stars: number) => void }) {
  const { t } = useI18n();
  return (
    <View style={{ flexDirection: "row", gap: 6 }}>
      {STARS.map((n) => (
        <Pressable
          key={n}
          onPress={() => onChange(n)}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.ratingStarsLabel", { stars: n })}
          accessibilityState={{ selected: n === value }}
        >
          <Ionicons name={n <= value ? "star" : "star-outline"} size={30} color="#F59E0B" />
        </Pressable>
      ))}
    </View>
  );
}
