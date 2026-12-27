import { sectionsDraft, toggleSectionAdmin, type SectionsDraft, type SectionsOverview } from "@bseva/config";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ScrollView, Switch, View } from "react-native";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, ErrorBanner, Field, LoadingBlock, PrimaryButton, Screen, SuccessBanner } from "@/components/ui";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

const WHO = {
  news: "Customers and pujaris in the app, and everyone on the website",
  food: "Customers in the app",
};
const KEY = ["admin-sections"];

function Row({ label, note, value, disabled, onChange }: { label: string; note?: string; value: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  const { colors } = useAppTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
      <View style={{ flex: 1 }}>
        <AppText style={{ fontWeight: "600" }}>{label}</AppText>
        {note ? <AppText variant="small" color={colors.mutedForeground}>{note}</AppText> : null}
      </View>
      <Switch accessibilityLabel={label} value={value} disabled={disabled} onValueChange={onChange} trackColor={{ true: colors.success }} />
    </View>
  );
}

function Editor({ data }: { data: SectionsOverview }) {
  const { colors } = useAppTheme();
  const client = useQueryClient();
  const [draft, setDraft] = useState<SectionsDraft>(() => sectionsDraft(data));
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const changed = JSON.stringify(draft) !== JSON.stringify(sectionsDraft(data));
  const edit = (next: SectionsDraft) => {
    setDraft(next);
    setDone(null);
  };

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const next = await apiClient.saveAdminSections(draft, code);
      client.setQueryData(KEY, next);
      setDraft(sectionsDraft(next));
      setDone("Saved");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not save. Please try again");
    } finally {
      setCode("");
      setBusy(false);
    }
  }

  return (
    <>
      <AppText color={colors.mutedForeground}>Show or hide News and Food, and choose which Super Admins can open them. Only you can see this page.</AppText>
      {data.sections.map(({ key, label }) => (
        <Card key={key} style={{ gap: 10 }}>
          <AppText variant="h3">{label}: {draft[key].live ? "Live" : "Hidden"}</AppText>
          <Row
            label="Live for users"
            note={WHO[key]}
            value={draft[key].live}
            onChange={(live) => edit({ ...draft, [key]: { ...draft[key], live } })}
          />
          {key === "food" && draft.food.live && !data.food_commission_set ? (
            <AppText color={colors.destructive}>Set the commission on the Food page too. Until then customers cannot order.</AppText>
          ) : null}
          <AppText variant="small" color={colors.mutedForeground}>Super Admins who can open {label}</AppText>
          {data.admins.map((a) => (
            <Row
              key={a.id}
              label={a.is_owner ? `${a.name} (you)` : a.name}
              note={a.email}
              disabled={a.is_owner}
              value={a.is_owner || draft[key].admins.includes(a.id)}
              onChange={() => edit(toggleSectionAdmin(draft, key, a.id))}
            />
          ))}
        </Card>
      ))}
      <Card style={{ gap: 10 }}>
        {data.authenticator_ready ? (
          <>
            <Field
              label="6-digit code from your authenticator app"
              value={code}
              onChangeText={(v) => setCode(v.replace(/\D/g, "").slice(0, 6))}
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              maxLength={6}
            />
            <AppText variant="small">{changed ? "You have changes that are not saved yet." : "Change something above, then enter the code to save it."} Each code works once.</AppText>
            <ErrorBanner message={error} />
            <SuccessBanner message={done} />
            <PrimaryButton title="Save Changes" loading={busy} disabled={!changed || code.length !== 6} onPress={() => void save()} />
          </>
        ) : (
          <AppText>Set up your authenticator app first: sign out, then sign in again. Nothing can be changed here without it.</AppText>
        )}
      </Card>
    </>
  );
}

export default function SectionsScreen() {
  const q = useQuery({ queryKey: KEY, queryFn: () => apiClient.adminSections(), staleTime: 0, gcTime: 0 });
  return (
    <Screen>
      <ScreenHeader title="News & Food Access" back />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        {q.isLoading ? <LoadingBlock /> : null}
        <ErrorBanner message={q.error ? (q.error instanceof Error ? q.error.message : "Could not load. Please try again") : null} />
        {q.data ? <Editor data={q.data} /> : null}
      </ScrollView>
    </Screen>
  );
}
