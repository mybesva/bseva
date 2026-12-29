import { formatFoodTime, rupees, type KitchenFoodOrder } from "@bseva/config";
import { spacing } from "@bseva/tokens";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { FormScreen } from "@/components/food/FormScreen";
import { Failed, OrderItems, OrderPill, callPhone, useFoodError } from "@/components/food/parts";
import { AppText, Card, ErrorBanner, Field, LoadingBlock, PrimaryButton } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { openMapsDirections } from "@/utils/maps";

/** One order, for the kitchen: what to cook, for whom, and the one next step. */
export default function KitchenOrderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useI18n();
  const errorText = useFoodError();
  const q = useQuery({ queryKey: ["kitchen-order", id], queryFn: () => apiClient.kitchenOrder(id), staleTime: 0 });
  return (
    <FormScreen title={q.data?.order_number ?? t("food.k.orders")}>
      {q.data ? (
        <Order order={q.data} onStale={() => void q.refetch()} />
      ) : q.error ? (
        <Failed message={errorText(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <LoadingBlock />
      )}
    </FormScreen>
  );
}

function Order({ order: o, onStale }: { order: KitchenFoodOrder; onStale: () => void }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const client = useQueryClient();
  const errorText = useFoodError();
  const [code, setCode] = useState("");
  const [refusing, setRefusing] = useState(false);
  const [reason, setReason] = useState("");
  const done = {
    onSuccess: (next: KitchenFoodOrder) => {
      client.setQueryData(["kitchen-order", o.id], next);
      void client.invalidateQueries({ queryKey: ["kitchen-orders"] });
      void client.invalidateQueries({ queryKey: ["kitchen-earnings"] });
    },
    // The customer may have cancelled in the meantime.
    onError: onStale,
  };
  const next = o.next_step;
  const step = useMutation({ mutationFn: () => apiClient.kitchenOrderStep(o.id, next!, next === "completed" ? code.trim() : undefined), ...done });
  const refuse = useMutation({ mutationFn: () => apiClient.kitchenCancelOrder(o.id, reason.trim()), ...done });
  const canRefuse = ["placed", "accepted", "preparing"].includes(o.status);
  return (
    <>
      <Card style={{ gap: spacing.sm }}>
        <OrderPill status={o.status} />
        <AppText variant="h2">{formatFoodTime(o.scheduled_for)}</AppText>
        <AppText style={{ fontWeight: "700" }}>{t(o.fulfilment === "delivery" ? "food.delivers" : "food.pickup")}</AppText>
        {o.contact_name ? <AppText>{o.contact_name}</AppText> : null}
        {o.address ? <AppText>{[o.address, o.distance_km != null ? t("food.km", { km: o.distance_km }) : ""].filter(Boolean).join(" · ")}</AppText> : null}
        {o.cancel_reason ? <AppText>{t("food.reason", { text: o.cancel_reason })}</AppText> : null}
        {o.status === "placed" && o.accept_by ? (
          <AppText color={colors.warning} style={{ fontWeight: "700" }}>{t("food.acceptBy", { time: formatFoodTime(o.accept_by) })}</AppText>
        ) : null}
      </Card>

      <OrderItems order={o}>
        <AppText color={colors.success} style={{ fontWeight: "700" }}>{t("food.youGet", { amount: rupees(o.kitchen_paise) })}</AppText>
        {o.note ? <AppText style={{ fontWeight: "700" }}>{o.note}</AppText> : null}
      </OrderItems>

      {next === "completed" ? (
        <Field label={t("food.askCode")} value={code} onChangeText={setCode} keyboardType="phone-pad" maxLength={4} style={{ fontSize: 24, letterSpacing: 8 }} />
      ) : null}
      <ErrorBanner message={errorText(step.error ?? refuse.error)} />
      {next && !refusing ? (
        <PrimaryButton
          title={t(`food.step.${next}`)}
          loading={step.isPending}
          disabled={next === "completed" && code.trim().length !== 4}
          onPress={() => step.mutate()}
        />
      ) : null}
      {o.contact_phone ? (
        <PrimaryButton title={t("food.callCustomer")} icon="call-outline" variant="outline" onPress={() => callPhone(o.contact_phone!)} />
      ) : null}
      {o.fulfilment === "delivery" && o.latitude != null && o.longitude != null ? (
        <PrimaryButton
          title={t("food.openMap")}
          icon="navigate-outline"
          variant="outline"
          onPress={() => void openMapsDirections({ destLat: o.latitude!, destLng: o.longitude! })}
        />
      ) : null}

      {canRefuse && !refusing ? <PrimaryButton title={t("food.cannotMake")} variant="ghost" onPress={() => setRefusing(true)} /> : null}
      {canRefuse && refusing ? (
        <Card style={{ gap: spacing.md }}>
          <Field label={t("food.whyCannot")} value={reason} onChangeText={setReason} maxLength={300} multiline style={{ minHeight: 70 }} />
          <AppText variant="small">{t("food.customerRefund")}</AppText>
          <PrimaryButton title={t("food.cancelOrder")} disabled={reason.trim().length < 3} loading={refuse.isPending} onPress={() => refuse.mutate()} />
          <PrimaryButton title={t("food.keepOrder")} variant="ghost" onPress={() => setRefusing(false)} />
        </Card>
      ) : null}
    </>
  );
}
