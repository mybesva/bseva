import { formatFoodTime, rupees, type CustomerFoodOrder, type FoodOrderStatus } from "@bseva/config";
import { spacing } from "@bseva/tokens";
import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ScrollView, View } from "react-native";
import { Failed, OrderItems, OrderPill, callPhone, useFoodError } from "@/components/food/parts";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, ErrorBanner, LoadingBlock, PrimaryButton, Screen } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { openChargeCheckout } from "@/services/onlinePayment";
import { useAppTheme } from "@/theme/ThemeContext";
import { confirmDestructiveAction } from "@/utils/actionFeedback";
import { openMapsDirections } from "@/utils/maps";

const CLOSED: FoodOrderStatus[] = ["completed", "cancelled"];

/** The customer's own food order: where it is, the handover code, cancel and refund. */
export default function FoodOrder() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useI18n();
  const router = useRouter();
  const client = useQueryClient();
  const errorText = useFoodError();
  const q = useQuery({
    queryKey: ["food-order", id],
    queryFn: () => apiClient.foodOrder(id),
    staleTime: 0,
    refetchInterval: (query) => (query.state.data && CLOSED.includes(query.state.data.status) ? false : 30_000),
  });
  const pay = useMutation({
    mutationFn: () => apiClient.payFoodOrder(id),
    onSuccess: async ({ checkout }) => {
      router.replace(`/customer/payment/charge/${checkout.payment_id}`);
      await openChargeCheckout(checkout).catch(() => undefined);
    },
    onError: () => void q.refetch(),
  });
  const cancel = useMutation({
    mutationFn: () => apiClient.cancelFoodOrder(id),
    onSuccess: (order) => {
      client.setQueryData(["food-order", id], order);
      void client.invalidateQueries({ queryKey: ["food-orders"] });
    },
    onError: () => void q.refetch(),
  });
  const o = q.data;
  return (
    <Screen>
      <ScreenHeader title={o?.order_number ?? t("food.yourOrder")} back />
      {!o ? (
        q.error ? <Failed message={errorText(q.error)} onRetry={() => void q.refetch()} /> : <LoadingBlock />
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
          refreshControl={<PullToRefresh onRefresh={() => q.refetch()} />}
        >
          <ErrorBanner message={errorText(cancel.error ?? pay.error)} />
          <Card style={{ gap: spacing.sm }}>
            <OrderPill status={o.status} />
            <AppText variant="h2">{o.kitchen_name}</AppText>
            <AppText>{`${t(o.fulfilment === "delivery" ? "food.delivers" : "food.pickup")} · ${formatFoodTime(o.scheduled_for)}`}</AppText>
            {o.address ? <AppText variant="small">{o.address}</AppText> : null}
            {o.kitchen_address ? <AppText variant="small">{o.kitchen_address}</AppText> : null}
            {o.cancel_reason ? <AppText>{t("food.reason", { text: o.cancel_reason })}</AppText> : null}
            <Refund order={o} />
          </Card>

          {o.handover_code ? <HandoverCode code={o.handover_code} /> : null}
          {o.status === "awaiting_payment" ? (
            <PrimaryButton title={t("food.pay", { amount: rupees(o.total_paise) })} loading={pay.isPending} onPress={() => pay.mutate()} />
          ) : null}
          {o.kitchen_phone ? (
            <PrimaryButton title={t("food.callKitchen")} icon="call-outline" variant="outline" onPress={() => callPhone(o.kitchen_phone!)} />
          ) : null}
          {o.kitchen_latitude != null && o.kitchen_longitude != null ? (
            <PrimaryButton
              title={t("food.openMap")}
              icon="navigate-outline"
              variant="outline"
              onPress={() => void openMapsDirections({ destLat: o.kitchen_latitude!, destLng: o.kitchen_longitude! })}
            />
          ) : null}

          <OrderItems order={o}>{o.note ? <AppText variant="small">{o.note}</AppText> : null}</OrderItems>
          <Steps order={o} />
          {o.can_cancel ? (
            <PrimaryButton
              title={t("food.cancelOrder")}
              variant="ghost"
              loading={cancel.isPending}
              onPress={() =>
                confirmDestructiveAction(t("food.cancelOrder"), t("food.cancelAsk"), t("food.cancelOrder"), () => cancel.mutate(), t("food.keepOrder"))
              }
            />
          ) : null}
        </ScrollView>
      )}
    </Screen>
  );
}

function Refund({ order }: { order: CustomerFoodOrder }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  if (order.status !== "cancelled" || !order.refund_status) return null;
  const done = order.payment_status === "refunded";
  return (
    <AppText color={done ? colors.success : colors.info} style={{ fontWeight: "700" }}>
      {t(done ? "food.refundDone" : "food.refundOnWay", { amount: rupees(order.total_paise) })}
    </AppText>
  );
}

function HandoverCode({ code }: { code: string }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  return (
    <Card style={{ alignItems: "center", gap: 4, borderColor: colors.primary, borderWidth: 2 }}>
      <AppText>{t("food.code")}</AppText>
      <AppText variant="display" style={{ letterSpacing: 10 }}>{code}</AppText>
      <AppText variant="small" style={{ textAlign: "center" }}>{t("food.codeHint")}</AppText>
    </Card>
  );
}

function Steps({ order }: { order: CustomerFoodOrder }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const steps = order.events.filter((e) => e.status !== "awaiting_payment");
  if (!steps.length) return null;
  return (
    <Card style={{ gap: spacing.md }}>
      {steps.map((e, i) => (
        <View key={`${e.status}-${i}`} style={{ flexDirection: "row", gap: spacing.md, alignItems: "center" }}>
          <Ionicons
            name={e.status === "cancelled" ? "close-circle" : "checkmark-circle"}
            size={22}
            color={e.status === "cancelled" ? colors.destructive : colors.success}
          />
          <AppText style={{ flex: 1 }}>{t(`food.status.${e.status}`)}</AppText>
          <AppText variant="small" color={colors.mutedForeground}>{formatFoodTime(e.created_at)}</AppText>
        </View>
      ))}
    </Card>
  );
}
