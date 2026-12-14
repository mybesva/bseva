import { normalizeUploadFile } from "@bseva/api-client";
import { Ionicons } from "@expo/vector-icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import {
  avatarColor,
  callReporter,
  CHAT_COLORS,
  ChatMessage,
  dateLabel,
  DetailsSheet,
  errorMessage,
  eventSide,
  initials,
  isBot,
  prettyToken,
  reporterName,
  slaState,
  type ChatTicket,
  type SupportMeta,
} from "@/components/support/chat";
import { EmptyState, ErrorBanner, LoadingBlock, Screen } from "@/components/ui";
import { apiClient } from "@/services/api";

const MAX_BYTES = 8 * 1024 * 1024;

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace("/support");
}

function ChatHeader({ ticket, onInfo }: { ticket?: ChatTicket; onInfo: () => void }) {
  const name = ticket ? reporterName(ticket) : "Support chat";
  const sla = ticket ? slaState(ticket) : null;
  const sub = ticket
    ? [ticket.priority_label || prettyToken(ticket.priority), ticket.status_label || prettyToken(ticket.status), sla?.label]
        .filter(Boolean)
        .join(" · ")
    : "";
  return (
    <SafeAreaView edges={["top"]} style={{ backgroundColor: CHAT_COLORS.navy }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingVertical: 8, gap: 8, minHeight: 56 }}>
        <Pressable onPress={goBack} hitSlop={10} accessibilityRole="button" accessibilityLabel="Back" style={{ minWidth: 36, minHeight: 44, justifyContent: "center" }}>
          <Ionicons name="chevron-back" size={24} color="#fff" />
        </Pressable>
        {ticket ? (
          <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: avatarColor(ticket.reporter_public_id || name), alignItems: "center", justifyContent: "center" }}>
            <Text style={{ color: "#fff", fontWeight: "700", fontSize: 13 }}>{initials(name)}</Text>
          </View>
        ) : null}
        <View style={{ flex: 1 }}>
          <Text style={{ color: "#fff", fontWeight: "700", fontSize: 16 }} numberOfLines={1}>
            {name}
          </Text>
          {sub ? (
            <Text style={{ color: sla && sla.level !== "ok" ? "#FCA5A5" : "rgba(255,255,255,0.75)", fontSize: 12 }} numberOfLines={1}>
              {sub}
            </Text>
          ) : null}
        </View>
        {ticket?.reporter_phone ? (
          <Pressable
            onPress={() => callReporter(ticket.reporter_phone)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`Call ${name}`}
            style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}
          >
            <Ionicons name="call-outline" size={22} color="#fff" />
          </Pressable>
        ) : null}
        <Pressable
          onPress={onInfo}
          disabled={!ticket}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Ticket details"
          style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}
        >
          <Ionicons name="information-circle-outline" size={26} color="#fff" />
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

export default function SupportChat() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const ticketId = String(id || "");
  const qc = useQueryClient();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollView>(null);
  const [focused, setFocused] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const [mode, setMode] = useState<"reply" | "note">("reply");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, [])
  );

  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setKeyboardOpen(true));
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboardOpen(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  const ticketQ = useQuery({
    queryKey: ["support-chat", ticketId],
    queryFn: () => apiClient.api<ChatTicket>(`/support/tickets/${encodeURIComponent(ticketId)}`),
    enabled: !!ticketId,
    refetchInterval: focused ? 10_000 : false,
  });
  const meta = useQuery({
    queryKey: ["support-meta"],
    queryFn: () => apiClient.api<SupportMeta>("/support/tickets/meta"),
    staleTime: 5 * 60_000,
  });

  const ticket = ticketQ.data;
  const events = useMemo(() => (Array.isArray(ticket?.events) ? ticket.events : []), [ticket?.events]);
  const lastId = events.length ? events[events.length - 1].id : "";

  // New messages while the chat is open: mark read and keep the inbox badge in step.
  const seenLast = useRef<string>("");
  useEffect(() => {
    if (!lastId) return;
    const prev = seenLast.current;
    seenLast.current = lastId;
    if (prev === lastId) return;
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: !!prev }), 60);
    if (prev) {
      void apiClient
        .api(`/support/tickets/${encodeURIComponent(ticketId)}/read`, { method: "POST", body: JSON.stringify({}) })
        .catch(() => undefined);
    }
    void qc.invalidateQueries({ queryKey: ["support-tickets"] });
  }, [lastId, ticketId, qc]);

  const refresh = useCallback(async () => {
    await ticketQ.refetch();
    void qc.invalidateQueries({ queryKey: ["support-tickets"] });
  }, [ticketQ, qc]);

  const reporterRead = ticket?.reporter_last_read_at ? new Date(ticket.reporter_last_read_at).getTime() : 0;
  const quickReplies = meta.data?.quick_replies || [];
  const status = String(ticket?.status || "open");

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setSendError(null);
    try {
      await apiClient.api(`/support/tickets/${encodeURIComponent(ticketId)}/messages`, {
        method: "POST",
        body: JSON.stringify({ body, kind: mode === "note" ? "internal_note" : "reply" }),
      });
      setText("");
      await refresh();
    } catch (e: unknown) {
      setSendError(errorMessage(e, "Could not send"));
    } finally {
      setSending(false);
    }
  }

  async function uploadFile(file: { uri: string; name: string; type: string; size?: number | null }) {
    if (file.size && file.size > MAX_BYTES) {
      setSendError("The file must be under 8 MB.");
      return;
    }
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    const upload = isPdf ? { uri: file.uri, name: /\.pdf$/i.test(file.name) ? file.name : `${file.name}.pdf`, type: "application/pdf" } : normalizeUploadFile(file);
    const form = new FormData();
    form.append("file", upload as unknown as Blob);
    const caption = text.trim();
    if (caption) form.append("caption", caption);
    if (mode === "note") form.append("internal", "true");
    setSending(true);
    setSendError(null);
    try {
      await apiClient.upload(`/support/tickets/${encodeURIComponent(ticketId)}/attachments`, form);
      if (caption) setText("");
      await refresh();
    } catch (e: unknown) {
      setSendError(errorMessage(e, "Upload failed"));
    } finally {
      setSending(false);
    }
  }

  async function pickPhoto() {
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.85 });
    const a = picked.canceled ? null : picked.assets?.[0];
    if (!a) return;
    await uploadFile({ uri: a.uri, name: a.fileName || "photo.jpg", type: a.mimeType || "image/jpeg", size: a.fileSize });
  }

  async function pickPdf() {
    const picked = await DocumentPicker.getDocumentAsync({ type: ["application/pdf"], copyToCacheDirectory: true });
    const a = picked.canceled ? null : picked.assets?.[0];
    if (!a) return;
    await uploadFile({ uri: a.uri, name: a.name || "document.pdf", type: a.mimeType || "application/pdf", size: a.size });
  }

  function attach() {
    Alert.alert(mode === "note" ? "Attach to internal note" : "Attach to reply", "Photo (JPG, PNG, WebP) or PDF, up to 8 MB.", [
      { text: "Photo", onPress: () => void pickPhoto() },
      { text: "PDF", onPress: () => void pickPdf() },
      { text: "Cancel", style: "cancel" },
    ]);
  }

  if (!ticket) {
    return (
      <Screen watermark={false}>
        <ChatHeader onInfo={() => undefined} />
        {ticketQ.isLoading ? <LoadingBlock /> : null}
        {ticketQ.error ? (
          <View style={{ padding: 16 }}>
            <ErrorBanner message={errorMessage(ticketQ.error, "Could not load this chat")} />
          </View>
        ) : null}
        {!ticketQ.isLoading && !ticketQ.error ? <EmptyState title="Chat not found" /> : null}
      </Screen>
    );
  }

  const booking = ticket.booking;
  const note = mode === "note";

  return (
    <Screen watermark={false} style={{ backgroundColor: CHAT_COLORS.cream }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ChatHeader ticket={ticket} onInfo={() => setInfoOpen(true)} />
        {booking ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open booking"
            onPress={() => router.push(`/booking/${booking.id}` as never)}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: "#FFF7ED", borderBottomWidth: 1, borderBottomColor: "#FED7AA" }}
          >
            <Ionicons name="calendar-outline" size={14} color={CHAT_COLORS.navy} />
            <Text style={{ flex: 1, color: "#111827", fontSize: 12 }} numberOfLines={1}>
              {[booking.service_name, booking.booking_number, dateLabel(booking.booking_date)].filter(Boolean).join(" · ")}
              {booking.status ? <Text style={{ color: CHAT_COLORS.saffron, fontWeight: "700" }}>{`  ${prettyToken(booking.status)}`}</Text> : null}
            </Text>
            <Ionicons name="chevron-forward" size={14} color={CHAT_COLORS.grey} />
          </Pressable>
        ) : null}

        <ScrollView
          ref={scrollRef}
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: 12, gap: 8, paddingBottom: 16 }}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => {
            if (!seenLast.current) scrollRef.current?.scrollToEnd({ animated: false });
          }}
        >
          <Text style={{ textAlign: "center", color: CHAT_COLORS.grey, fontSize: 11 }}>
            {[ticket.ticket_number, ticket.category_label || prettyToken(ticket.category), ticket.subject].filter(Boolean).join(" · ")}
          </Text>
          {events.length === 0 ? <EmptyState title="No messages yet" /> : null}
          {events.map((e) => {
            const staffReply = eventSide(e) === "staff" && !isBot(e);
            const seen = staffReply && reporterRead > 0 && e.created_at ? new Date(e.created_at).getTime() <= reporterRead : false;
            return <ChatMessage key={e.id} event={e} seen={seen} />;
          })}
        </ScrollView>

        {/* Composer */}
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: CHAT_COLORS.bubbleBorder,
            backgroundColor: note ? "#FEFCE8" : "#fff",
            paddingHorizontal: 10,
            paddingTop: 8,
            paddingBottom: (keyboardOpen ? 0 : insets.bottom) + 8,
            gap: 8,
          }}
        >
          {status === "closed" || status === "resolved" ? (
            <Text style={{ color: CHAT_COLORS.grey, fontSize: 11 }}>
              This chat is {status}. Open ⓘ to reopen it; replies still reach the {ticket.reporter_type === "pujari" ? "pujari" : "customer"}.
            </Text>
          ) : null}
          {sendError ? <ErrorBanner message={sendError} /> : null}
          {quickReplies.length && !note ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 6 }}>
              {quickReplies.map((q, i) => (
                <Pressable
                  key={`${q.label}-${i}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Quick reply: ${q.label}`}
                  onPress={() => setText(q.text)}
                  style={{ flexDirection: "row", alignItems: "center", gap: 4, borderWidth: 1, borderColor: "#FED7AA", backgroundColor: "#FFF7ED", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 }}
                >
                  <Ionicons name="flash-outline" size={12} color={CHAT_COLORS.saffron} />
                  <Text style={{ color: "#C2410C", fontSize: 12, fontWeight: "600" }}>{q.label}</Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 6 }}>
            <View style={{ flexDirection: "row", borderWidth: 1, borderColor: CHAT_COLORS.bubbleBorder, borderRadius: 8, overflow: "hidden", alignSelf: "center" }}>
              {(["reply", "note"] as const).map((m) => {
                const on = mode === m;
                return (
                  <Pressable
                    key={m}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={m === "reply" ? "Reply to reporter" : "Internal note"}
                    onPress={() => setMode(m)}
                    style={{ paddingHorizontal: 10, paddingVertical: 8, backgroundColor: on ? (m === "note" ? CHAT_COLORS.noteBorder : CHAT_COLORS.navy) : "#fff" }}
                  >
                    <Text style={{ color: on ? "#fff" : "#111827", fontWeight: "700", fontSize: 12 }}>{m === "reply" ? "Reply" : "Note"}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Pressable
              onPress={attach}
              disabled={sending}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Attach photo or PDF"
              style={{ minWidth: 36, minHeight: 40, alignItems: "center", justifyContent: "center" }}
            >
              <Ionicons name="attach" size={24} color={CHAT_COLORS.grey} />
            </Pressable>
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder={note ? "Internal note (customer can't see)" : `Reply to ${reporterName(ticket).split(" ")[0]}…`}
              placeholderTextColor="#9CA3AF"
              multiline
              maxLength={5000}
              accessibilityLabel={note ? "Internal note" : "Reply"}
              style={{
                flex: 1,
                minHeight: 40,
                maxHeight: 120,
                borderWidth: 1,
                borderColor: note ? CHAT_COLORS.noteBorder : CHAT_COLORS.bubbleBorder,
                borderStyle: note ? "dashed" : "solid",
                borderRadius: 20,
                paddingHorizontal: 14,
                paddingTop: 10,
                paddingBottom: 10,
                fontSize: 15,
                color: "#111827",
                backgroundColor: "#fff",
              }}
            />
            <Pressable
              onPress={() => void send()}
              disabled={sending || !text.trim()}
              accessibilityRole="button"
              accessibilityLabel={note ? "Add note" : "Send reply"}
              style={{
                width: 40,
                height: 40,
                borderRadius: 20,
                backgroundColor: note ? CHAT_COLORS.noteBorder : CHAT_COLORS.saffron,
                alignItems: "center",
                justifyContent: "center",
                opacity: sending || !text.trim() ? 0.5 : 1,
              }}
            >
              {sending ? <ActivityIndicator color="#fff" /> : <Ionicons name="send" size={18} color="#fff" />}
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>

      <DetailsSheet
        visible={infoOpen}
        onClose={() => setInfoOpen(false)}
        ticket={ticket}
        meta={meta.data}
        onChanged={refresh}
      />
    </Screen>
  );
}
