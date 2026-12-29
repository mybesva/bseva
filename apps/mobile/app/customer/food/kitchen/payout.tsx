import type { MyKitchen } from "@bseva/config";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { FormScreen } from "@/components/food/FormScreen";
import { Failed, Switch2, useFoodError } from "@/components/food/parts";
import { AppText, ErrorBanner, Field, LoadingBlock, PrimaryButton } from "@/components/ui";
import { useMyKitchen } from "@/hooks/useFood";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";

/** Where B-Seva sends the kitchen's money: a UPI ID or a bank account. */
export default function KitchenPayoutScreen() {
  const { t } = useI18n();
  const errorText = useFoodError();
  const q = useMyKitchen();
  return (
    <FormScreen title={t("food.k.payout")}>
      {q.data ? (
        <Form kitchen={q.data} />
      ) : q.isPending ? (
        <LoadingBlock />
      ) : (
        <Failed message={errorText(q.error)} onRetry={() => void q.refetch()} />
      )}
    </FormScreen>
  );
}

function Form({ kitchen }: { kitchen: MyKitchen }) {
  const { t } = useI18n();
  const router = useRouter();
  const client = useQueryClient();
  const errorText = useFoodError();
  const [by, setBy] = useState<"upi" | "bank">(kitchen.bank_account_last4 ? "bank" : "upi");
  const [holder, setHolder] = useState(kitchen.payout_holder);
  const [upi, setUpi] = useState(kitchen.upi_id ?? "");
  const [bank, setBank] = useState(kitchen.bank_name ?? "");
  const [ifsc, setIfsc] = useState(kitchen.bank_ifsc ?? "");
  // Never sent back by the server, so it is typed again on every change.
  const [account, setAccount] = useState("");
  const save = useMutation({
    mutationFn: () =>
      apiClient.saveKitchenPayout(
        by === "upi"
          ? { holder: holder.trim(), upi_id: upi.trim() }
          : { holder: holder.trim(), bank_name: bank.trim(), bank_account_number: account.trim(), bank_ifsc: ifsc.trim().toUpperCase() },
      ),
    onSuccess: (next) => {
      client.setQueryData(["my-kitchen"], next);
      router.back();
    },
  });
  const now = kitchen.upi_id || (kitchen.bank_account_last4 ? `${kitchen.bank_name} ••••${kitchen.bank_account_last4}` : "");
  const ready = holder.trim() && (by === "upi" ? upi.trim() : bank.trim() && account.trim() && ifsc.trim());
  return (
    <>
      {now ? <AppText style={{ fontWeight: "700" }}>{t("food.pay.now", { where: now })}</AppText> : null}
      <Switch2 value={by} onChange={setBy} options={[{ id: "upi", label: t("food.pay.byUpi") }, { id: "bank", label: t("food.pay.byBank") }]} />
      <Field required label={t("food.pay.holder")} value={holder} onChangeText={setHolder} maxLength={120} />
      {by === "upi" ? (
        <Field required label={t("food.pay.upi")} value={upi} onChangeText={setUpi} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" />
      ) : (
        <>
          <Field required label={t("food.pay.bank")} value={bank} onChangeText={setBank} maxLength={120} />
          <Field required label={t("food.pay.account")} value={account} onChangeText={setAccount} keyboardType="phone-pad" maxLength={32} />
          <Field required label={t("food.pay.ifsc")} value={ifsc} onChangeText={setIfsc} autoCapitalize="characters" autoCorrect={false} maxLength={11} />
        </>
      )}
      <ErrorBanner message={errorText(save.error)} />
      <PrimaryButton title={t("common.save")} disabled={!ready} loading={save.isPending} onPress={() => save.mutate()} />
    </>
  );
}
