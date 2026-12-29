import { FOOD_PAPERS, type FoodPaper, type MyKitchen } from "@bseva/config";
import { spacing } from "@bseva/tokens";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FormScreen } from "@/components/food/FormScreen";
import { Failed, FoodImage, Pill, useFoodError } from "@/components/food/parts";
import { MediaPicker, type PickedMedia } from "@/components/MediaPicker";
import { AppText, Card, ErrorBanner, LoadingBlock } from "@/components/ui";
import { useMyKitchen } from "@/hooks/useFood";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

/** The kitchen's photo for customers, and the papers only the B-Seva team sees. */
export default function KitchenPapers() {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const errorText = useFoodError();
  const q = useMyKitchen();
  const k = q.data;
  return (
    <FormScreen title={t("food.k.papers")}>
      {!k ? (
        q.isPending ? <LoadingBlock /> : <Failed message={errorText(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <>
          {k.status === "approved" ? <AppText variant="small" color={colors.mutedForeground}>{t("food.f.again")}</AppText> : null}
          <Upload title={t("food.f.photo")} send={(file) => apiClient.uploadKitchenPhoto(file)}>
            {k.photo_url ? <FoodImage url={k.photo_url} width="100%" height={150} label={k.name} /> : null}
          </Upload>
          <AppText color={colors.mutedForeground}>{t("food.p.private")}</AppText>
          {FOOD_PAPERS.map((kind: FoodPaper) => (
            <Upload
              key={kind}
              title={t(`food.p.${kind}`)}
              added={k.documents.some((d) => d.document_type === kind)}
              allowFile
              send={(file) => apiClient.uploadKitchenPaper(kind, file)}
            />
          ))}
        </>
      )}
    </FormScreen>
  );
}

function Upload({ title, added, allowFile, send, children }: {
  title: string;
  added?: boolean;
  allowFile?: boolean;
  send: (file: PickedMedia) => Promise<MyKitchen>;
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const client = useQueryClient();
  const errorText = useFoodError();
  const upload = useMutation({ mutationFn: send, onSuccess: (next) => client.setQueryData(["my-kitchen"], next) });
  return (
    <Card style={{ gap: spacing.md }}>
      <AppText variant="h3">{title}</AppText>
      {added ? <Pill label={t("food.p.added")} color={colors.success} /> : null}
      {children}
      <ErrorBanner message={errorText(upload.error)} />
      {upload.isPending ? <LoadingBlock /> : <MediaPicker allowFile={allowFile} onPicked={(file) => upload.mutate(file)} />}
    </Card>
  );
}
