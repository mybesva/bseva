import { Ionicons } from "@expo/vector-icons";
import { CUSTOMER_SUPPORT_CATS, PUJARI_SUPPORT_CATS, isPujariRole } from "@bseva/config";
import type { UploadFile } from "@bseva/api-client";
import { radius } from "@bseva/tokens";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { PickedMedia } from "@/components/MediaPicker";
import { AppText, ErrorBanner, PrimaryButton } from "@/components/ui";
import { useAuth } from "@/providers/AuthProvider";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { apiErrorMessage } from "@/utils/userMessage";
import { AttachSheet, PendingAttachment, TopicChip } from "./SupportChatKit";
import { SUPPORT_CHATS_KEY } from "./SupportChatList";
import { CHAT_COLORS, categoryLabel, chatDate, prepareAttachment, supportBasePath } from "./supportChat";

const MIN_CHARS = 10;
const BOOKINGS_SHOWN = 5;

type BookingRow = { id: string; booking_number?: unknown; service_name?: unknown; booking_date?: unknown; start_time?: unknown; status?: unknown };

function BookingOption({
  title,
  subtitle,
  active,
  onPress,
}: {
  title: string;
  subtitle?: string;
  active: boolean;
  onPress: () => void;
}) {
  const { colors } = useAppTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected: active }}
      style={{
        borderWidth: active ? 1.5 : 1,
        borderColor: active ? CHAT_COLORS.saffron : CHAT_COLORS.bubbleBorder,
        backgroundColor: colors.card,
        borderRadius: radius.md,
        paddingHorizontal: 12,
        paddingVertical: 10,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
      }}
    >
      <View style={{ flex: 1 }}>
        <AppText numberOfLines={1} style={{ fontWeight: "700", fontSize: 15 }}>
          {title}
        </AppText>
        {subtitle ? (
          <AppText variant="small" numberOfLines={1} color={colors.mutedForeground} style={{ fontSize: 12 }}>
            {subtitle}
          </AppText>
        ) : null}
      </View>
      {active ? <Ionicons name="checkmark-circle" size={20} color={CHAT_COLORS.saffron} /> : null}
    </Pressable>
  );
}

/** Start a chat: topic, optional booking, first message, optional photo/PDF. Opens the chat when sent. */
export function NewSupportChat({ bookingId: initialBooking, category: initialCategory }: { bookingId?: string; category?: string }) {
  const { t, lang } = useI18n();
  const { colors } = useAppTheme();
  const router = useRouter();
  const qc = useQueryClient();
  const { user } = useAuth();
  const base = supportBasePath(user?.role);
  const cats: string[] = isPujariRole(user?.role) ? [...PUJARI_SUPPORT_CATS] : [...CUSTOMER_SUPPORT_CATS];
  const [category, setCategory] = useState<string>(
    initialCategory && cats.includes(initialCategory) ? initialCategory : cats[0],
  );
  const [bookingId, setBookingId] = useState<string>(initialBooking || "");
  const [showAll, setShowAll] = useState(false);
  const [message, setMessage] = useState("");
  const [tried, setTried] = useState(false);
  const [file, setFile] = useState<UploadFile | null>(null);
  const [sheet, setSheet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bookingsQ = useQuery({ queryKey: ["bookings"], queryFn: () => apiClient.listBookings() });
  const bookings = (bookingsQ.data || []) as unknown as BookingRow[];

  const shown = useMemo(() => {
    if (showAll || bookings.length <= BOOKINGS_SHOWN) return bookings;
    const head = bookings.slice(0, BOOKINGS_SHOWN);
    const picked = bookings.find((b) => String(b.id) === bookingId);
    return picked && !head.includes(picked) ? [picked, ...head.slice(0, BOOKINGS_SHOWN - 1)] : head;
  }, [bookings, showAll, bookingId]);

  const tooShort = message.trim().length < MIN_CHARS;

  async function onPicked(picked: PickedMedia) {
    const out = await prepareAttachment(picked);
    if ("error" in out) {
      Alert.alert(t(out.error));
      return;
    }
    setFile(out.file);
  }

  async function send() {
    setTried(true);
    if (tooShort || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await apiClient.startSupportChat({
        category,
        description: message.trim(),
        related_booking_id: bookingId || undefined,
      });
      if (file) {
        try {
          await apiClient.uploadSupportAttachment(String(created.id), file);
        } catch (e: unknown) {
          Alert.alert(apiErrorMessage(t, e, "mobile.uploadFailed"));
        }
      }
      void qc.invalidateQueries({ queryKey: SUPPORT_CHATS_KEY });
      router.replace(`${base}/${created.id}` as never);
    } catch (e: unknown) {
      setError(apiErrorMessage(t, e, "mobile.failed"));
    } finally {
      setBusy(false);
    }
  }

  const label = { color: colors.foreground, fontWeight: "700" as const, fontSize: 15 };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
        <ErrorBanner message={error} />
        <Text style={label}>{t("chat.topicQuestion")}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {cats.map((c) => (
            <TopicChip key={c} label={categoryLabel(t, c)} active={category === c} onPress={() => setCategory(c)} />
          ))}
        </View>

        {bookings.length > 0 ? (
          <>
            <Text style={[label, { marginTop: 8 }]}>{t("chat.bookingQuestion")}</Text>
            <View style={{ gap: 8 }}>
              {shown.map((b) => {
                const when = [chatDate(String(b.booking_date || ""), lang), String(b.start_time || "").slice(0, 5)]
                  .filter(Boolean)
                  .join(", ");
                return (
                  <BookingOption
                    key={String(b.id)}
                    title={String(b.service_name || b.booking_number || "")}
                    subtitle={[String(b.booking_number || ""), when].filter(Boolean).join(" · ")}
                    active={bookingId === String(b.id)}
                    onPress={() => setBookingId(String(b.id))}
                  />
                );
              })}
              {!showAll && bookings.length > BOOKINGS_SHOWN ? (
                <PrimaryButton title={t("common.viewAll")} variant="ghost" onPress={() => setShowAll(true)} />
              ) : null}
              <BookingOption title={t("chat.noBooking")} active={!bookingId} onPress={() => setBookingId("")} />
            </View>
          </>
        ) : null}

        <Text style={[label, { marginTop: 8 }]}>{t("chat.messageLabel")}</Text>
        <TextInput
          value={message}
          onChangeText={setMessage}
          multiline
          maxLength={5000}
          placeholder={t("chat.messagePlaceholder")}
          placeholderTextColor={colors.mutedForeground}
          accessibilityLabel={t("chat.messageLabel")}
          textAlignVertical="top"
          style={{
            minHeight: 130,
            backgroundColor: colors.input,
            borderRadius: radius.md,
            borderWidth: 1,
            borderColor: tried && tooShort ? colors.destructive : CHAT_COLORS.bubbleBorder,
            padding: 12,
            color: colors.foreground,
            fontSize: 16,
          }}
        />
        <AppText variant="small" color={tried && tooShort ? colors.destructive : colors.mutedForeground} style={{ fontSize: 12 }}>
          {t("chat.messageHint")}
        </AppText>

        {file ? (
          <PendingAttachment name={file.name} onRemove={() => setFile(null)} />
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Pressable
              onPress={() => setSheet(true)}
              accessibilityRole="button"
              accessibilityLabel={t("chat.attach")}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                borderWidth: 1,
                borderColor: CHAT_COLORS.bubbleBorder,
                borderRadius: radius.md,
                paddingHorizontal: 12,
                minHeight: 40,
                backgroundColor: colors.card,
              }}
            >
              <Ionicons name="attach" size={18} color={colors.navy} />
              <Text style={{ color: colors.foreground, fontWeight: "600" }}>{t("chat.attach")}</Text>
            </Pressable>
            <AppText variant="small" color={colors.mutedForeground} style={{ flex: 1, fontSize: 12 }}>
              {t("chat.attachOptional")}
            </AppText>
          </View>
        )}
      </ScrollView>
      <SafeAreaView edges={["bottom"]} style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 }}>
        <PrimaryButton title={t("chat.send")} loading={busy} onPress={() => void send()} />
      </SafeAreaView>
      <AttachSheet visible={sheet} onClose={() => setSheet(false)} onPicked={(f) => void onPicked(f)} />
    </KeyboardAvoidingView>
  );
}
