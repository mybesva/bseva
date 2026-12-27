import type { KitchenStatus, MyKitchen } from "@bseva/config";
import { spacing } from "@bseva/tokens";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback } from "react";
import { ScrollView, View } from "react-native";
import { Failed, OnOff, Pill, useFoodError } from "@/components/food/parts";
import { MoreMenuRow, type MoreMenuIcon } from "@/components/MoreMenuRow";
import { PullToRefresh } from "@/components/PullToRefresh";
import { AppText, Card, ErrorBanner, LoadingBlock, PrimaryButton } from "@/components/ui";
import { useMyKitchen } from "@/hooks/useFood";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

/** Which screen fixes each thing the server says is missing. Anything not named here is in the details form. */
const PAPERS = ["document_fssai", "document_id_proof"];
const OTHER = [...PAPERS, "payout", "dishes"];

/** The seller's side of the Food tab. */
export function KitchenHome() {
  const { t } = useI18n();
  const router = useRouter();
  const client = useQueryClient();
  const errorText = useFoodError();
  const q = useMyKitchen();
  const kitchen = q.data;
  const orders = useQuery({
    queryKey: ["kitchen-orders", "open"],
    queryFn: () => apiClient.kitchenOrders("open"),
    enabled: Boolean(kitchen) && kitchen?.status !== "draft",
    refetchInterval: 60_000,
  });
  const refetch = q.refetch;
  useFocusEffect(useCallback(() => void refetch(), [refetch]));

  const save = (next: MyKitchen) => client.setQueryData(["my-kitchen"], next);
  const submit = useMutation({ mutationFn: () => apiClient.submitMyKitchen(), onSuccess: save, onError: () => void q.refetch() });

  if (q.isPending) return <LoadingBlock />;
  if (kitchen === undefined) return <Failed message={errorText(q.error)} onRetry={() => void q.refetch()} />;
  if (!kitchen) {
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg }}>
        <Card style={{ gap: spacing.lg }}>
          <AppText variant="h2">{t("food.k.startTitle")}</AppText>
          <AppText variant="bodyLg">{t("food.k.startBody")}</AppText>
          <PrimaryButton title={t("food.k.start")} onPress={() => router.push("/customer/food/kitchen/details")} />
        </Card>
      </ScrollView>
    );
  }

  const applying = kitchen.status === "draft" || kitchen.status === "rejected";
  const done = (keys: string[]) => !kitchen.missing.some((m) => keys.includes(m));
  const detailsDone = kitchen.missing.every((m) => OTHER.includes(m));
  const row = (icon: MoreMenuIcon, label: string, href: string, ok?: boolean, badge?: number) => (
    <MoreMenuRow
      icon={applying && ok ? "checkmark-circle" : icon}
      label={label}
      value={applying && ok ? t("food.k.done") : undefined}
      badge={badge}
      onPress={() => router.push(href as never)}
    />
  );
  const setup = (
    <Card style={{ padding: 0, overflow: "hidden" }}>
      {row("storefront-outline", t("food.k.details"), "/customer/food/kitchen/details", detailsDone)}
      {row("document-text-outline", t("food.k.papers"), "/customer/food/kitchen/papers", done(PAPERS))}
      {row("card-outline", t("food.k.payout"), "/customer/food/kitchen/payout", done(["payout"]))}
      {applying ? row("restaurant-outline", t("food.k.dishes"), "/customer/food/kitchen/dishes", done(["dishes"])) : null}
    </Card>
  );
  return (
    <ScrollView
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}
      refreshControl={<PullToRefresh onRefresh={() => Promise.all([q.refetch(), kitchen.status === "draft" ? null : orders.refetch()])} />}
    >
      <StatusCard kitchen={kitchen} onSaved={save} />
      {applying ? (
        <>
          {setup}
          <ErrorBanner message={errorText(submit.error)} />
          <PrimaryButton
            title={t("food.k.submit")}
            disabled={kitchen.missing.length > 0}
            loading={submit.isPending}
            onPress={() => submit.mutate()}
          />
        </>
      ) : (
        <>
          <Card style={{ padding: 0, overflow: "hidden" }}>
            {row("receipt-outline", t("food.k.orders"), "/customer/food/kitchen/orders", undefined, orders.data?.length || undefined)}
            {row("restaurant-outline", t("food.k.dishes"), "/customer/food/kitchen/dishes")}
            {row("cash-outline", t("food.k.earnings"), "/customer/food/kitchen/earnings")}
          </Card>
          {setup}
        </>
      )}
    </ScrollView>
  );
}

function StatusCard({ kitchen, onSaved }: { kitchen: MyKitchen; onSaved: (k: MyKitchen) => void }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const errorText = useFoodError();
  const open = useMutation({ mutationFn: (on: boolean) => apiClient.setKitchenOpen(on), onSuccess: onSaved });
  const color: Record<KitchenStatus, string> = {
    draft: colors.info, pending: colors.warning, approved: colors.success, rejected: colors.destructive, suspended: colors.destructive,
  };
  const hint = { draft: "food.k.draftHint", pending: "food.k.pendingHint", suspended: "food.k.support", rejected: "", approved: "" }[kitchen.status];
  const on = open.isPending ? Boolean(open.variables) : kitchen.is_open;
  return (
    <Card style={{ gap: spacing.sm }}>
      <Pill label={t(`food.k.${kitchen.status}`)} color={color[kitchen.status]} />
      <AppText variant="h2">{kitchen.name || t("food.mode.kitchen")}</AppText>
      {kitchen.status_note ? <AppText>{t("food.reason", { text: kitchen.status_note })}</AppText> : null}
      {hint ? <AppText color={colors.mutedForeground}>{t(hint)}</AppText> : null}
      {kitchen.status === "approved" ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.md }}>
          <AppText style={{ flex: 1, fontWeight: "700" }}>{t(on ? "food.k.open" : "food.k.closed")}</AppText>
          <OnOff value={on} label={t("food.k.open")} disabled={open.isPending} onChange={(next) => open.mutate(next)} />
        </View>
      ) : null}
      <ErrorBanner message={errorText(open.error)} />
    </Card>
  );
}
