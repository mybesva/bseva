import {
  NEWS_LANGS,
  NEWS_LANG_LABELS,
  NEWS_PAGE_SIZE,
  NEWS_READ_AFTER_MS,
  newsBadge,
  newsPosition,
  newsShareText,
  newsWhatsappUrl,
  type NewsStory,
} from "@bseva/config";
import { Ionicons } from "@expo/vector-icons";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Linking, Modal, Pressable, Share, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { NewsCard } from "@/components/news/NewsCard";
import { PullToRefresh } from "@/components/PullToRefresh";
import { AppText, PrimaryButton } from "@/components/ui";
import { markNewsRead, useNewsLang, useNewsTime, useNewsUnread } from "@/hooks/useNews";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { resolveWebBase } from "@/utils/webLinks";

/** Coming back after this long starts again from the newest story. */
const FEED_AGE_MS = 5 * 60_000;
// Stories already loaded stay as they are while someone reads.
const FEED = { staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false } as const;

/** WhatsApp when it is on the phone, else the phone's own share sheet. */
async function shareStory(story: NewsStory) {
  const site = resolveWebBase();
  try {
    await Linking.openURL(newsWhatsappUrl(story, site, true));
  } catch {
    await Share.share({ message: newsShareText(story, site) }).catch(() => undefined);
  }
}

/** B News: one story per screen, swipe up for older ones. The same screen for customers and pujaris. */
export function NewsScreen() {
  const { colors } = useAppTheme();
  const { t } = useI18n();
  const client = useQueryClient();
  const timeText = useNewsTime();
  const { lang, ready, setLang } = useNewsLang();
  const { index, unread } = useNewsUnread();
  const [height, setHeight] = useState(0);
  const [active, setActive] = useState(0);
  const [choosing, setChoosing] = useState(false);
  // The unread stories at the moment the view was opened, so cards do not disappear while they are being read.
  const [unreadList, setUnreadList] = useState<number[] | null>(null);
  const showUnread = unreadList !== null;
  const list = useRef<FlatList<NewsStory>>(null);

  const feed = useInfiniteQuery({
    ...FEED,
    enabled: ready && !showUnread,
    queryKey: ["news", lang],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => apiClient.newsFeed(lang, pageParam),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const picked = useInfiniteQuery({
    ...FEED,
    gcTime: 0,
    enabled: showUnread && unreadList.length > 0,
    queryKey: ["news-ids", lang, unreadList],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => apiClient.newsBatch((unreadList ?? []).slice(pageParam, pageParam + NEWS_PAGE_SIZE), lang),
    getNextPageParam: (_last, _pages, start) =>
      start + NEWS_PAGE_SIZE < (unreadList?.length ?? 0) ? start + NEWS_PAGE_SIZE : undefined,
  });
  const query = showUnread ? picked : feed;
  const stories = useMemo(
    () => ((showUnread ? picked.data : feed.data)?.pages ?? []).flatMap((p): NewsStory[] => p.items),
    [showUnread, picked.data, feed.data],
  );
  const activeId = stories[active]?.id;

  const toTop = useCallback(() => {
    setActive(0);
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }, []);

  const loadedAt = feed.dataUpdatedAt;
  useFocusEffect(
    useCallback(() => {
      if (!loadedAt || Date.now() - loadedAt < FEED_AGE_MS) return;
      setUnreadList(null);
      toTop();
      void client.resetQueries({ queryKey: ["news"] });
      void client.invalidateQueries({ queryKey: ["news-index"] });
    }, [client, loadedAt, toTop]),
  );

  // Read once it has been on screen for a moment.
  useFocusEffect(
    useCallback(() => {
      if (activeId === undefined) return;
      const timer = setTimeout(() => markNewsRead(activeId), NEWS_READ_AFTER_MS);
      return () => clearTimeout(timer);
    }, [activeId]),
  );

  async function refresh() {
    const fresh = await index.refetch();
    if (showUnread) {
      setUnreadList(null);
      toTop();
    }
    await client.resetQueries({ queryKey: ["news", lang] });
    return fresh;
  }

  const tab = (label: string, on: boolean, onPress: () => void, badge?: string) => (
    <Pressable
      onPress={onPress}
      accessibilityRole="tab"
      accessibilityState={{ selected: on }}
      accessibilityLabel={badge ? `${label}, ${badge}` : label}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: 38,
        paddingHorizontal: 14,
        borderRadius: 19,
        backgroundColor: on ? colors.primary : "transparent",
      }}
    >
      <Text maxFontSizeMultiplier={1.2} style={{ color: on ? colors.primaryForeground : colors.foreground, fontSize: 14, fontWeight: "700" }}>
        {label}
      </Text>
      {badge ? (
        <View style={{ minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, backgroundColor: "#C2410C", alignItems: "center", justifyContent: "center" }}>
          <Text allowFontScaling={false} style={{ color: "#FFFFFF", fontSize: 11, fontWeight: "700" }}>
            {badge}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );

  const waiting = !ready || !height || query.isLoading;

  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: colors.card }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}
      >
        <View style={{ flexDirection: "row", borderWidth: 1, borderColor: colors.border, borderRadius: 21, padding: 1 }}>
          {tab(t("news.tab"), !showUnread, () => {
            setUnreadList(null);
            toTop();
          })}
          {tab(
            t("news.unread"),
            showUnread,
            () => {
              setUnreadList(unread);
              toTop();
            },
            newsBadge(unread.length),
          )}
        </View>
        <Pressable
          onPress={() => setChoosing(true)}
          accessibilityRole="button"
          accessibilityLabel={`${t("news.language")}: ${NEWS_LANG_LABELS[lang]}. ${t("news.change")}`}
          style={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44, flexShrink: 1 }}
        >
          <Ionicons name="language" size={20} color={colors.primary} />
          <Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={{ color: colors.foreground, fontSize: 13, fontWeight: "600", flexShrink: 1 }}>
            {NEWS_LANG_LABELS[lang]}
          </Text>
          <Ionicons name="chevron-down" size={14} color={colors.mutedForeground} />
        </Pressable>
      </View>

      <View style={{ flex: 1 }} onLayout={(e) => setHeight(Math.floor(e.nativeEvent.layout.height))}>
        {waiting ? (
          <ActivityIndicator color={colors.primary} style={{ flex: 1 }} />
        ) : !stories.length ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 16, padding: 32 }}>
            <Ionicons name={showUnread && !query.isError ? "checkmark-circle-outline" : "newspaper-outline"} size={48} color={colors.primary} />
            <AppText variant="h3" style={{ textAlign: "center" }}>
              {t(query.isError ? "news.loadFailed" : showUnread ? "news.allRead" : "news.empty")}
            </AppText>
            {query.isError || !showUnread ? (
              <PrimaryButton title={t("news.retry")} loading={query.isFetching} onPress={() => void query.refetch()} />
            ) : (
              <PrimaryButton title={t("news.seeAll")} onPress={() => setUnreadList(null)} />
            )}
          </View>
        ) : (
          <FlatList
            ref={list}
            data={stories}
            extraData={index.data}
            keyExtractor={(s) => String(s.id)}
            pagingEnabled
            showsVerticalScrollIndicator={false}
            getItemLayout={(_d, i) => ({ length: height, offset: height * i, index: i })}
            initialNumToRender={2}
            maxToRenderPerBatch={2}
            windowSize={5}
            scrollEventThrottle={64}
            onScroll={(e) => {
              const at = Math.round(e.nativeEvent.contentOffset.y / height);
              setActive(Math.min(Math.max(at, 0), stories.length - 1));
            }}
            onEndReachedThreshold={2}
            onEndReached={() => {
              if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
            }}
            refreshControl={<PullToRefresh onRefresh={refresh} tintColor={colors.primary} colors={[colors.primary]} />}
            renderItem={({ item, index: i }) => (
              <NewsCard
                title={item.title}
                body={item.body}
                imageUri={apiClient.mediaUrl(item.image_url) || null}
                height={height}
                labels={{
                  time: timeText(item.published_at),
                  position: t("news.position", {
                    index: showUnread ? i + 1 : newsPosition(index.data, item.id, i),
                    total: showUnread ? unreadList.length : Math.max(index.data?.total ?? 0, stories.length),
                  }),
                  share: t("news.share"),
                  shareHint: t("news.shareWhatsapp"),
                }}
                onShare={() => void shareStory(item)}
                language={
                  item.pinned
                    ? { label: t("news.language"), value: NEWS_LANG_LABELS[lang], change: t("news.change"), onPress: () => setChoosing(true) }
                    : undefined
                }
              />
            )}
          />
        )}
      </View>

      <Modal visible={choosing} transparent animationType="fade" onRequestClose={() => setChoosing(false)}>
        <View style={{ flex: 1, justifyContent: "center", padding: 32, backgroundColor: "#00000080" }}>
          {/* Behind the box, not around it: a wrapping button would hide the choices from screen readers. */}
          <Pressable
            onPress={() => setChoosing(false)}
            accessibilityRole="button"
            accessibilityLabel={t("news.close")}
            style={StyleSheet.absoluteFill}
          />
          <View style={{ borderRadius: 16, backgroundColor: colors.card, padding: 16, gap: 4 }}>
            <AppText variant="h3">{t("news.language")}</AppText>
            {NEWS_LANGS.map((l) => (
              <Pressable
                key={l}
                onPress={() => {
                  setLang(l);
                  setChoosing(false);
                  toTop();
                }}
                accessibilityRole="radio"
                accessibilityState={{ checked: l === lang }}
                style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 48 }}
              >
                <AppText style={{ fontWeight: l === lang ? "700" : "400" }}>{NEWS_LANG_LABELS[l]}</AppText>
                <Ionicons name={l === lang ? "radio-button-on" : "radio-button-off"} size={22} color={colors.primary} />
              </Pressable>
            ))}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}
