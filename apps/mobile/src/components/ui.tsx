import { Ionicons } from "@expo/vector-icons";
import { radius, spacing, typography } from "@bseva/tokens";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Animated,
  Easing,
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type ViewStyle,
} from "react-native";
import { BrandWatermark } from "@/components/BrandWatermark";
import { useAppTheme } from "@/theme/ThemeContext";
import { useI18n } from "@/providers/I18nProvider";

export function Screen({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const { colors } = useAppTheme();
  return (
    <View style={[{ flex: 1, backgroundColor: colors.background }, style]}>
      <BrandWatermark />
      {children}
    </View>
  );
}

export function AppText({
  children,
  variant = "body",
  color,
  style,
  numberOfLines,
}: {
  children: ReactNode;
  variant?: keyof typeof typography;
  color?: string;
  style?: object;
  numberOfLines?: number;
}) {
  const { colors } = useAppTheme();
  return (
    <Text
      numberOfLines={numberOfLines}
      style={[{ color: color || colors.foreground, ...typography[variant] }, style]}
    >
      {children}
    </Text>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const { colors } = useAppTheme();
  return (
    <View
      style={[
        {
          backgroundColor: colors.card,
          borderRadius: radius.lg,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
          padding: spacing.lg,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function PrimaryButton({
  title,
  onPress,
  disabled,
  loading,
  faded,
  variant = "primary",
  icon,
}: {
  title: string;
  onPress?: () => void;
  disabled?: boolean;
  loading?: boolean;
  /** Looks inactive but can still be tapped, to say what is missing. */
  faded?: boolean;
  variant?: "primary" | "outline" | "ghost" | "navy";
  /** Optional Ionicons name shown before the title. */
  icon?: keyof typeof Ionicons.glyphMap;
}) {
  const { colors } = useAppTheme();
  const bg =
    variant === "primary"
      ? colors.primary
      : variant === "navy"
        ? colors.navy
        : "transparent";
  const fg =
    variant === "outline" || variant === "ghost" ? colors.primary : variant === "navy" ? colors.white : colors.primaryForeground;
  const border = variant === "outline" ? colors.primary : "transparent";
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: Boolean(disabled || loading), busy: Boolean(loading) }}
      style={({ pressed }) => ({
        backgroundColor: bg,
        borderRadius: radius.md,
        borderWidth: variant === "outline" ? 1.5 : 0,
        borderColor: border,
        paddingVertical: 14,
        paddingHorizontal: 16,
        minHeight: 48,
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled || loading || faded ? 0.55 : pressed ? 0.85 : 1,
      })}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {icon ? <Ionicons name={icon} size={18} color={fg} /> : null}
          <Text style={{ color: fg, fontWeight: "700", fontSize: 15 }}>{title}</Text>
        </View>
      )}
    </Pressable>
  );
}

export function Field({
  label,
  style,
  multiline,
  error,
  required,
  value,
  onChangeText,
  onBlur,
  keyboardType,
  secureTextEntry,
  ...props
}: TextInputProps & { label: string; error?: string | null; required?: boolean }) {
  const { colors } = useAppTheme();
  const { t } = useI18n();
  // Screens often turn "" into a default (Number(v) || 0). Keep an empty box, or the same number as
  // typed, until the field is left; otherwise a number box can never be cleared.
  const numeric = keyboardType === "numeric" || keyboardType === "number-pad" || keyboardType === "decimal-pad";
  const [numberDraft, setNumberDraft] = useState<string | null>(null);
  const keepDraft = numberDraft !== null && (numberDraft === "" || Number(numberDraft) === Number(value));
  // Password boxes get an eye button so people can check what they typed.
  const [revealed, setRevealed] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: colors.mutedForeground, fontWeight: "600", fontSize: 13 }}>
        {label}
        {required ? <Text style={{ color: colors.destructive }}> *</Text> : null}
      </Text>
      <View style={{ justifyContent: "center" }}>
        <TextInput
          placeholderTextColor={colors.mutedForeground}
          accessibilityLabel={label}
          multiline={multiline}
          textAlignVertical={multiline ? "top" : "center"}
          style={[
            {
              backgroundColor: colors.input,
              borderRadius: radius.md,
              borderWidth: 1,
              borderColor: error ? colors.destructive : colors.border,
              paddingHorizontal: 12,
              paddingVertical: 12,
              minHeight: multiline ? 128 : 48,
              color: colors.foreground,
              fontSize: 16,
            },
            secureTextEntry ? { paddingRight: 48 } : null,
            style,
          ]}
          {...props}
          secureTextEntry={secureTextEntry && !revealed}
          keyboardType={keyboardType}
          value={numeric && keepDraft ? (numberDraft as string) : value}
          onChangeText={(text) => {
            if (numeric) setNumberDraft(text);
            onChangeText?.(text);
          }}
          onBlur={(e) => {
            setNumberDraft(null);
            onBlur?.(e);
          }}
        />
        {secureTextEntry ? (
          <Pressable
            onPress={() => setRevealed((r) => !r)}
            accessibilityRole="button"
            accessibilityLabel={revealed ? t("cl.hidePassword") : t("cl.showPassword")}
            hitSlop={8}
            style={{ position: "absolute", right: 4, width: 40, height: 40, alignItems: "center", justifyContent: "center" }}
          >
            <Ionicons name={revealed ? "eye-off-outline" : "eye-outline"} size={22} color={colors.mutedForeground} />
          </Pressable>
        ) : null}
      </View>
      {error ? <Text style={{ color: colors.destructive, fontSize: 13 }}>{error}</Text> : null}
    </View>
  );
}

export function ChoiceChips({
  options,
  value,
  onChange,
  multiple,
}: {
  options: { id: string; label: string }[];
  value: string | string[];
  onChange: (next: string | string[]) => void;
  multiple?: boolean;
}) {
  const { colors } = useAppTheme();
  const selected =
    Array.isArray(value) ? new Set(value) : typeof value === "string" ? new Set([value]) : new Set();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {options.map((opt) => {
        const on = selected.has(opt.id);
        return (
          <Pressable
            key={opt.id}
            onPress={() => {
              if (multiple) {
                const next = new Set(selected);
                if (next.has(opt.id)) next.delete(opt.id);
                else next.add(opt.id);
                onChange(Array.from(next));
              } else {
                onChange(opt.id);
              }
            }}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 999,
              backgroundColor: on ? colors.primary : colors.secondary,
            }}
          >
            <Text style={{ color: on ? colors.primaryForeground : colors.foreground, fontWeight: "600", fontSize: 13 }}>
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * "Happening now" indicator, as live-tracking apps show it: a solid dot with a ring that ripples out and fades,
 * on a loop. Uses the native driver, so it costs nothing on the JS thread.
 */
function LiveDot({ color }: { color: string }) {
  const ripple = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(ripple, { toValue: 1, duration: 1400, easing: Easing.out(Easing.ease), useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [ripple]);
  return (
    <View style={{ width: 8, height: 8, alignItems: "center", justifyContent: "center" }}>
      <Animated.View
        style={{
          position: "absolute",
          width: 8,
          height: 8,
          borderRadius: 4,
          backgroundColor: color,
          opacity: ripple.interpolate({ inputRange: [0, 1], outputRange: [0.6, 0] }),
          transform: [{ scale: ripple.interpolate({ inputRange: [0, 1], outputRange: [1, 2.6] }) }],
        }}
      />
      <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: color }} />
    </View>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const { colors, theme } = useAppTheme();
  const { t } = useI18n();
  const normalized = status.trim().toLowerCase().replace(/[\s-]+/g, "_");
  // A puja happening right now: a clear blue with a dot, not the slate "info" colour that read as grey.
  const live = normalized === "in_progress";
  const liveBlue = theme === "dark" ? "#60A5FA" : "#2563EB";
  const map: Record<string, string> = {
    confirmed: colors.success,
    completed: colors.mutedForeground,
    pending: colors.warning,
    pending_acceptance: colors.warning,
    correction_required: colors.warning,
    under_review: colors.info,
    in_progress: liveBlue,
    cancelled: colors.destructive,
    rejected: colors.destructive,
    // A booking whose time is over: an expired request (pujari), or "Date passed" for the customer.
    expired: colors.destructive,
    date_passed: colors.warning,
  };
  const color = map[normalized] || colors.mutedForeground;
  const key = normalized === "confirmed" ? "web.booking.confirmed" : `status.${normalized}`;
  const translated = t(key);
  return (
    <View
      style={{
        backgroundColor: color + (live ? "26" : "22"),
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: radius.pill,
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        borderWidth: live ? 1 : 0,
        borderColor: color + "55",
      }}
    >
      {live ? <LiveDot color={color} /> : null}
      <Text style={{ color, fontSize: 11, fontWeight: "700", textTransform: "uppercase" }}>
        {translated === key ? t("status.unknown") : translated}
      </Text>
    </View>
  );
}

export function EmptyState({ title, subtitle }: { title: string; subtitle?: string }) {
  const { colors } = useAppTheme();
  return (
    <View style={{ paddingVertical: 40, alignItems: "center", gap: 8 }}>
      <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 16 }}>{title}</Text>
      {subtitle ? <Text style={{ color: colors.mutedForeground, textAlign: "center" }}>{subtitle}</Text> : null}
    </View>
  );
}

export function ErrorBanner({ message }: { message: string | null }) {
  const { colors } = useAppTheme();
  if (!message) return null;
  return (
    <View style={{ backgroundColor: colors.destructive + "18", padding: 12, borderRadius: radius.md }}>
      <Text style={{ color: colors.destructive }}>{message}</Text>
    </View>
  );
}

export function LoadingBlock() {
  const { colors } = useAppTheme();
  return (
    <View style={{ padding: 32, alignItems: "center" }}>
      <ActivityIndicator color={colors.primary} />
    </View>
  );
}
