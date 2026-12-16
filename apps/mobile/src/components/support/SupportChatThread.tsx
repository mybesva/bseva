import { Ionicons } from "@expo/vector-icons";
import { mapNotificationLinkToMobile } from "@bseva/config";
import { formatCurrencyPaise } from "@bseva/locales";
import type { SupportChat, SupportChatEvent, UploadFile } from "@bseva/api-client";
import { radius } from "@bseva/tokens";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import * as Sharing from "expo-sharing";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { PickedMedia } from "@/components/MediaPicker";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, EmptyState, ErrorBanner, LoadingBlock, PrimaryButton, Screen } from "@/components/ui";
import { useAuth } from "@/providers/AuthProvider";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { apiErrorMessage } from "@/utils/userMessage";
import { AttachSheet, ChatHeaderTitle, PendingAttachment, useScreenFocused } from "./SupportChatKit";
import { SUPPORT_CHATS_KEY } from "./SupportChatList";
import {
  CHAT_COLORS,
  cacheAttachment,
  chatDate,
  chatTime,
  classifyEvent,
  formatBytes,
  isBefore,
  prepareAttachment,
  statusLabel,
  supportBasePath,
  type ChatRow,
} from "./supportChat";

type Translate = (key: string) => string;

function isImageType(type?: string | null, name?: string | null) {
  return String(type || "").startsWith("image/") || /\.(jpe?g|png|webp)$/i.test(String(name || ""));
}

/** Image shown inline after an authenticated download; PDF (or anything else) as a file row that opens/shares. */
function AttachmentView({ event, mine }: { event: SupportChatEvent; mine: boolean }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const att = event.attachment;
  const image = isImageType(att?.type, att?.name);
  const [busy, setBusy] = useState(false);
  const img = useQuery({
    queryKey: ["support-attachment", event.id],
    queryFn: () => cacheAttachment(String(att?.url), String(event.id), String(att?.name || "file")),
    enabled: Boolean(att?.url && image),
    staleTime: Infinity,
    retry: 1,
  });
  if (!att?.url) return null;

  async function openFile() {
    if (!att) return;
    setBusy(true);
    try {
      const uri = img.data || (await cacheAttachment(att.url, String(event.id), att.name || "file"));
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri, {
          mimeType: att.type || undefined,
          UTI: att.type === "application/pdf" ? "com.adobe.pdf" : undefined,
          dialogTitle: att.name || undefined,
        });
      } else {
        await Linking.openURL(uri);
      }
    } catch {
      Alert.alert(t("chat.fileOpenFailed"));
    } finally {
      setBusy(false);
    }
  }

  if (image) {
    return (
      <Pressable onPress={() => void openFile()} accessibilityRole="imagebutton" accessibilityLabel={att.name}>
        {img.data ? (
          <Image source={{ uri: img.data }} style={{ width: 220, height: 200, borderRadius: 10, backgroundColor: "#0001" }} resizeMode="cover" />
        ) : (
          <View style={{ width: 220, height: 160, borderRadius: 10, backgroundColor: "#0001", alignItems: "center", justifyContent: "center" }}>
            {img.isError ? (
              <Ionicons name="image-outline" size={28} color={mine ? "#fff" : colors.mutedForeground} />
            ) : (
              <ActivityIndicator color={mine ? "#fff" : colors.primary} />
            )}
          </View>
        )}
      </Pressable>
    );
  }
  const fg = mine ? "#fff" : colors.foreground;
  return (
    <Pressable
      onPress={() => void openFile()}
      accessibilityRole="button"
      accessibilityLabel={att.name}
      style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36 }}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Ionicons name="document-text-outline" size={22} color={fg} />}
      <View style={{ flexShrink: 1 }}>
        <Text style={{ color: fg, fontWeight: "600", fontSize: 14 }} numberOfLines={2}>
          {att.name}
        </Text>
        {att.size ? <Text style={{ color: fg, opacity: 0.75, fontSize: 11 }}>{formatBytes(att.size)}</Text> : null}
      </View>
      <Ionicons name="download-outline" size={18} color={fg} />
    </Pressable>
  );
}

function ChatCard({ card }: { card: NonNullable<SupportChatEvent["card"]> }) {
  const { colors } = useAppTheme();
  const router = useRouter();
  const link = String(card.link || "");
  const open = () => {
    if (!link) return;
    if (/^https?:\/\//i.test(link)) void Linking.openURL(link);
    else router.push(mapNotificationLinkToMobile(link, "consumer") as never);
  };
  return (
    <Pressable
      disabled={!link}
      onPress={open}
      style={{
        marginTop: 6,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: CHAT_COLORS.bubbleBorder,
        backgroundColor: CHAT_COLORS.cream,
        padding: 10,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
      }}
    >
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.foreground, fontWeight: "700", fontSize: 14 }}>{String(card.title || "")}</Text>
        {card.subtitle ? <Text style={{ color: colors.mutedForeground, fontSize: 12 }}>{String(card.subtitle)}</Text> : null}
      </View>
      {link ? <Ionicons name="chevron-forward" size={18} color={colors.mutedForeground} /> : null}
    </Pressable>
  );
}

function SystemLine({ text }: { text: string }) {
  return (
    <View style={{ alignItems: "center", marginVertical: 6, paddingHorizontal: 24 }}>
      <Text
        style={{
          color: CHAT_COLORS.system,
          backgroundColor: CHAT_COLORS.systemBg,
          fontSize: 12,
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 999,
          overflow: "hidden",
          textAlign: "center",
        }}
      >
        {text}
      </Text>
    </View>
  );
}

function Bubble({
  row,
  seen,
  showSeenLabel,
  quickReplies,
  onQuickReply,
}: {
  row: Extract<ChatRow, { kind: "mine" | "team" }>;
  seen: boolean;
  showSeenLabel: boolean;
  quickReplies: string[] | null;
  onQuickReply: (text: string) => void;
}) {
  const { t, lang } = useI18n();
  const { colors } = useAppTheme();
  const ev = row.event;
  const mine = row.kind === "mine";
  const body = String(ev.body || "").trim();
  const kind = String(ev.message_kind || "text");
  const time = chatTime(ev.created_at, lang);
  const author = ev.author?.kind === "bot" ? t("chat.assistantName") : t("chat.supportName");
  const fg = mine ? "#fff" : colors.foreground;
  return (
    <View style={{ alignItems: mine ? "flex-end" : "flex-start", marginVertical: 4 }}>
      <View
        style={{
          maxWidth: "82%",
          backgroundColor: mine ? CHAT_COLORS.saffron : colors.card,
          borderWidth: mine ? 0 : 1,
          borderColor: CHAT_COLORS.bubbleBorder,
          borderRadius: 14,
          borderBottomRightRadius: mine ? 4 : 14,
          borderBottomLeftRadius: mine ? 14 : 4,
          paddingHorizontal: 12,
          paddingVertical: 8,
          gap: 4,
        }}
      >
        {row.kind === "team" && row.resolution ? (
          <Text style={{ color: "#166534", fontWeight: "700", fontSize: 11, textTransform: "uppercase" }}>{t("chat.resolution")}</Text>
        ) : null}
        {kind === "attachment" || ev.attachment ? <AttachmentView event={ev} mine={mine} /> : null}
        {body ? <Text style={{ color: fg, fontSize: 15, lineHeight: 21 }}>{body}</Text> : null}
        {ev.card && typeof ev.card === "object" ? <ChatCard card={ev.card} /> : null}
        <Text style={{ color: mine ? "#FFFFFFD9" : colors.mutedForeground, fontSize: 11 }}>
          {mine ? `${time}${seen ? " ✓✓" : " ✓"}${showSeenLabel ? ` · ${t("chat.seen")}` : ""}` : `${author} · ${time}`}
        </Text>
      </View>
      {quickReplies?.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6, maxWidth: "90%" }}>
          {quickReplies.map((q) => (
            <Pressable
              key={q}
              onPress={() => onQuickReply(q)}
              accessibilityRole="button"
              style={{
                borderWidth: 1,
                borderColor: CHAT_COLORS.saffron,
                borderRadius: 999,
                paddingHorizontal: 12,
                paddingVertical: 6,
                backgroundColor: colors.card,
              }}
            >
              <Text style={{ color: CHAT_COLORS.saffron, fontWeight: "600", fontSize: 13 }}>{q}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Strip({ icon, text, action, onAction, tone = "cream" }: { icon: keyof typeof Ionicons.glyphMap; text: string; action?: string; onAction?: () => void; tone?: "cream" | "green" | "amber" }) {
  const { colors } = useAppTheme();
  const bg = tone === "green" ? "#E7F7EE" : tone === "amber" ? "#FEF3C7" : "#FFF3E6";
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 14,
        paddingVertical: 8,
        backgroundColor: bg,
        borderBottomWidth: 1,
        borderBottomColor: CHAT_COLORS.bubbleBorder,
      }}
    >
      <Ionicons name={icon} size={16} color={tone === "green" ? "#047857" : CHAT_COLORS.saffron} />
      <Text style={{ flex: 1, color: colors.foreground, fontSize: 13 }} numberOfLines={2}>
        {text}
      </Text>
      {action && onAction ? (
        <Pressable onPress={onAction} hitSlop={10} accessibilityRole="link">
          <Text style={{ color: CHAT_COLORS.saffron, fontWeight: "700", fontSize: 13 }}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function settlementPaid(s: NonNullable<NonNullable<SupportChat["booking"]>["settlement"]>) {
  const st = String(s.status || "").toLowerCase();
  return st === "settled" || st === "paid" || Boolean(s.settled_at || s.paid_offline_on);
}

function RatingCard({ chatId, onDone, onNeedHelp }: { chatId: string; onDone: () => void; onNeedHelp: () => void }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const [stars, setStars] = useState(0);
  const [busy, setBusy] = useState(false);
  const [thanks, setThanks] = useState(false);

  async function submit(resolved: "yes" | "no") {
    setBusy(true);
    try {
      await apiClient.supportTicketFeedback(chatId, { resolved, ...(stars || resolved === "yes" ? { rating: stars || 5 } : {}) });
      setThanks(true);
      if (resolved === "no") onNeedHelp();
      setTimeout(onDone, 1500);
    } catch (e: unknown) {
      Alert.alert(apiErrorMessage(t, e, "mobile.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View
      style={{
        margin: 12,
        marginBottom: 4,
        padding: 14,
        borderRadius: radius.lg,
        backgroundColor: colors.card,
        borderWidth: 1,
        borderColor: CHAT_COLORS.bubbleBorder,
        gap: 10,
        alignItems: "center",
      }}
    >
      {thanks ? (
        <AppText style={{ fontWeight: "700" }}>{t("chat.rateThanks")}</AppText>
      ) : (
        <>
          <AppText style={{ fontWeight: "700" }}>{t("chat.rateTitle")}</AppText>
          <View style={{ flexDirection: "row", gap: 6 }}>
            {[1, 2, 3, 4, 5].map((n) => (
              <Pressable
                key={n}
                onPress={() => setStars(n)}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={`${n}`}
                accessibilityState={{ selected: stars >= n }}
              >
                <Ionicons name={stars >= n ? "star" : "star-outline"} size={30} color="#F59E0B" />
              </Pressable>
            ))}
          </View>
          <View style={{ flexDirection: "row", gap: 8, alignSelf: "stretch" }}>
            <View style={{ flex: 1 }}>
              <PrimaryButton title={t("chat.stillNeedHelp")} variant="outline" disabled={busy} onPress={() => void submit("no")} />
            </View>
            <View style={{ flex: 1 }}>
              <PrimaryButton title={t("chat.yesThanks")} disabled={busy} onPress={() => void submit("yes")} />
            </View>
          </View>
        </>
      )}
    </View>
  );
}

function Composer({
  value,
  onChange,
  onSend,
  onAttach,
  sending,
  inputRef,
  file,
  onRemoveFile,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onAttach: () => void;
  sending: boolean;
  inputRef: RefObject<TextInput | null>;
  file: UploadFile | null;
  onRemoveFile: () => void;
}) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const canSend = !sending && (value.trim().length > 0 || Boolean(file));
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: CHAT_COLORS.bubbleBorder, backgroundColor: colors.card, paddingHorizontal: 10, paddingTop: 8, gap: 6 }}>
      {file ? <PendingAttachment name={file.name} onRemove={onRemoveFile} /> : null}
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, paddingBottom: 8 }}>
        <Pressable
          onPress={onAttach}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t("chat.attach")}
          style={{ width: 40, height: 44, alignItems: "center", justifyContent: "center" }}
        >
          <Ionicons name="attach" size={24} color={colors.mutedForeground} />
        </Pressable>
        <TextInput
          ref={inputRef}
          value={value}
          onChangeText={onChange}
          placeholder={t("chat.typeMessage")}
          placeholderTextColor={colors.mutedForeground}
          accessibilityLabel={t("chat.typeMessage")}
          multiline
          maxLength={5000}
          style={{
            flex: 1,
            minHeight: 44,
            maxHeight: 120,
            borderWidth: 1,
            borderColor: CHAT_COLORS.bubbleBorder,
            borderRadius: 22,
            paddingHorizontal: 14,
            paddingTop: Platform.OS === "ios" ? 12 : 10,
            paddingBottom: Platform.OS === "ios" ? 12 : 10,
            color: colors.foreground,
            backgroundColor: colors.input,
            fontSize: 15,
          }}
        />
        <Pressable
          onPress={onSend}
          disabled={!canSend}
          accessibilityRole="button"
          accessibilityLabel={t("chat.send")}
          accessibilityState={{ disabled: !canSend, busy: sending }}
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            backgroundColor: CHAT_COLORS.saffron,
            alignItems: "center",
            justifyContent: "center",
            opacity: canSend ? 1 : 0.5,
          }}
        >
          {sending ? <ActivityIndicator color="#fff" /> : <Ionicons name="send" size={18} color="#fff" />}
        </Pressable>
      </View>
    </View>
  );
}

/** One support chat: booking/settlement strip, messages, rating card and composer. Polls every 10 s while open. */
export function SupportChatThread({ chatId }: { chatId: string }) {
  const { t, lang } = useI18n();
  const { colors } = useAppTheme();
  const router = useRouter();
  const qc = useQueryClient();
  const { user } = useAuth();
  const base = supportBasePath(user?.role);
  const pujariApp = base === "/pujari/support";
  const focused = useScreenFocused();
  const q = useQuery({
    queryKey: ["support-chat", chatId],
    queryFn: () => apiClient.getSupportChat(chatId),
    enabled: Boolean(chatId),
    refetchInterval: focused ? 10_000 : false,
  });
  const chat = q.data;
  const [text, setText] = useState("");
  const [file, setFile] = useState<UploadFile | null>(null);
  const [sheet, setSheet] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ratingDone, setRatingDone] = useState(false);
  const listRef = useRef<FlatList<ChatRow>>(null);
  const inputRef = useRef<TextInput>(null);

  const rows = useMemo(() => {
    const out: ChatRow[] = [];
    for (const ev of chat?.events || []) {
      try {
        const row = ev && typeof ev === "object" ? classifyEvent(ev) : null;
        if (row) out.push(row);
      } catch {
        /* never let one odd event break the chat */
      }
    }
    return out;
  }, [chat?.events]);

  const teamRead = chat?.team_last_read_at || null;
  const nearBottom = useRef(true);

  // New messages while the chat is open: mark them read (the first load is marked read by the GET itself).
  const lastCount = useRef<number | null>(null);
  useEffect(() => {
    if (!chat) return;
    const count = rows.length;
    if (lastCount.current !== null && count > lastCount.current) {
      const fromTeam = rows.slice(lastCount.current).some((r) => r.kind !== "mine");
      if (fromTeam) void apiClient.markSupportTicketRead(chatId).catch(() => undefined);
      void qc.invalidateQueries({ queryKey: SUPPORT_CHATS_KEY });
    }
    if (lastCount.current === null) void qc.invalidateQueries({ queryKey: SUPPORT_CHATS_KEY });
    if (lastCount.current !== count) {
      const first = lastCount.current === null;
      nearBottom.current = true;
      setTimeout(() => listRef.current?.scrollToEnd({ animated: !first }), first ? 50 : 120);
    }
    lastCount.current = count;
  }, [rows, chat, chatId, qc]);

  useEffect(() => {
    const sub = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => {
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 80);
    });
    return () => sub.remove();
  }, []);

  const send = useCallback(
    async (override?: string) => {
      const body = (override ?? text).trim();
      const attachment = override ? null : file;
      if ((!body && !attachment) || sending) return;
      setSending(true);
      setError(null);
      try {
        if (attachment) {
          await apiClient.uploadSupportAttachment(chatId, attachment, body ? { caption: body } : undefined);
          setFile(null);
        } else {
          await apiClient.sendSupportMessage(chatId, body);
        }
        if (!override) setText("");
        await q.refetch();
        void qc.invalidateQueries({ queryKey: SUPPORT_CHATS_KEY });
      } catch (e: unknown) {
        setError(apiErrorMessage(t, e, "mobile.failed"));
      } finally {
        setSending(false);
      }
    },
    [text, file, sending, chatId, q, qc, t],
  );

  async function onPicked(picked: PickedMedia) {
    const out = await prepareAttachment(picked);
    if ("error" in out) {
      Alert.alert(t(out.error));
      return;
    }
    setFile(out.file);
  }

  const status = String(chat?.status || "");
  const subtitle = [chat?.ticket_number, statusLabel(t as Translate, status, chat?.status_label)].filter(Boolean).join(" · ");
  const booking = chat?.booking || null;
  const settlement = pujariApp ? booking?.settlement || null : null;
  const canReply = chat?.can_reply !== false;
  const showRating = Boolean(chat) && status === "resolved" && !chat?.rating && !ratingDone;

  const renderItem = ({ item, index }: { item: ChatRow; index: number }) => {
    if (item.kind === "system") return <SystemLine text={String(item.event.body || "")} />;
    const isLast = index === rows.length - 1;
    const seen = item.kind === "mine" && isBefore(item.event.created_at, teamRead);
    const qr =
      item.kind === "team" && isLast && canReply && Array.isArray(item.event.quick_replies)
        ? item.event.quick_replies.filter((x) => typeof x === "string" && x.trim())
        : null;
    return (
      <Bubble
        row={item}
        seen={seen}
        showSeenLabel={seen && isLast}
        quickReplies={qr}
        onQuickReply={(v) => void send(v)}
      />
    );
  };

  return (
    <Screen>
      <ScreenHeader title={<ChatHeaderTitle title={t("chat.supportName")} subtitle={subtitle} />} back />
      {q.isLoading ? <LoadingBlock /> : null}
      {q.error && !chat ? (
        <View style={{ padding: 16, gap: 12 }}>
          <ErrorBanner message={apiErrorMessage(t, q.error, "mobile.failed")} />
          <PrimaryButton title={t("mobile.retry")} variant="outline" onPress={() => void q.refetch()} />
        </View>
      ) : null}
      {chat ? (
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
          {booking ? (
            <Strip
              icon="calendar-outline"
              text={[
                booking.service_name || booking.booking_number,
                [chatDate(booking.booking_date, lang), String(booking.start_time || "").slice(0, 5)].filter(Boolean).join(" "),
              ]
                .filter(Boolean)
                .join(" · ")}
              action={t("chat.viewBooking")}
              onAction={() => router.push(`${pujariApp ? "/pujari" : "/customer"}/booking/${booking.id}` as never)}
            />
          ) : null}
          {settlement ? (
            <Strip
              icon="cash-outline"
              tone={settlementPaid(settlement) ? "green" : "amber"}
              text={[
                `${t("chat.settlement")} ${booking?.booking_number || ""}`.trim(),
                formatCurrencyPaise(Number(settlement.settlement_amount_paise || 0), lang),
                settlementPaid(settlement) ? t("chat.settlementPaid") : t("chat.settlementPending"),
                [settlement.payment_method ? String(settlement.payment_method).toUpperCase() : "", settlement.payment_reference || ""]
                  .filter(Boolean)
                  .join(" "),
              ]
                .filter(Boolean)
                .join(" · ")}
              action={t("chat.viewEarnings")}
              onAction={() => router.push("/pujari/earnings" as never)}
            />
          ) : null}
          <FlatList
            ref={listRef}
            style={{ flex: 1 }}
            data={rows}
            keyExtractor={(r, i) => String(r.event.id || i)}
            renderItem={renderItem}
            contentContainerStyle={{ padding: 12, paddingBottom: 16, flexGrow: 1 }}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={<EmptyState title={t("chat.empty")} />}
            onScroll={(e) => {
              const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
              nearBottom.current = contentSize.height - (contentOffset.y + layoutMeasurement.height) < 120;
            }}
            scrollEventThrottle={100}
            onContentSizeChange={() => {
              // Images load after the text: stay pinned to the newest message unless the user scrolled up.
              if (nearBottom.current) listRef.current?.scrollToEnd({ animated: false });
            }}
          />
          {showRating ? (
            <RatingCard
              chatId={chatId}
              onNeedHelp={() => inputRef.current?.focus()}
              onDone={() => {
                setRatingDone(true);
                void q.refetch();
              }}
            />
          ) : null}
          {error ? (
            <View style={{ paddingHorizontal: 12, paddingBottom: 6 }}>
              <ErrorBanner message={error} />
            </View>
          ) : null}
          {canReply ? (
            <SafeAreaView edges={["bottom"]} style={{ backgroundColor: colors.card }}>
              {status === "resolved" ? (
                <AppText variant="small" color={colors.mutedForeground} style={{ textAlign: "center", paddingHorizontal: 16, paddingTop: 6, fontSize: 12 }}>
                  {t("chat.resolvedNote")}
                </AppText>
              ) : null}
              <Composer
                value={text}
                onChange={setText}
                onSend={() => void send()}
                onAttach={() => setSheet(true)}
                sending={sending}
                inputRef={inputRef}
                file={file}
                onRemoveFile={() => setFile(null)}
              />
            </SafeAreaView>
          ) : (
            <SafeAreaView
              edges={["bottom"]}
              style={{ backgroundColor: colors.card, borderTopWidth: 1, borderTopColor: CHAT_COLORS.bubbleBorder }}
            >
              <View style={{ padding: 14, gap: 10 }}>
                <AppText variant="small" color={colors.mutedForeground} style={{ textAlign: "center" }}>
                  {t("chat.closedNote")}
                </AppText>
                <PrimaryButton
                  icon="chatbubbles-outline"
                  title={t("chat.newChat")}
                  onPress={() =>
                    router.replace(`${base}/new${booking?.id ? `?booking=${encodeURIComponent(String(booking.id))}` : ""}` as never)
                  }
                />
              </View>
            </SafeAreaView>
          )}
          <AttachSheet visible={sheet} onClose={() => setSheet(false)} onPicked={(f) => void onPicked(f)} />
        </KeyboardAvoidingView>
      ) : null}
    </Screen>
  );
}
