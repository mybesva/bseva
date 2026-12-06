import Constants from "expo-constants";
import { Platform, Text, View } from "react-native";
import { useI18n } from "@/providers/I18nProvider";
import { useAppTheme } from "@/theme/ThemeContext";

/**
 * "B-Seva Admin · Version 1.0.0 (2)" in small grey text at the bottom of the More menu. The build number is the
 * iOS buildNumber or Android versionCode the app was built with.
 */
export function AppVersionLine() {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const cfg = Constants.expoConfig;
  const name = cfg?.name || "B-Seva Admin";
  const version = cfg?.version || "—";
  const build = Platform.OS === "ios" ? cfg?.ios?.buildNumber : cfg?.android?.versionCode;
  const full = build != null && build !== "" ? `${version} (${build})` : version;
  const label = `${name} · ${t("about.version").replace("{{version}}", full)}`;
  return (
    <View style={{ paddingTop: 18, paddingBottom: 8, alignItems: "center" }} accessible accessibilityLabel={label}>
      <Text style={{ color: colors.mutedForeground, fontSize: 12, opacity: 0.6 }}>{label}</Text>
    </View>
  );
}
