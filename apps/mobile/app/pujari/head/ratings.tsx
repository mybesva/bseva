import {
  filterHeadRatingHistory,
  filterHeadRatingPujaris,
  headRatingPujariSubtitle,
  type HeadRatingPujari,
  type HeadRatingRecord,
  type HeadRatingSort,
} from "@bseva/config";
import { formatDisplayDateTime } from "@bseva/locales";
import { Ionicons } from "@expo/vector-icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, ChoiceChips, EmptyState, ErrorBanner, Field, LoadingBlock, PrimaryButton, Screen } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { showSuccessAlert } from "@/utils/actionFeedback";

const STAR_VALUES = [1, 2, 3, 4, 5] as const;
const PICKER_LIMIT = 8;

function asPujaris(data: unknown): HeadRatingPujari[] {
  const list = Array.isArray(data) ? data : ((data as { items?: unknown[] } | null)?.items ?? []);
  return (list as Record<string, unknown>[]).map((u) => ({
    id: String(u.id),
    name: String(u.name || ""),
    email: u.email ? String(u.email) : null,
    phone: u.phone ? String(u.phone) : null,
  }));
}

function Stars({ value, size, onChange }: { value: number; size: number; onChange?: (stars: number) => void }) {
  const { colors } = useAppTheme();
  const { t } = useI18n();
  return (
    <View
      style={{ flexDirection: "row", gap: onChange ? 6 : 2 }}
      accessible={!onChange}
      accessibilityLabel={onChange ? undefined : t("headRatings.starsLabel", { stars: value })}
    >
      {STAR_VALUES.map((n) => {
        const icon = <Ionicons name={n <= value ? "star" : "star-outline"} size={size} color={colors.primary} />;
        return onChange ? (
          <Pressable
            key={n}
            onPress={() => onChange(n)}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityState={{ selected: n === value }}
            accessibilityLabel={t("headRatings.starsLabel", { stars: n })}
          >
            {icon}
          </Pressable>
        ) : (
          <View key={n}>{icon}</View>
        );
      })}
    </View>
  );
}

/** Head Pujari: rate a pujari and see the ratings given so far (same API as the web Pujari Ratings page). */
export default function HeadPujariRatings() {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const qc = useQueryClient();
  const pujarisQ = useQuery({ queryKey: ["head-rating-pujaris"], queryFn: async () => asPujaris(await apiClient.headPujaris()) });
  const historyQ = useQuery({
    queryKey: ["head-ratings"],
    queryFn: async () => {
      const out = await apiClient.headRatings();
      return (Array.isArray(out) ? out : []) as HeadRatingRecord[];
    },
  });

  const [pujariSearch, setPujariSearch] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [stars, setStars] = useState(5);
  const [comments, setComments] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ pujari?: string; comments?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [historySearch, setHistorySearch] = useState("");
  const [starsFilter, setStarsFilter] = useState<number | "all">("all");
  const [sort, setSort] = useState<HeadRatingSort>("newest");

  const pujaris = pujarisQ.data || [];
  const selected = pujaris.find((p) => p.id === selectedId);
  const matches = useMemo(
    () => (pujariSearch.trim() ? filterHeadRatingPujaris(pujaris, pujariSearch).slice(0, PICKER_LIMIT) : []),
    [pujaris, pujariSearch],
  );
  const rows = historyQ.data || [];
  const history = useMemo(
    () => filterHeadRatingHistory(rows, { search: historySearch, starsFilter, sort }, pujaris),
    [rows, historySearch, starsFilter, sort, pujaris],
  );
  const nameOf = (r: HeadRatingRecord) =>
    String(r.pujari_name || "").trim() ||
    pujaris.find((p) => p.id === r.pujari_id)?.name ||
    t("headRatings.unknownPujari");

  async function submit() {
    const comment = comments.trim();
    const errs = {
      pujari: selected ? undefined : t("headRatings.pickPujari"),
      comments: comment.length >= 5 ? undefined : t("headRatings.commentRequired"),
    };
    setFieldErrors(errs);
    setError(null);
    if (errs.pujari || errs.comments || !selected) return;
    setSaving(true);
    try {
      await apiClient.submitHeadRating({ pujari_id: selected.id, stars, comments: comment });
      setSelectedId("");
      setPujariSearch("");
      setStars(5);
      setComments("");
      await qc.invalidateQueries({ queryKey: ["head-ratings"] });
      showSuccessAlert(t("headRatings.saved"));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : t("mobile.failed"));
    } finally {
      setSaving(false);
    }
  }

  const loadError = pujarisQ.error || historyQ.error;

  return (
    <Screen>
      <ScreenHeader title={t("nav.headRatings")} back />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView
          contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}
          keyboardShouldPersistTaps="handled"
          refreshControl={<PullToRefresh onRefresh={() => Promise.all([historyQ.refetch(), pujarisQ.refetch()])} />}
        >
          <ErrorBanner message={loadError instanceof Error ? loadError.message : null} />

          <Card style={{ gap: 12 }}>
            <AppText variant="h3">{t("headRatings.rateTitle")}</AppText>

            {selected ? (
              <View style={{ gap: 6 }}>
                <AppText variant="small" color={colors.mutedForeground} style={{ fontWeight: "600" }}>
                  {t("headRatings.selectPujari")}
                </AppText>
                <View style={[styles.selected, { borderColor: colors.primary, backgroundColor: colors.secondary }]}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <AppText style={{ fontWeight: "700" }}>{selected.name}</AppText>
                    {headRatingPujariSubtitle(selected) ? (
                      <AppText variant="small" color={colors.mutedForeground}>
                        {headRatingPujariSubtitle(selected)}
                      </AppText>
                    ) : null}
                  </View>
                  <Pressable
                    onPress={() => {
                      setSelectedId("");
                      setPujariSearch("");
                    }}
                    hitSlop={8}
                    accessibilityRole="button"
                  >
                    <AppText variant="small" color={colors.primary} style={{ fontWeight: "700" }}>
                      {t("headRatings.change")}
                    </AppText>
                  </Pressable>
                </View>
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                <Field
                  label={t("headRatings.selectPujari")}
                  required
                  placeholder={t("headRatings.searchPujari")}
                  value={pujariSearch}
                  onChangeText={(v) => {
                    setPujariSearch(v);
                    setFieldErrors((prev) => ({ ...prev, pujari: undefined }));
                  }}
                  autoCapitalize="none"
                  autoCorrect={false}
                  error={fieldErrors.pujari}
                />
                {pujarisQ.isLoading && pujariSearch.trim() ? <LoadingBlock /> : null}
                {!pujarisQ.isLoading && pujariSearch.trim() && matches.length === 0 ? (
                  <AppText variant="small" color={colors.mutedForeground}>
                    {t("headRatings.noPujaris")}
                  </AppText>
                ) : null}
                {matches.length > 0 ? (
                  <View style={[styles.matches, { borderColor: colors.border }]}>
                    {matches.map((p, i) => (
                      <Pressable
                        key={p.id}
                        onPress={() => setSelectedId(p.id)}
                        accessibilityRole="button"
                        style={({ pressed }) => [
                          styles.matchRow,
                          i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
                          pressed && { opacity: 0.7 },
                        ]}
                      >
                        <AppText style={{ fontWeight: "600" }}>{p.name}</AppText>
                        {headRatingPujariSubtitle(p) ? (
                          <AppText variant="small" color={colors.mutedForeground}>
                            {headRatingPujariSubtitle(p)}
                          </AppText>
                        ) : null}
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            )}

            <View style={{ gap: 6 }}>
              <AppText variant="small" color={colors.mutedForeground} style={{ fontWeight: "600" }}>
                {t("headRatings.rating")}
              </AppText>
              <Stars value={stars} size={32} onChange={setStars} />
            </View>

            <Field
              label={t("headRatings.comment")}
              required
              multiline
              placeholder={t("headRatings.commentPlaceholder")}
              value={comments}
              onChangeText={(v) => {
                setComments(v);
                setFieldErrors((prev) => ({ ...prev, comments: undefined }));
              }}
              error={fieldErrors.comments}
            />
            <ErrorBanner message={error} />
            <PrimaryButton title={t("headRatings.submit")} loading={saving} onPress={() => void submit()} />
          </Card>

          <AppText variant="h3" style={{ marginTop: 4 }}>
            {t("headRatings.history")}
          </AppText>
          <Field label={t("headRatings.searchHistory")} value={historySearch} onChangeText={setHistorySearch} autoCorrect={false} />
          <ChoiceChips
            options={[
              { id: "all", label: t("headRatings.allRatings") },
              ...[5, 4, 3, 2, 1].map((n) => ({ id: String(n), label: `${n} ★` })),
            ]}
            value={starsFilter === "all" ? "all" : String(starsFilter)}
            onChange={(v) => setStarsFilter(v === "all" ? "all" : Number(v))}
          />
          <ChoiceChips
            options={[
              { id: "newest", label: t("headRatings.newest") },
              { id: "oldest", label: t("headRatings.oldest") },
            ]}
            value={sort}
            onChange={(v) => setSort(v as HeadRatingSort)}
          />
          {historyQ.isLoading ? <LoadingBlock /> : null}
          {!historyQ.isLoading && history.length === 0 ? (
            <EmptyState
              title={rows.length === 0 ? t("headRatings.empty") : t("headRatings.noMatches")}
              subtitle={rows.length === 0 ? t("headRatings.emptyHint") : t("headRatings.noMatchesHint")}
            />
          ) : null}
          {history.map((r, i) => {
            const starCount = Number(r.stars || 0);
            return (
              <Card key={String(r.id ?? i)} style={{ gap: 6 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <AppText style={{ flex: 1, fontWeight: "700" }} numberOfLines={2}>
                    {nameOf(r)}
                  </AppText>
                  <Stars value={starCount} size={14} />
                  <AppText variant="small" style={{ fontWeight: "700" }}>
                    {starCount.toFixed(1)}
                  </AppText>
                </View>
                {r.comments ? <AppText color={colors.mutedForeground}>“{r.comments}”</AppText> : null}
                <AppText variant="small" color={colors.mutedForeground}>
                  {formatDisplayDateTime(r.created_at)}
                </AppText>
              </Card>
            );
          })}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  selected: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 10, padding: 12 },
  matches: { borderWidth: 1, borderRadius: 10, overflow: "hidden" },
  matchRow: { paddingHorizontal: 12, paddingVertical: 10, gap: 2 },
});
