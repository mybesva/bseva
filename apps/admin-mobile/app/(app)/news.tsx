import {
  EMPTY_NEWS_TEXT,
  NEWS_LANGS,
  NEWS_LANG_LABELS,
  NEWS_LIMITS,
  NEWS_WELCOME_TEXT,
  newsAge,
  newsFormError,
  newsLangsWritten,
  newsText,
  newsTextFor,
  type AdminNewsStory,
  type NewsLang,
  type NewsText,
} from "@bseva/config";
import { formatDisplayDate, formatDisplayDateTime, translate } from "@bseva/locales";
import { radius } from "@bseva/tokens";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import * as ImagePicker from "expo-image-picker";
import { useState } from "react";
import { Alert, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Switch, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { BackgroundStatusBar } from "@/components/BackgroundStatusBar";
import { NewsCard } from "@/components/news/NewsCard";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, ChoiceChips, EmptyState, ErrorBanner, Field, LoadingBlock, PrimaryButton, Screen, SuccessBanner } from "@/components/ui";
import { useAdmin } from "@/providers/AdminProvider";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

const PAGE_SIZE = 10;
type Draft = { story: AdminNewsStory | null; text: NewsText; first: boolean };
type Photo = { uri: string; name: string; type: string };

const headline = (s: NewsText) => newsTextFor(s, "en").title || NEWS_LANGS.map((l) => s[`title_${l}`]).find(Boolean) || "Untitled";
const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Please try again");

/** Language chips; a tick marks the languages already written. */
function LangChips({ value, onChange, text }: { value: NewsLang; onChange: (l: NewsLang) => void; text: NewsText }) {
  const written = newsLangsWritten(text);
  return (
    <ChoiceChips
      options={NEWS_LANGS.map((l) => ({ id: l, label: `${NEWS_LANG_LABELS[l]}${written.includes(l) ? " ✓" : ""}` }))}
      value={value}
      onChange={(v) => onChange(v as NewsLang)}
    />
  );
}

function Editor({ initial, canManage, onClose }: { initial: Draft; canManage: boolean; onClose: (done?: string) => void }) {
  const { colors } = useAppTheme();
  const { t, lang: appLang } = useI18n();
  const [story, setStory] = useState(initial.story);
  const [text, setText] = useState(initial.text);
  const [first, setFirst] = useState(initial.first);
  const [view, setView] = useState<"write" | "preview">(canManage ? "write" : "preview");
  const [lang, setLang] = useState<NewsLang>("en");
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [height, setHeight] = useState(0);
  const live = story?.status === "published";
  const imageUri = photo?.uri ?? (removeImage ? null : apiClient.mediaUrl(story?.image_url) || null);

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setError(null);
    try {
      onClose(await work());
    } catch (e: unknown) {
      setError(message(e));
      setView("write");
    } finally {
      setBusy(false);
    }
  }

  function save(publish: boolean) {
    const problem = newsFormError(text, publish || live);
    if (problem) {
      setError(problem);
      setView("write");
      return;
    }
    void run(async () => {
      // Each step's answer is kept, so trying again after a failed upload does not create a second story.
      let current = await apiClient.saveNews(story?.id ?? null, text);
      setStory(current);
      if (photo) {
        current = await apiClient.uploadNewsImage(current.id, photo);
        setPhoto(null);
      } else if (removeImage && current.image_url) {
        current = await apiClient.removeNewsImage(current.id);
      }
      setStory(current);
      setRemoveImage(false);
      if (publish) await apiClient.newsAction(current.id, "publish", { pin: first });
      else if (live && first !== current.pinned) await apiClient.newsAction(current.id, first ? "pin" : "unpin");
      return publish ? "Published" : live ? "Saved. Readers see the change within a minute or two" : "Saved as draft";
    });
  }

  async function pickPhoto() {
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.8 });
    const asset = picked.canceled ? null : picked.assets[0];
    if (!asset) return;
    setPhoto({ uri: asset.uri, name: asset.fileName || "news.jpg", type: asset.mimeType || "image/jpeg" });
    setRemoveImage(false);
  }

  function confirmDelete(s: AdminNewsStory) {
    Alert.alert("Delete this story?", `“${headline(s)}” and its photo are removed for ever.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () =>
          void run(async () => {
            await apiClient.deleteNews(s.id);
            return "Story deleted";
          }),
      },
    ]);
  }

  const shown = newsTextFor(text, lang);
  const age = story?.published_at ? newsAge(story.published_at) : { key: "news.justNow" as string, count: undefined };
  const letters = (part: "title" | "body") => `${text[`${part}_${lang}`].trim().length}/${NEWS_LIMITS[part]}`;

  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
        <BackgroundStatusBar />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 8 }}>
          <AppText variant="h3" style={{ flex: 1 }}>
            {story ? (live ? "Published News" : "Draft News") : "Write News"}
          </AppText>
          <Pressable
            onPress={() => onClose()}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}
          >
            <Ionicons name="close" size={24} color={colors.foreground} />
          </Pressable>
        </View>
        <View style={{ gap: 8, paddingHorizontal: 16, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: colors.border }}>
          {canManage ? (
            <ChoiceChips
              options={[
                { id: "write", label: "Write" },
                { id: "preview", label: "Preview" },
              ]}
              value={view}
              onChange={(v) => setView(v as "write" | "preview")}
            />
          ) : null}
          <LangChips value={lang} onChange={setLang} text={text} />
          {view === "preview" && shown.lang !== lang ? (
            <AppText variant="small" color={colors.mutedForeground}>
              Nothing written in {NEWS_LANG_LABELS[lang]}, so these readers see the {NEWS_LANG_LABELS[shown.lang]} story.
            </AppText>
          ) : null}
        </View>
        {view === "preview" ? (
          <View style={{ flex: 1 }} onLayout={(e) => setHeight(Math.floor(e.nativeEvent.layout.height))}>
            {height ? (
              <NewsCard
                title={shown.title || "Headline"}
                body={shown.body || "The story shows here as you write."}
                imageUri={imageUri}
                height={height}
                labels={{
                  time: age ? translate(appLang, age.key, { count: age.count }) : formatDisplayDate(story?.published_at),
                  position: translate(appLang, "news.position", { index: 1, total: 1 }),
                  share: t("news.share"),
                  shareHint: t("news.shareWhatsapp"),
                }}
              />
            ) : null}
          </View>
        ) : (
          <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
            <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
              <ErrorBanner message={error} />
              <Field
                label={`Headline (${NEWS_LANG_LABELS[lang]}) ${letters("title")}`}
                value={text[`title_${lang}`]}
                onChangeText={(v) => setText({ ...text, [`title_${lang}`]: v })}
              />
              <Field
                label={`Story (${NEWS_LANG_LABELS[lang]}) ${letters("body")}`}
                value={text[`body_${lang}`]}
                onChangeText={(v) => setText({ ...text, [`body_${lang}`]: v })}
                multiline
                textAlignVertical="top"
                numberOfLines={6}
                // A style given to Field replaces its own, so the box look is repeated here.
                style={{
                  minHeight: 160,
                  padding: 12,
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.input,
                  color: colors.foreground,
                  fontSize: 16,
                }}
              />
              <AppText variant="small" color={colors.mutedForeground}>
                One language is enough. Other readers see English first, then Telugu, then Hindi.
              </AppText>
              {imageUri ? <Image source={{ uri: imageUri }} resizeMode="cover" style={{ height: 160, borderRadius: 12 }} /> : null}
              <PrimaryButton title={imageUri ? "Change Photo" : "Add Photo"} variant="outline" onPress={() => void pickPhoto().catch((e) => setError(message(e)))} />
              {imageUri ? (
                <PrimaryButton
                  title="Remove Photo"
                  variant="ghost"
                  onPress={() => {
                    setPhoto(null);
                    setRemoveImage(true);
                  }}
                />
              ) : (
                <AppText variant="small" color={colors.mutedForeground}>
                  With no photo, the B-Seva logo shows.
                </AppText>
              )}
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                <AppText style={{ flex: 1 }}>Show as the first card, before all other news</AppText>
                <Switch value={first} onValueChange={setFirst} accessibilityLabel="Show as the first card" style={{ marginRight: Platform.OS === "ios" ? 12 : 0 }} />
              </View>
              {live ? (
                <>
                  <PrimaryButton title="Save Changes" loading={busy} onPress={() => save(false)} />
                  <PrimaryButton
                    title="Unpublish"
                    variant="outline"
                    disabled={busy}
                    onPress={() =>
                      void run(async () => {
                        await apiClient.newsAction(story!.id, "unpublish");
                        return "Taken down. It is a draft now";
                      })
                    }
                  />
                </>
              ) : (
                <>
                  <PrimaryButton title="Publish" loading={busy} onPress={() => save(true)} />
                  <PrimaryButton title="Save Draft" variant="outline" disabled={busy} onPress={() => save(false)} />
                </>
              )}
              {story ? <PrimaryButton title="Delete" variant="ghost" disabled={busy} onPress={() => confirmDelete(story)} /> : null}
            </ScrollView>
          </KeyboardAvoidingView>
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

export default function AdminNewsScreen() {
  const { colors } = useAppTheme();
  const { t } = useI18n();
  const { can } = useAdmin();
  const canManage = can("manage_news");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["admin-news", status, page],
    queryFn: () => apiClient.adminNews({ page, limit: PAGE_SIZE, status: status || undefined }),
    enabled: can(["view_news", "manage_news"]),
  });

  return (
    <Screen>
      <ScreenHeader title={t("admin.news")} />
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 40 }}
        refreshControl={<PullToRefresh onRefresh={() => q.refetch()} />}
      >
        <SuccessBanner message={done} />
        <ErrorBanner message={q.error ? message(q.error) : null} />
        {canManage ? <PrimaryButton title="Write News" onPress={() => setEditing({ story: null, text: EMPTY_NEWS_TEXT, first: false })} /> : null}
        {canManage && q.data && q.data.pinned_id === null ? (
          <Card style={{ gap: 8 }}>
            <AppText variant="h3">No first card yet</AppText>
            <AppText variant="small">Readers can see a B-Seva card before the news. We wrote a starting text for you.</AppText>
            <PrimaryButton title="Create First Card" variant="outline" onPress={() => setEditing({ story: null, text: NEWS_WELCOME_TEXT, first: true })} />
          </Card>
        ) : null}
        <ChoiceChips
          options={[
            { id: "", label: "All" },
            { id: "published", label: "Published" },
            { id: "draft", label: "Drafts" },
          ]}
          value={status}
          onChange={(v) => {
            setStatus(String(v));
            setPage(1);
          }}
        />
        {q.isLoading ? <LoadingBlock /> : null}
        {q.data && !q.data.items.length ? <EmptyState title="No stories here yet" /> : null}
        {q.data?.items.map((s) => {
          const uri = apiClient.mediaUrl(s.image_url);
          return (
            <Pressable
              key={s.id}
              onPress={() => setEditing({ story: s, text: newsText(s), first: s.pinned })}
              accessibilityRole="button"
              accessibilityLabel={`${canManage ? "Edit" : "View"} ${headline(s)}`}
              style={{
                flexDirection: "row",
                gap: 12,
                padding: 12,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.card,
              }}
            >
              <Image
                source={uri ? { uri } : require("../../assets/logo-mark.png")}
                resizeMode={uri ? "cover" : "contain"}
                style={{ width: 72, height: 72, borderRadius: 8, backgroundColor: "#FFF8E7" }}
              />
              <View style={{ flex: 1, gap: 2 }}>
                <AppText numberOfLines={2} style={{ fontWeight: "700" }}>
                  {headline(s)}
                </AppText>
                <AppText variant="small" color={s.status === "published" ? colors.success : colors.mutedForeground}>
                  {s.status === "published" ? `Published ${formatDisplayDateTime(s.published_at)}` : "Draft"}
                </AppText>
                <AppText variant="small" color={colors.mutedForeground}>
                  {[s.pinned ? "First card" : "", ...newsLangsWritten(newsText(s)).map((l) => NEWS_LANG_LABELS[l])].filter(Boolean).join(" · ")}
                </AppText>
              </View>
            </Pressable>
          );
        })}
        {q.data && q.data.pages > 1 ? (
          <AdminPagination page={page} pages={q.data.pages} total={q.data.total} pageSize={PAGE_SIZE} onPage={setPage} />
        ) : null}
      </ScrollView>
      <Modal visible={Boolean(editing)} animationType="slide" onRequestClose={() => setEditing(null)}>
        {editing ? (
          <Editor
            initial={editing}
            canManage={canManage}
            onClose={(result) => {
              setEditing(null);
              setDone(result ?? null);
              if (result === "Story deleted") setPage(1);
              void q.refetch();
            }}
          />
        ) : null}
      </Modal>
    </Screen>
  );
}
