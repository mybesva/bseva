import { formatFoodTime, rupees, type FoodOrderBase, type FoodOrderStatus } from "@bseva/config";
import { radius, spacing } from "@bseva/tokens";
import { Ionicons } from "@expo/vector-icons";
import { useState, type ReactNode } from "react";
import { Image, Linking, Platform, Pressable, Switch, Text, View } from "react-native";
import { AppText, Card, PrimaryButton } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { apiErrorMessage } from "@/utils/userMessage";

/** Words for a failed Food request: the server's reason when it gave one. */
export function useFoodError() {
  const { t } = useI18n();
  return (e: unknown) => (e ? apiErrorMessage(t, e, "food.loadFailed") : null);
}

/** A kitchen or dish picture, with a plate in its place when there is none or it does not load. */
export function FoodImage({ url, width, height, label }: { url: string | null; width: number | "100%"; height: number; label: string }) {
  const { colors } = useAppTheme();
  const [failed, setFailed] = useState<string | null>(null);
  const box = { width, height, borderRadius: radius.md, backgroundColor: colors.secondary };
  if (!url || failed === url) {
    return (
      <View style={[box, { alignItems: "center", justifyContent: "center" }]}>
        <Ionicons name="restaurant-outline" size={Math.min(40, height * 0.4)} color={colors.gold} />
      </View>
    );
  }
  return <Image source={{ uri: apiClient.mediaUrl(url) }} accessibilityLabel={label} onError={() => setFailed(url)} style={box} />;
}

export function Pill({ label, color }: { label: string; color: string }) {
  return (
    <View style={{ backgroundColor: `${color}22`, paddingHorizontal: 9, paddingVertical: 4, borderRadius: radius.pill, alignSelf: "flex-start" }}>
      <Text style={{ color, fontSize: 12, fontWeight: "700" }}>{label}</Text>
    </View>
  );
}

export function OrderPill({ status }: { status: FoodOrderStatus }) {
  const { colors } = useAppTheme();
  const { t } = useI18n();
  const color =
    status === "cancelled" ? colors.destructive
    : status === "completed" ? colors.success
    : status === "awaiting_payment" || status === "placed" ? colors.warning
    : colors.info;
  return <Pill label={t(`food.status.${status}`)} color={color} />;
}

/** Two choices side by side, the chosen one filled. */
export function Switch2<T extends string>({ value, options, onChange }: {
  value: T;
  options: { id: T; label: string; icon?: keyof typeof Ionicons.glyphMap }[];
  onChange: (id: T) => void;
}) {
  const { colors } = useAppTheme();
  return (
    <View style={{ flexDirection: "row", backgroundColor: colors.secondary, borderRadius: radius.md, padding: 3 }}>
      {options.map((o) => {
        const on = o.id === value;
        return (
          <Pressable
            key={o.id}
            onPress={() => onChange(o.id)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            style={{
              flex: 1, minHeight: 42, borderRadius: radius.md - 2, flexDirection: "row", gap: 6, paddingHorizontal: 6,
              alignItems: "center", justifyContent: "center", backgroundColor: on ? colors.primary : "transparent",
            }}
          >
            {o.icon ? <Ionicons name={o.icon} size={17} color={on ? colors.primaryForeground : colors.foreground} /> : null}
            <Text numberOfLines={1} style={{ flexShrink: 1, color: on ? colors.primaryForeground : colors.foreground, fontWeight: "700", fontSize: 14 }}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function OnOff({ value, label, disabled, onChange }: { value: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  const { colors } = useAppTheme();
  return (
    <Switch
      value={value}
      disabled={disabled}
      onValueChange={onChange}
      accessibilityLabel={label}
      trackColor={{ true: colors.success }}
      // New iPhones draw the switch wider than the room they ask for.
      style={{ marginRight: Platform.OS === "ios" ? 12 : 0 }}
    />
  );
}

export function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  const weight = strong ? { fontWeight: "700" as const, fontSize: 17 } : undefined;
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: spacing.md }}>
      <AppText style={{ ...weight, flex: 1 }}>{label}</AppText>
      <AppText style={weight}>{value}</AppText>
    </View>
  );
}

export function Failed({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <View style={{ padding: spacing.xl, gap: spacing.md }}>
      <AppText style={{ textAlign: "center" }}>{message || t("food.loadFailed")}</AppText>
      <PrimaryButton title={t("mobile.retry")} variant="outline" onPress={onRetry} />
    </View>
  );
}

/** What was ordered and what it cost, the same for the customer and the kitchen. */
export function OrderItems({ order, children }: { order: FoodOrderBase; children?: ReactNode }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  return (
    <Card style={{ gap: spacing.sm }}>
      {order.items.map((item, i) => (
        <View key={i} style={{ flexDirection: "row", gap: spacing.md }}>
          <View style={{ flex: 1 }}>
            <AppText style={{ fontWeight: "700" }}>{`${item.quantity} × ${item.name}`}</AppText>
            {item.portion ? <AppText variant="small" color={colors.mutedForeground}>{item.portion}</AppText> : null}
          </View>
          <AppText>{rupees(item.price_paise * item.quantity)}</AppText>
        </View>
      ))}
      <View style={{ height: 1, backgroundColor: colors.border, opacity: 0.4 }} />
      {order.fulfilment === "delivery" ? (
        <Line label={t("food.deliveryFee")} value={order.delivery_fee_paise ? rupees(order.delivery_fee_paise) : t("food.free")} />
      ) : null}
      <Line label={t("food.total")} value={rupees(order.total_paise)} strong />
      {children}
    </Card>
  );
}

/** One order in a list. */
export function OrderRow({ order, title, amount, onPress }: { order: FoodOrderBase; title: string; amount: string; onPress: () => void }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button">
      <Card style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", gap: spacing.sm }}>
          <AppText variant="h3" numberOfLines={1} style={{ flex: 1 }}>{title}</AppText>
          <OrderPill status={order.status} />
        </View>
        <AppText numberOfLines={2}>{order.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</AppText>
        <View style={{ flexDirection: "row", justifyContent: "space-between", gap: spacing.sm }}>
          <AppText variant="small" color={colors.mutedForeground} style={{ flex: 1 }}>
            {`${formatFoodTime(order.scheduled_for)} · ${t(order.fulfilment === "delivery" ? "food.delivers" : "food.pickup")}`}
          </AppText>
          <AppText style={{ fontWeight: "700" }}>{amount}</AppText>
        </View>
      </Card>
    </Pressable>
  );
}

export function callPhone(phone: string) {
  void Linking.openURL(`tel:${phone.replace(/[^\d+]/g, "")}`).catch(() => undefined);
}
