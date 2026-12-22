import * as Clipboard from "expo-clipboard";
import { useQuery } from "@tanstack/react-query";
import { Alert, ScrollView, Share } from "react-native";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, LoadingBlock, PrimaryButton, Screen } from "@/components/ui";
import { apiClient } from "@/services/api";
import { translatedTokenLabel } from "@bseva/config";
import { useI18n } from "@/providers/I18nProvider";
import { referralShareMessage } from "@/utils/referralShare";

type ReferralRow = { name?: string; status?: string };

export default function PujariReferral() {
  const { t } = useI18n();
  const q = useQuery({
    queryKey: ["pujari-referral"],
    queryFn: () =>
      apiClient.pujariReferral() as Promise<{
        code?: string;
        referral_code?: string;
        my_referrals?: ReferralRow[];
      }>,
  });
  const code = q.data?.code || q.data?.referral_code || "";
  const referrals = q.data?.my_referrals || [];

  return (
    <Screen>
      <ScreenHeader title={t("nav.referral")} back />
      {q.isLoading ? <LoadingBlock /> : null}
      <ScrollView contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 40 }}>
        <AppText>{t("web.referral.description")}</AppText>
        <Card style={{ gap: 8 }}>
          <AppText variant="small">{t("rewards.yourCode")}</AppText>
          <AppText variant="h1">{code || "—"}</AppText>
          <AppText variant="small">{t("web.referral.rewardHint")}</AppText>
          <PrimaryButton
            title={t("rewards.copy")}
            variant="outline"
            onPress={async () => {
              if (!code) return;
              await Clipboard.setStringAsync(code);
              Alert.alert(t("rewards.copied"), code);
            }}
          />
          <PrimaryButton
            title={t("rewards.share")}
            onPress={async () => {
              if (!code) return;
              await Share.share({ message: referralShareMessage(t("mobile.referralShare", { code }), code, "pujari") });
            }}
          />
        </Card>
        <AppText variant="h3">{t("web.referral.myReferrals")}</AppText>
        {!q.isLoading && referrals.length === 0 ? <AppText>{t("web.referral.empty")}</AppText> : null}
        {referrals.map((row, index) => {
          const status = String(row.status || "");
          const statusKey = `status.${status}`;
          const shown = status ? translatedTokenLabel(t(statusKey), statusKey, status, "") : "";
          return (
            <Card key={`${row.name || "ref"}-${index}`}>
              <AppText>{row.name || "—"}</AppText>
              {shown ? <AppText variant="small">{shown}</AppText> : null}
            </Card>
          );
        })}
      </ScrollView>
    </Screen>
  );
}
