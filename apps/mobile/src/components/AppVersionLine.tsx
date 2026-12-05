import * as Application from "expo-application";
import * as Clipboard from "expo-clipboard";
import { Platform, Pressable, Text } from "react-native";
import { useI18n } from "@/providers/I18nProvider";
import { useAppTheme } from "@/theme/ThemeContext";
import { showSuccessAlert } from "@/utils/actionFeedback";

/**
 * "B-Seva Pujari · Version 1.0.1 (5)" in small grey text at the bottom of the More menu. Read from the installed
 * app (iOS build number / Android versionCode), so it is always the real store build. Long-press copies it for
 * support.
 */
export function AppVersionLine() {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const name = Application.applicationName || "B-Seva";
  const version = Application.nativeApplicationVersion || "—";
  const build = Application.nativeBuildVersion;
  const label = `${name} · ${t("about.version", { version: build ? `${version} (${build})` : version })}`;
  const copyText = `${name} ${version}${build ? ` (${build})` : ""} · ${Platform.OS === "ios" ? "iOS" : "Android"} ${Platform.Version}`;
  return (
    <Pressable
      onLongPress={() => {
        void Clipboard.setStringAsync(copyText).then(() => showSuccessAlert(t("mobile.copied")));
      }}
      accessibilityRole="text"
      accessibilityLabel={label}
      style={{ paddingTop: 18, paddingBottom: 8, alignItems: "center" }}
    >
      <Text style={{ color: colors.mutedForeground, fontSize: 12, opacity: 0.6 }}>{label}</Text>
    </Pressable>
  );
}
