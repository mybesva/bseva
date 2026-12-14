import { Ionicons } from "@expo/vector-icons";
import type { SupportChatSummary } from "@bseva/api-client";
import { radius } from "@bseva/tokens";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { Alert, Linking, Pressable, ScrollView, Text, View } from "react-native";
import { PullToRefresh } from "@/components/PullToRefresh";
import { AppText, EmptyState, ErrorBanner, LoadingBlock, PrimaryButton } from "@/components/ui";
import { useAuth } from "@/providers/AuthProvider";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { apiErrorMessage } from "@/utils/userMessage";
import { ChatStatusChip, useScreenFocused } from "./SupportChatKit";
import { CHAT_COLORS, chatListTime, supportBasePath, supportNumbers } from "./supportChat";

export const SUPPORT_CHATS_KEY = ["support-chats"] as const;

async function openUrl(url: string, label: string) {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert(label);
  }
}

/** Call / WhatsApp buttons with B-Seva's support numbers from /config/public. */
export function SupportCallButtons() {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const config = useQuery({ queryKey: ["public-config"], queryFn: () => apiClient.publicConfig() });
  const { phone, whatsapp } = supportNumbers(config.data as Record<string, unknown> | undefined);
  const items = [
    ...(phone ? [{ key: "call", label: t("chat.call"), icon: "call" as const, color: colors.navy, url: `tel:+${phone}` }] : []),
    ...(whatsapp
      ? [{ key: "wa", label: t("chat.whatsapp"), icon: "logo-whatsapp" as const, color: "#25D366", url: `https://wa.me/${whatsapp}` }]
      : []),
  ];
  if (!items.length) return null;
  return (
    <View style={{ flexDirection: "row", gap: 10 }}>
      {items.map((item) => (
        <Pressable
          key={item.key}
          accessibilityRole="button"
          accessibilityLabel={item.label}
          onPress={() => void openUrl(item.url, item.label)}
          style={({ pressed }) => ({
            flex: 1,
            minHeight: 46,
            flexDirection: "row",
            gap: 6,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: CHAT_COLORS.bubbleBorder,
            backgroundColor: colors.card,
            opacity: pressed ? 0.8 : 1,
          })}
        >
          <Ionicons name={item.icon} size={18} color={item.color} />
          <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 14 }}>{item.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function previewText(t: (key: string) => string, chat: SupportChatSummary): string {
  const last = chat.last_message;
  const body = String(last?.body || "").replace(/\s+/g, " ").trim();
  if (!body) return String(chat.service_name || chat.booking_number || "");
  const who =
    last?.author_kind === "reporter"
      ? t("chat.you")
      : last?.author_kind === "agent"
        ? t("chat.supportName")
        : last?.author_kind === "bot"
          ? t("chat.assistantName")
          : "";
  return who ? `${who}: ${body}` : body;
}

function ChatRowCard({ chat, onPress }: { chat: SupportChatSummary; onPress: () => void }) {
  const { t, lang } = useI18n();
  const { colors } = useAppTheme();
  const unread = Number(chat.unread_count || 0);
  const done = chat.status === "resolved" || chat.status === "closed";
  const time = chatListTime(chat.last_message?.created_at || chat.last_activity_at || chat.created_at, lang);
  const rating = Number(chat.rating || 0);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${chat.subject || chat.ticket_number || ""}${unread ? `, ${unread}` : ""}`}
      style={({ pressed }) => ({
        backgroundColor: colors.card,
        borderRadius: radius.lg,
        borderWidth: 1,
        borderColor: unread ? CHAT_COLORS.saffron + "66" : CHAT_COLORS.bubbleBorder,
        padding: 12,
        gap: 4,
        opacity: pressed ? 0.85 : 1,
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <AppText
          numberOfLines={1}
          style={{ flex: 1, fontWeight: unread || !done ? "700" : "600", fontSize: 15 }}
          color={done && !unread ? colors.mutedForeground : colors.foreground}
        >
          {String(chat.subject || chat.ticket_number || "")}
        </AppText>
        {unread ? (
          <View
            style={{
              minWidth: 20,
              height: 20,
              borderRadius: 10,
              paddingHorizontal: 5,
              backgroundColor: CHAT_COLORS.saffron,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text style={{ color: "#fff", fontSize: 11, fontWeight: "700" }}>{unread > 99 ? "99+" : String(unread)}</Text>
          </View>
        ) : null}
      </View>
      <AppText variant="small" numberOfLines={1} color={colors.mutedForeground}>
        {previewText(t, chat)}
      </AppText>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 }}>
        <ChatStatusChip status={chat.status} label={chat.status_label} />
        {time ? (
          <AppText variant="small" color={colors.mutedForeground} style={{ fontSize: 12 }}>
            · {time}
          </AppText>
        ) : null}
        {rating ? (
          <AppText variant="small" color={colors.mutedForeground} style={{ fontSize: 12 }}>
            · ★ {rating}
          </AppText>
        ) : null}
      </View>
    </Pressable>
  );
}

/**
 * Help & Support chat list: start a chat, call / WhatsApp, and the user's chats. Polls every 30 s while
 * focused (and while `active`, for the Support tab of the support-contact screen).
 */
export function SupportChatList({ active = true }: { active?: boolean }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const router = useRouter();
  const { user } = useAuth();
  const base = supportBasePath(user?.role);
  const focused = useScreenFocused();
  const q = useQuery({
    queryKey: SUPPORT_CHATS_KEY,
    queryFn: () => apiClient.listSupportChats(),
    refetchInterval: focused && active ? 30_000 : false,
  });
  const chats = q.data?.items || [];

  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}
      refreshControl={<PullToRefresh onRefresh={() => q.refetch()} tintColor={colors.primary} />}
    >
      <PrimaryButton icon="chatbubbles-outline" title={t("chat.newChat")} onPress={() => router.push(`${base}/new` as never)} />
      <SupportCallButtons />
      <AppText
        variant="small"
        color={colors.mutedForeground}
        style={{ fontWeight: "700", letterSpacing: 0.6, textTransform: "uppercase", marginTop: 6 }}
      >
        {t("chat.yourChats")}
      </AppText>
      {q.error ? <ErrorBanner message={apiErrorMessage(t, q.error, "mobile.failed")} /> : null}
      {q.isLoading ? <LoadingBlock /> : null}
      {!q.isLoading && !q.error && chats.length === 0 ? <EmptyState title={t("chat.empty")} /> : null}
      {chats.map((chat) => (
        <ChatRowCard key={chat.id} chat={chat} onPress={() => router.push(`${base}/${chat.id}` as never)} />
      ))}
    </ScrollView>
  );
}
