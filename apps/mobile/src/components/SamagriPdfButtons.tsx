import { useState } from "react";
import { Alert, View } from "react-native";
import { PrimaryButton } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { downloadSamagriPdf, shareSamagriPdf, type SamagriPdf } from "@/utils/samagriListPdf";

/** Download saves the samagri list on the phone; Share opens the phone's share sheet. */
export function SamagriPdfButtons({ pdf }: { pdf: SamagriPdf }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState<"download" | "share" | null>(null);

  async function run(action: "download" | "share") {
    setBusy(action);
    try {
      if (action === "share") {
        await shareSamagriPdf(pdf);
      } else {
        const saved = await downloadSamagriPdf(pdf);
        // "shared": no folder was picked, so the share sheet opened instead (nothing to confirm).
        if (saved.method === "saved") Alert.alert(t("mobile.samagriList"), t("mobile.samagriSaved"));
      }
    } catch {
      Alert.alert(t("mobile.samagriList"), t(action === "share" ? "web.booking.shareFailed" : "web.booking.samagriDownloadFailed"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <PrimaryButton
        title={t("web.booking.downloadSamagri")}
        variant="outline"
        loading={busy === "download"}
        disabled={busy != null}
        onPress={() => void run("download")}
      />
      <PrimaryButton title={t("mobile.share")} variant="ghost" loading={busy === "share"} disabled={busy != null} onPress={() => void run("share")} />
    </View>
  );
}
