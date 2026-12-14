import { mapNotificationLinkToMobile } from "@bseva/config";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { Linking, Pressable, Text, View } from "react-native";
import { ChatAttachment } from "./ChatAttachment";
import { bubbleWhen, CHAT_COLORS, eventSide, isBot } from "./helpers";
import type { ChatCard, ChatEvent } from "./types";

function CardBlock({ card, dark }: { card: ChatCard; dark?: boolean }) {
  const fg = dark ? "#fff" : "#111827";
  const content = (
    <View
      style={{
        borderRadius: 10,
        borderWidth: 1,
        borderColor: dark ? "rgba(255,255,255,0.25)" : CHAT_COLORS.bubbleBorder,
        backgroundColor: dark ? "rgba(255,255,255,0.08)" : CHAT_COLORS.cream,
        padding: 10,
        gap: 2,
      }}
    >
      <Text style={{ color: fg, fontWeight: "700", fontSize: 13 }}>{card.title || ""}</Text>
      {card.subtitle ? <Text style={{ color: dark ? "rgba(255,255,255,0.8)" : CHAT_COLORS.grey, fontSize: 12 }}>{card.subtitle}</Text> : null}
    </View>
  );
  if (!card.link) return content;
  const link = card.link;
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => {
        if (/^https?:\/\//.test(link) && !link.includes("/admin/")) void Linking.openURL(link);
        else router.push(mapNotificationLinkToMobile(link, "admin") as never);
      }}
    >
      {content}
    </Pressable>
  );
}

/** One chat event, drawn per the contract: reporter left (white), staff right (navy), bot left
 * ("B-Seva Assistant"), internal notes yellow dashed, everything else a centered grey line. */
export function ChatMessage({ event, seen }: { event: ChatEvent; seen?: boolean }) {
  const side = eventSide(event);
  const body = String(event.body || "").trim();

  if (side === "system") {
    if (!body) return null;
    return (
      <View style={{ alignItems: "center", paddingVertical: 4, paddingHorizontal: 24 }}>
        <Text style={{ color: CHAT_COLORS.grey, fontSize: 11, textAlign: "center" }}>
          {body}
          {event.created_at ? ` · ${bubbleWhen(event.created_at)}` : ""}
        </Text>
      </View>
    );
  }

  if (side === "note") {
    const who = event.actor_name || event.author?.name || "Staff";
    const label =
      event.event_type === "call_note"
        ? "Call note"
        : event.event_type === "whatsapp_note"
          ? "WhatsApp note"
          : event.event_type === "email_note"
            ? "Email note"
            : "Internal note";
    return (
      <View
        style={{
          backgroundColor: CHAT_COLORS.noteBg,
          borderColor: CHAT_COLORS.noteBorder,
          borderWidth: 1,
          borderStyle: "dashed",
          borderRadius: 12,
          padding: 10,
          gap: 6,
          marginVertical: 2,
        }}
      >
        <Text style={{ color: CHAT_COLORS.noteText, fontSize: 12 }}>
          <Text style={{ fontWeight: "700" }}>{label}</Text> (customer can't see) · {who} · {bubbleWhen(event.created_at)}
        </Text>
        {body ? <Text style={{ color: CHAT_COLORS.noteText, fontSize: 14, lineHeight: 20 }}>{body}</Text> : null}
        {event.attachment ? <ChatAttachment attachment={event.attachment} /> : null}
      </View>
    );
  }

  const bot = isBot(event);
  // Staff (agents) on the right in navy; reporter and bot on the left in white.
  const mine = side === "staff" && !bot;
  const name = bot
    ? "B-Seva Assistant"
    : side === "staff"
      ? event.actor_name || event.author?.name || "B-Seva Support"
      : event.author?.name || event.actor_name || "Reporter";
  const fg = mine ? "#fff" : "#111827";
  const meta = mine ? "rgba(255,255,255,0.75)" : CHAT_COLORS.grey;
  const chips = Array.isArray(event.quick_replies) ? event.quick_replies.filter(Boolean) : [];

  return (
    <View style={{ alignItems: mine ? "flex-end" : "flex-start", marginVertical: 2 }}>
      <View
        style={{
          maxWidth: "85%",
          backgroundColor: mine ? CHAT_COLORS.navy : "#FFFFFF",
          borderWidth: mine ? 0 : 1,
          borderColor: CHAT_COLORS.bubbleBorder,
          borderRadius: 14,
          borderBottomRightRadius: mine ? 4 : 14,
          borderBottomLeftRadius: mine ? 14 : 4,
          paddingHorizontal: 12,
          paddingVertical: 9,
          gap: 6,
        }}
      >
        {bot ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Ionicons name="sparkles" size={12} color={CHAT_COLORS.saffron} />
            <Text style={{ color: CHAT_COLORS.saffron, fontWeight: "700", fontSize: 11 }}>B-Seva Assistant</Text>
          </View>
        ) : null}
        {event.event_type === "resolution_added" ? (
          <Text style={{ color: mine ? "#86EFAC" : "#15803D", fontWeight: "700", fontSize: 11 }}>Resolution</Text>
        ) : null}
        {event.attachment ? <ChatAttachment attachment={event.attachment} dark={mine} /> : null}
        {event.card ? <CardBlock card={event.card} dark={mine} /> : null}
        {body ? <Text style={{ color: fg, fontSize: 15, lineHeight: 21 }}>{body}</Text> : null}
        <Text style={{ color: meta, fontSize: 11 }}>
          {bot ? "" : `${name} · `}
          {bubbleWhen(event.created_at)}
          {mine && seen ? " · Seen ✓✓" : ""}
        </Text>
      </View>
      {chips.length ? (
        // Quick-reply chips are offered to the reporter; admins see them but tapping does nothing here.
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6, maxWidth: "85%" }}>
          {chips.map((c, i) => (
            <View
              key={`${c}-${i}`}
              style={{ borderWidth: 1, borderColor: CHAT_COLORS.saffron, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}
            >
              <Text style={{ color: CHAT_COLORS.saffron, fontSize: 12, fontWeight: "600" }}>{c}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
