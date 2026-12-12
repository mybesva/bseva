import { PUJARI_DOC_TYPES, displayTokenLabel } from "@bseva/config";
import { TOKEN_KEY } from "@bseva/tokens";
import { useQuery } from "@tanstack/react-query";
import * as FileSystem from "expo-file-system";
import { useLocalSearchParams } from "expo-router";
import * as SecureStore from "expo-secure-store";
import * as Sharing from "expo-sharing";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { InfoRow, InfoSection, PujariInfoSections, PujariSummaryCard } from "@/components/PujariProfileDetails";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, ErrorBanner, LoadingBlock, PrimaryButton, Screen } from "@/components/ui";
import { apiClient, resolveApiBase } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

type Details = {
  public_id?: string | null;
  referral_code?: string | null;
  profile: Record<string, unknown>;
  documents: { id: string; document_type: string; status?: string | null; uploaded_at?: string | null }[];
  verification_history: { action: string; created_at: string; actor_name?: string | null }[];
};
type Svc = { name?: string };
type Offers = { verified_services?: Svc[]; pending_review_services?: Svc[] };

const docLabel = (type: string) => PUJARI_DOC_TYPES.find((d) => d.id === type)?.label || displayTokenLabel(type, "Document");
const when = (v?: string | null) =>
  v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

/** Read-only details: the same sections as the web page. There are deliberately no approve, reject or edit actions. */
export default function HeadPujariDetails() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useAppTheme();
  const [error, setError] = useState<string | null>(null);
  const details = useQuery({
    queryKey: ["head-pujari", id],
    queryFn: () => apiClient.api<Details>(`/head/pujari-directory/${id}`),
    enabled: !!id,
  });
  const offers = useQuery({
    queryKey: ["head-pujari-services", id],
    queryFn: () => apiClient.api<Offers>(`/head/pujari-directory/${id}/service-offers`),
    enabled: !!id,
  });

  async function openDocument(docId: string, type: string) {
    setError(null);
    try {
      const token = await SecureStore.getItemAsync(TOKEN_KEY);
      const target = `${FileSystem.cacheDirectory}${docId}-${type}`;
      const out = await FileSystem.downloadAsync(
        `${resolveApiBase()}/api/v1/head/pujari-directory/${id}/documents/${docId}/file`,
        target,
        { headers: token ? { Authorization: `Bearer ${token}` } : {} },
      );
      if (out.status !== 200) throw new Error("Could not open this document");
      await Sharing.shareAsync(out.uri);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not open this document");
    }
  }

  const data = details.data;
  const p = (data?.profile || {}) as Record<string, any>;
  const names = (list?: Svc[]) => (list || []).map((s) => s.name).filter(Boolean) as string[];
  const verified = names(offers.data?.verified_services);
  const pending = names(offers.data?.pending_review_services);
  return (
    <Screen>
      <ScreenHeader title="Pujari Details" back />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}>
        <ErrorBanner message={error || (details.error instanceof Error ? details.error.message : null)} />
        {details.isLoading ? <LoadingBlock /> : null}
        {data ? (
          <>
            <PujariSummaryCard
              p={p}
              publicId={data.public_id}
              photoPath={`/head/pujari-directory/${id}/photo`}
              note="Read-only view. Only Admin can verify or change a pujari. Contact Admin for any action."
            />
            <InfoSection title="Services">
              <AppText variant="small" color={colors.mutedForeground}>
                {verified.length} verified · {pending.length} pending review
              </AppText>
              <InfoRow label="Verified (used for bookings)" value={verified.length ? verified : "None verified yet"} />
              <InfoRow label="Pending Review" value={pending.length ? pending : "No new applications"} />
            </InfoSection>
            <PujariInfoSections p={p} referralCode={data.referral_code} />
            <InfoSection title="Documents">
              {data.documents.length === 0 ? <AppText color={colors.mutedForeground}>No documents uploaded yet.</AppText> : null}
              {data.documents.map((doc) => (
                <View key={doc.id} style={{ gap: 6, paddingTop: 8 }}>
                  <AppText variant="small" color={colors.mutedForeground}>
                    {docLabel(doc.document_type)}
                    {doc.status ? ` · ${displayTokenLabel(doc.status)}` : ""}
                    {doc.uploaded_at ? ` · ${when(doc.uploaded_at)}` : ""}
                  </AppText>
                  <PrimaryButton
                    variant="outline"
                    title={`View ${docLabel(doc.document_type)}`}
                    onPress={() => void openDocument(doc.id, doc.document_type)}
                  />
                </View>
              ))}
            </InfoSection>
            <InfoSection title="Final Verification">
              <InfoRow label="Status" value={p.verification_status ? displayTokenLabel(String(p.verification_status)) : null} />
              <InfoRow label="Approved Level" value={p.approved_level} />
              <InfoRow label="Rejection / Correction Reason" value={p.rejection_reason} />
              <AppText variant="h3" style={{ marginTop: 12, fontSize: 15 }}>
                Verification History
              </AppText>
              {data.verification_history.length === 0 ? <AppText color={colors.mutedForeground}>No history yet.</AppText> : null}
              {data.verification_history.map((row, i) => (
                <InfoRow key={`${row.created_at}-${i}`} label={when(row.created_at)} value={`${displayTokenLabel(row.action)} by ${row.actor_name || "System"}`} />
              ))}
            </InfoSection>
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
