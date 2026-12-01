import { DeleteAccountRow } from "@/components/DeleteAccountRow";
import { DobPickerField } from "@/components/DobPickerField";
import { Ionicons } from "@expo/vector-icons";
import { PUJARI_QUALS, SAMPRADAYA_OPTS, pujariMissingLabelKeys, translatedTokenLabel } from "@bseva/config";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import {
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Switch,
  View,
  type ImageSourcePropType,
} from "react-native";
import { ChangePasswordForm } from "@/components/customer/ChangePasswordForm";
import { ProfileTabBar, type ProfileTabId } from "@/components/customer/ProfileTabBar";
import { TermsScreenContent } from "@/components/TermsScreenContent";
import { MediaPicker } from "@/components/MediaPicker";
import { SignaturePad } from "@/components/SignaturePad";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, ChoiceChips, ErrorBanner, Field, LoadingBlock, PrimaryButton, Screen } from "@/components/ui";
import { useAuth } from "@/providers/AuthProvider";
import { apiClient } from "@/services/api";
import { showSuccessAlert } from "@/utils/actionFeedback";
import { useAppTheme } from "@/theme/ThemeContext";
import { useI18n } from "@/providers/I18nProvider";
import { PujariAddressContent } from "./address";

export default function PujariProfile() {
  const { colors } = useAppTheme();
  const { user } = useAuth();
  const { t } = useI18n();
  const q = useQuery({ queryKey: ["pujari-profile"], queryFn: () => apiClient.getPujariProfile() });
  const [p, setP] = useState<Record<string, unknown>>({});
  const [photo, setPhoto] = useState<ImageSourcePropType | null>(null);
  const [sign, setSign] = useState<ImageSourcePropType | null>(null);
  const [photoOk, setPhotoOk] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [signBusy, setSignBusy] = useState(false);
  const [signatureDrawing, setSignatureDrawing] = useState(false);
  const [sameWa, setSameWa] = useState(false);
  const params = useLocalSearchParams<{ tab?: string }>();
  const [activeTab, setActiveTab] = useState<ProfileTabId>("profile");

  useEffect(() => {
    if (params.tab === "address" || params.tab === "password" || params.tab === "terms") {
      setActiveTab(params.tab);
    } else if (params.tab === "profile" || !params.tab) {
      setActiveTab("profile");
    }
  }, [params.tab]);

  async function loadMedia() {
    try {
      setPhoto(await apiClient.pujariMediaUri("photo"));
      setPhotoOk(true);
    } catch {
      setPhoto(null);
    }
    try {
      setSign(await apiClient.pujariMediaUri("signature"));
    } catch {
      setSign(null);
    }
  }

  useEffect(() => {
    if (!q.data) return;
    setP(q.data);
    setSameWa(!!q.data.mobile_number && q.data.mobile_number === q.data.whatsapp_number);
    void loadMedia();
  }, [q.data]);

  useEffect(() => {
    if (q.data || !user) return;
    setP((prev) => ({
      full_name: prev.full_name || user.name,
      mobile_number: prev.mobile_number || user.phone,
      ...((user.profile as Record<string, unknown> | null) || {}),
      ...prev,
    }));
  }, [user, q.data]);

  function set(key: string, value: unknown) {
    setP((prev) => ({ ...prev, [key]: value }));
  }

  const quals = Array.isArray(p.qualifications) ? (p.qualifications as string[]) : [];
  const pct = Number(p.profile_completion_percentage || 0);
  // What still blocks verification (from the server), shown in red as soon as the profile opens.
  const missingKeys = pujariMissingLabelKeys(Array.isArray(p.missing_fields) ? (p.missing_fields as string[]) : []);

  return (
    <Screen>
      <ScreenHeader title={t("mobile.profile")} back />
      <ProfileTabBar value={activeTab} onChange={setActiveTab} />
      {activeTab === "profile" && q.isLoading ? <LoadingBlock /> : null}
      {activeTab === "profile" && !q.isLoading ? (
      <ScrollView
        scrollEnabled={!signatureDrawing}
        nestedScrollEnabled
        contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 48 }}
        keyboardShouldPersistTaps="handled"
      >
        <ErrorBanner message={error || (q.isError ? (q.error instanceof Error ? q.error.message : t("mobile.couldNotLoadProfile")) : null)} />
        {q.isError ? (
          <PrimaryButton title={t("mobile.retry")} onPress={() => void q.refetch()} />
        ) : null}
        <AppText variant="small">
          {t("mobile.verificationProgress", {
            status: translatedTokenLabel(
              t(`status.${String(p.verification_status || p.profile_status || "")}`),
              `status.${String(p.verification_status || p.profile_status || "")}`,
              String(p.verification_status || p.profile_status || ""),
            ),
            percent: pct,
          })}
        </AppText>
        {missingKeys.length ? (
          <View style={{ backgroundColor: colors.destructive + "18", borderRadius: 10, padding: 12, gap: 4 }}>
            <AppText style={{ color: colors.destructive, fontWeight: "700" }}>{t("pujari.missing.title")}</AppText>
            {missingKeys.map((key) => (
              <AppText key={key} variant="small" style={{ color: colors.destructive }}>
                • {t(key).replace(/\s*\*\s*$/, "")}
              </AppText>
            ))}
          </View>
        ) : null}
        {photo && photoOk ? (
          <Image
            source={photo}
            onError={() => setPhotoOk(false)}
            style={{ width: 96, height: 96, borderRadius: 48, backgroundColor: colors.secondary }}
          />
        ) : (
          <View
            style={{
              width: 96,
              height: 96,
              borderRadius: 48,
              backgroundColor: colors.secondary,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Ionicons name="person" size={48} color={colors.primary} />
          </View>
        )}
        <Card>
          <AppText variant="h3">{t("mobile.photo")}</AppText>
          <MediaPicker
            onPicked={async (file) => {
              await apiClient.uploadPujariAsset("photo", file);
              setPhoto(await apiClient.pujariMediaUri("photo"));
              setPhotoOk(true);
            }}
          />
        </Card>
        <Field label={t("mobile.fullName")} value={String(p.full_name || "")} onChangeText={(v) => set("full_name", v)} />
        <Field label={t("mobile.fatherName")} value={String(p.father_name || "")} onChangeText={(v) => set("father_name", v)} />
        <DobPickerField label={t("mobile.dateOfBirth")} value={String(p.date_of_birth || "")} onChange={(v) => set("date_of_birth", v)} />
        <Field label={t("mobile.mobileNumber")} value={String(p.mobile_number || "")} onChangeText={(v) => set("mobile_number", v)} keyboardType="phone-pad" />
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <AppText>{t("mobile.whatsappSame")}</AppText>
          <Switch value={sameWa} onValueChange={setSameWa} />
        </View>
        {!sameWa ? (
          <Field label={t("mobile.whatsapp")} value={String(p.whatsapp_number || "")} onChangeText={(v) => set("whatsapp_number", v)} keyboardType="phone-pad" />
        ) : null}
        <Field label={t("mobile.gotra")} value={String(p.gotra || "")} onChangeText={(v) => set("gotra", v)} />
        <Field label={t("mobile.pravara")} value={String(p.pravara || "")} onChangeText={(v) => set("pravara", v)} />
        <Field label={t("mobile.nativePlace")} value={String(p.native_place || "")} onChangeText={(v) => set("native_place", v)} />
        <Field label={t("mobile.permanentAddress")} value={String(p.permanent_address || "")} onChangeText={(v) => set("permanent_address", v)} />
        <Field label={t("mobile.presentAddress")} value={String(p.present_address || "")} onChangeText={(v) => set("present_address", v)} />
        <AppText variant="small">{t("mobile.qualifications")}</AppText>
        <ChoiceChips multiple options={PUJARI_QUALS.map((x) => ({ id: x.id, label: x.label }))} value={quals} onChange={(v) => set("qualifications", v)} />
        <Field
          label={t("mobile.qualificationYear")}
          value={String(p.qualification_year || "")}
          onChangeText={(v) => set("qualification_year", Number(v) || undefined)}
          keyboardType="number-pad"
        />
        <ChoiceChips options={SAMPRADAYA_OPTS.map((s) => ({ id: s, label: s }))} value={String(p.sampradaya || "")} onChange={(v) => set("sampradaya", v)} />
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <AppText style={{ flex: 1 }}>{t("mobile.allowWebsite")}</AppText>
          <Switch value={!!p.website_publication_consent} onValueChange={(v) => set("website_publication_consent", v)} />
        </View>
        <Card>
          <AppText variant="h3">{t("mobile.signature")}</AppText>
          <SignaturePad
            existingUri={sign}
            busy={signBusy}
            onDrawingChange={setSignatureDrawing}
            onSave={async (file) => {
              setSignBusy(true);
              try {
                await apiClient.uploadPujariAsset("signature", file);
                setSign(await apiClient.pujariMediaUri("signature"));
              } catch (e: unknown) {
                Alert.alert(t("mobile.failed"), e instanceof Error ? e.message : t("mobile.saveFailed"));
                throw e;
              } finally {
                setSignBusy(false);
              }
            }}
          />
        </Card>
        <PrimaryButton
          title={busy ? t("mobile.saving") : t("mobile.save")}
          loading={busy}
          onPress={async () => {
            setBusy(true);
            setError(null);
            try {
              await apiClient.patchPujariProfile({
                full_name: p.full_name,
                father_name: p.father_name,
                gotra: p.gotra ?? "",
                pravara: p.pravara ?? "",
                date_of_birth: String(p.date_of_birth || "").slice(0, 10) || null,
                native_place: p.native_place,
                permanent_address: p.permanent_address,
                present_address: p.present_address,
                mobile_number: p.mobile_number,
                whatsapp_number: sameWa ? p.mobile_number : p.whatsapp_number,
                qualifications: quals,
                qualification_year: p.qualification_year ? Number(p.qualification_year) : null,
                sampradaya: p.sampradaya || null,
                website_publication_consent: !!p.website_publication_consent,
              });
              await q.refetch();
              showSuccessAlert(t("mobile.profileUpdated"));
            } catch (e: unknown) {
              setError(e instanceof Error ? e.message : t("mobile.failed"));
            } finally {
              setBusy(false);
            }
          }}
        />
        <DeleteAccountRow />
      </ScrollView>
      ) : null}
      {activeTab === "address" ? <PujariAddressContent /> : null}
      {activeTab === "password" ? (
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={{ flex: 1 }}
          keyboardVerticalOffset={Platform.OS === "ios" ? 88 : 0}
        >
          <ScrollView
            contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}
            keyboardShouldPersistTaps="handled"
          >
            <ChangePasswordForm />
          </ScrollView>
        </KeyboardAvoidingView>
      ) : null}
      {activeTab === "terms" ? (
        <View style={{ flex: 1 }}>
          <TermsScreenContent />
        </View>
      ) : null}
    </Screen>
  );
}
