import {
  FOOD_CATEGORIES,
  cartTotals,
  foodTimeProblem,
  formatSlotTime,
  rupees,
  type FoodCart,
  type KitchenMenu,
  type MenuDish,
} from "@bseva/config";
import { radius, spacing } from "@bseva/tokens";
import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { BackHandler, KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { DateCalendar } from "@/components/DateCalendar";
import { AddressPicker } from "@/components/food/AddressPicker";
import { useKitchenLine } from "@/components/food/KitchenList";
import { Failed, FoodImage, Line, Switch2, useFoodError } from "@/components/food/parts";
import { ScreenHeader } from "@/components/ScreenHeader";
import { TimePicker } from "@/components/TimePicker";
import { AppText, Card, ErrorBanner, Field, LoadingBlock, PrimaryButton, Screen } from "@/components/ui";
import { useFoodAddress } from "@/hooks/useFood";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { openChargeCheckout } from "@/services/onlinePayment";
import { useAppTheme } from "@/theme/ThemeContext";

const MAX_QUANTITY = 500;

/** A kitchen's menu, then the order: how, when and pay. */
export default function FoodMenu() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const errorText = useFoodError();
  const { address, ready } = useFoodAddress();
  const [cart, setCart] = useState<FoodCart>({});
  const [ordering, setOrdering] = useState(false);
  const q = useQuery({
    queryKey: ["food-menu", id, address?.id ?? null],
    queryFn: () => apiClient.foodMenu(id, address?.id),
    staleTime: 0,
    enabled: ready && Boolean(id),
    placeholderData: (previous) => previous,
  });

  // Android's back button goes from the order back to the menu, as the arrow does.
  useEffect(() => {
    if (!ordering) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      setOrdering(false);
      return true;
    });
    return () => back.remove();
  }, [ordering]);

  const menu = q.data;
  if (!menu) {
    return (
      <Screen>
        <ScreenHeader title="" back />
        {q.error ? <Failed message={errorText(q.error)} onRetry={() => void q.refetch()} /> : <LoadingBlock />}
      </Screen>
    );
  }
  return ordering ? (
    <Checkout menu={menu} cart={cart} onBack={() => setOrdering(false)} />
  ) : (
    <Menu
      menu={menu}
      cart={cart}
      onChange={(dish, quantity) => setCart((c) => ({ ...c, [dish.id]: Math.max(0, Math.min(MAX_QUANTITY, quantity)) }))}
      onContinue={() => setOrdering(true)}
    />
  );
}

function Footer({ children }: { children: React.ReactNode }) {
  const { colors } = useAppTheme();
  return (
    <SafeAreaView edges={["bottom"]} style={{ backgroundColor: colors.card, borderTopWidth: 1, borderTopColor: colors.border }}>
      <View style={{ padding: spacing.md, gap: spacing.sm }}>{children}</View>
    </SafeAreaView>
  );
}

function Menu({ menu, cart, onChange, onContinue }: {
  menu: KitchenMenu;
  cart: FoodCart;
  onChange: (dish: MenuDish, quantity: number) => void;
  onContinue: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const line = useKitchenLine();
  const totals = cartTotals(menu.dishes, cart, 0);
  const tooSmall = totals.items < menu.min_order_paise;
  return (
    <Screen>
      <ScreenHeader title={menu.name} back />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}>
        {menu.photo_url ? <FoodImage url={menu.photo_url} width="100%" height={170} label={menu.name} /> : null}
        <View style={{ gap: 3 }}>
          <AppText variant="h2">{menu.name}</AppText>
          <AppText color={colors.mutedForeground}>{line(menu)}</AppText>
          {menu.about ? <AppText>{menu.about}</AppText> : null}
          <AppText variant="small" color={colors.mutedForeground}>{t("food.notice", { hours: menu.notice_hours })}</AppText>
          {menu.min_order_paise ? (
            <AppText variant="small" color={colors.mutedForeground}>{t("food.minOrder", { price: rupees(menu.min_order_paise) })}</AppText>
          ) : null}
          <AppText variant="small" color={colors.mutedForeground}>{t("food.fssai", { number: menu.fssai_number })}</AppText>
        </View>
        {menu.ordering_open ? null : (
          <Card style={{ backgroundColor: colors.secondary }}>
            <AppText style={{ fontWeight: "700" }}>{t("food.notOpen")}</AppText>
          </Card>
        )}
        {FOOD_CATEGORIES.map((category) => {
          const dishes = menu.dishes.filter((d) => d.category === category);
          if (!dishes.length) return null;
          return (
            <View key={category} style={{ gap: spacing.sm }}>
              <AppText variant="h3" color={colors.primary}>{t(`food.cat.${category}`)}</AppText>
              {dishes.map((d) => (
                <Card key={d.id} style={{ flexDirection: "row", gap: spacing.md, padding: spacing.md }}>
                  <View style={{ flex: 1, gap: 3 }}>
                    <AppText variant="h3">{d.name}</AppText>
                    <AppText style={{ fontWeight: "700" }}>{[rupees(d.price_paise), d.portion].filter(Boolean).join(" · ")}</AppText>
                    {d.description ? <AppText variant="small">{d.description}</AppText> : null}
                    {d.ingredients ? (
                      <AppText variant="small" color={colors.mutedForeground}>{t("food.madeOf", { list: d.ingredients })}</AppText>
                    ) : null}
                  </View>
                  <View style={{ width: 112, gap: spacing.sm }}>
                    <FoodImage url={d.photo_url} width={112} height={84} label={d.name} />
                    {menu.ordering_open ? <Quantity value={cart[d.id] ?? 0} name={d.name} onChange={(n) => onChange(d, n)} /> : null}
                  </View>
                </Card>
              ))}
            </View>
          );
        })}
      </ScrollView>
      {totals.count ? (
        <Footer>
          <Line label={t("food.items", { count: totals.count })} value={rupees(totals.items)} strong />
          {tooSmall ? <AppText variant="small" color={colors.destructive}>{t("food.minOrder", { price: rupees(menu.min_order_paise) })}</AppText> : null}
          <PrimaryButton title={t("food.continue")} disabled={tooSmall} onPress={onContinue} />
        </Footer>
      ) : null}
    </Screen>
  );
}

function Quantity({ value, name, onChange }: { value: number; name: string; onChange: (n: number) => void }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const box = { borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.primary, height: 40 } as const;
  if (!value) {
    return (
      <Pressable
        onPress={() => onChange(1)}
        accessibilityRole="button"
        accessibilityLabel={`${t("food.add")} ${name}`}
        style={{ ...box, alignItems: "center", justifyContent: "center" }}
      >
        <AppText color={colors.primary} style={{ fontWeight: "700" }}>{t("food.add")}</AppText>
      </Pressable>
    );
  }
  const step = (by: number, icon: "add" | "remove", label: string) => (
    <Pressable
      onPress={() => onChange(value + by)}
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${name}`}
      style={{ width: 38, alignItems: "center", justifyContent: "center" }}
    >
      <Ionicons name={icon} size={22} color={colors.primaryForeground} />
    </Pressable>
  );
  return (
    <View style={{ ...box, flexDirection: "row", backgroundColor: colors.primary, justifyContent: "space-between" }}>
      {step(-1, "remove", t("food.less"))}
      <AppText color={colors.primaryForeground} style={{ alignSelf: "center", fontWeight: "700" }}>{String(value)}</AppText>
      {step(1, "add", t("food.more"))}
    </View>
  );
}

function Checkout({ menu, cart, onBack }: { menu: KitchenMenu; cart: FoodCart; onBack: () => void }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const router = useRouter();
  const client = useQueryClient();
  const errorText = useFoodError();
  const { address } = useFoodAddress();
  const [picked, setPicked] = useState<"delivery" | "pickup" | null>(null);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  // The same tap sent twice must not make two orders; a changed order needs a new key.
  const key = useRef({ body: "", value: "" });

  const both = menu.delivers && menu.pickup;
  const fulfilment = both ? picked ?? (menu.can_deliver ? "delivery" : "pickup") : menu.delivers ? "delivery" : "pickup";
  const totals = cartTotals(menu.dishes, cart, fulfilment === "delivery" ? menu.delivery_fee_paise : 0);
  const hours = { from: formatSlotTime(menu.opens_at), to: formatSlotTime(menu.closes_at), hours: menu.notice_hours };

  const pay = useMutation({
    mutationFn: () => {
      const order = {
        kitchen_id: menu.id,
        items: totals.lines.map((l) => ({ dish_id: l.dish.id, quantity: l.quantity })),
        fulfilment,
        address_id: fulfilment === "delivery" ? address?.id : null,
        date,
        time,
        note: note.trim(),
        expected_total_paise: totals.total,
      } as const;
      const body = JSON.stringify(order);
      if (key.current.body !== body) {
        key.current = { body, value: `food-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}` };
      }
      return apiClient.placeFoodOrder({ ...order, idempotency_key: key.current.value });
    },
    onSuccess: async ({ checkout }) => {
      void client.invalidateQueries({ queryKey: ["food-orders"] });
      router.replace(`/customer/payment/charge/${checkout.payment_id}`);
      // The payment screen offers to open it again.
      await openChargeCheckout(checkout).catch(() => undefined);
    },
    // A price or dish may have changed while the customer was choosing.
    onError: () => void client.invalidateQueries({ queryKey: ["food-menu", menu.id] }),
  });

  function submit() {
    const wrongTime = foodTimeProblem(menu, date, time);
    const message =
      fulfilment === "delivery" && !address ? t("food.chooseAddress")
      : fulfilment === "delivery" && !menu.can_deliver ? t("food.err.noDelivery")
      : wrongTime ? t(`food.err.${wrongTime}`, hours)
      : null;
    setProblem(message);
    if (!message) pay.mutate();
  }

  return (
    <Screen>
      <ScreenHeader title={t("food.yourOrder")} back onBack={onBack} />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxl }}>
          <Card style={{ gap: spacing.sm }}>
            <AppText variant="h3">{menu.name}</AppText>
            {totals.lines.map((l) => (
              <Line key={l.dish.id} label={`${l.quantity} × ${l.dish.name}`} value={rupees(l.dish.price_paise * l.quantity)} />
            ))}
          </Card>

          <View style={{ gap: spacing.sm }}>
            <AppText variant="h3">{t("food.how")}</AppText>
            {both ? (
              <Switch2
                value={fulfilment}
                onChange={setPicked}
                options={[
                  { id: "delivery", label: t("food.delivers"), icon: "bicycle-outline" },
                  { id: "pickup", label: t("food.pickup"), icon: "walk-outline" },
                ]}
              />
            ) : (
              <AppText>{t(fulfilment === "delivery" ? "food.delivers" : "food.pickup")}</AppText>
            )}
            {fulfilment === "delivery" ? (
              <>
                <AddressPicker />
                {address && !menu.can_deliver ? <ErrorBanner message={t("food.err.noDelivery")} /> : null}
              </>
            ) : null}
          </View>

          <View style={{ gap: spacing.sm }}>
            <AppText variant="h3">{t("food.day")}</AppText>
            <Card style={{ padding: spacing.md }}>
              <DateCalendar value={date} onChange={(d) => { setDate(d); setProblem(null); }} leadHours={menu.notice_hours} showSelectedFooter={false} />
            </Card>
          </View>
          <View style={{ gap: spacing.sm }}>
            <AppText variant="h3">{t("food.time")}</AppText>
            <TimePicker title={t("food.time")} value={time} onChange={(v) => { setTime(v); setProblem(null); }} />
            <AppText variant="small" color={colors.mutedForeground}>{t("food.hours", hours)}</AppText>
          </View>
          <Field label={t("food.note")} value={note} onChangeText={setNote} maxLength={300} multiline style={{ minHeight: 80 }} />

          <Card style={{ gap: spacing.sm }}>
            <Line label={t("food.foodPrice")} value={rupees(totals.items)} />
            {fulfilment === "delivery" ? (
              <Line label={t("food.deliveryFee")} value={menu.delivery_fee_paise ? rupees(menu.delivery_fee_paise) : t("food.free")} />
            ) : null}
            <Line label={t("food.total")} value={rupees(totals.total)} strong />
          </Card>
          <AppText variant="small" color={colors.mutedForeground}>{t("food.refundRule")}</AppText>
        </ScrollView>
      </KeyboardAvoidingView>
      <Footer>
        <ErrorBanner message={problem ?? errorText(pay.error)} />
        <PrimaryButton title={t("food.pay", { amount: rupees(totals.total) })} loading={pay.isPending} disabled={!totals.count} onPress={submit} />
      </Footer>
    </Screen>
  );
}
