import { spacing } from "@bseva/tokens";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, View } from "react-native";
import { OnOff } from "@/components/food/parts";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Screen } from "@/components/ui";
import { useAppTheme } from "@/theme/ThemeContext";

/** A scrolling form that stays above the keyboard. */
export function FormScreen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Screen>
      <ScreenHeader title={title} back />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.hero }}>
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

export function Toggle({ label, value, error, onChange }: { label: string; value: boolean; error?: boolean; onChange: (on: boolean) => void }) {
  const { colors } = useAppTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
      <AppText style={{ flex: 1 }} color={error ? colors.destructive : undefined}>{label}</AppText>
      <OnOff value={value} label={label} onChange={onChange} />
    </View>
  );
}

export function Labelled({ label, error, children }: { label: string; error?: string | null; children: ReactNode }) {
  const { colors } = useAppTheme();
  return (
    <View style={{ gap: 6 }}>
      <AppText variant="small" color={error ? colors.destructive : colors.mutedForeground} style={{ fontWeight: "600" }}>{label}</AppText>
      {children}
      {error ? <AppText variant="small" color={colors.destructive}>{error}</AppText> : null}
    </View>
  );
}
