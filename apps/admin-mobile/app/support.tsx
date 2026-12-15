import { toQuery } from "@bseva/api-client";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { PullToRefresh } from "@/components/PullToRefresh";
import {
  avatarColor,
  CHAT_COLORS,
  errorMessage,
  initials,
  isOpenWork,
  reporterName,
  reporterTypeLabel,
  shortWhen,
  slaState,
  type ChatTicket,
  type SupportMeta,
  type TicketListResponse,
} from "@/components/support/chat";
import { SupportPriorityBadge } from "@/components/support/SupportPriorityBadge";
import { SupportStatusBadge } from "@/components/support/SupportStatusBadge";
import { EmptyState, ErrorBanner, LoadingBlock, Screen } from "@/components/ui";
import { apiClient } from "@/services/api";

type FilterId = "open" | "mine" | "unassigned" | "urgent" | "escalated_to_me" | "resolved" | "all";

const OPEN_WORK = ["open", "in_progress", "waiting_for_user", "escalated"];

/** Server query for each chip. status=active is all open work (open, in progress, waiting, escalated). */
const FILTER_PARAMS: Record<FilterId, Record<string, string>> = {
  open: { status: "active" },
  mine: { mine: "true", status: "active" },
  unassigned: { unassigned: "true", status: "active" },
  urgent: { priority: "urgent", status: "active" },
  escalated_to_me: { escalated_to_me: "true" },
  resolved: { status: "resolved" },
  all: {},
};
const OPEN_ONLY = new Set<FilterId>(["open", "mine", "unassigned", "urgent", "escalated_to_me"]);

function listPath(params: Record<string, string>) {
  return `/support/tickets${toQuery({ sort: "last_activity_at", dir: "desc", page_size: 100, ...params })}`;
}

function Chip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={{
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 999,
        backgroundColor: active ? CHAT_COLORS.navy : "#fff",
        borderWidth: 1,
        borderColor: active ? CHAT_COLORS.navy : "#D1D5DB",
      }}
    >
      <Text style={{ color: active ? "#fff" : "#111827", fontSize: 12, fontWeight: active ? "700" : "600" }}>{label}</Text>
    </Pressable>
  );
}

function InboxRow({ t, onPress }: { t: ChatTicket; onPress: () => void }) {
  const name = reporterName(t);
  const type = reporterTypeLabel(t);
  const unread = Number(t.unread_count || 0);
  const sla = slaState(t);
  const last = t.last_message;
  const preview = last?.body?.trim()
    ? `${last.author_kind === "agent" ? "You: " : last.author_kind === "bot" ? "Assistant: " : ""}${last.body.trim()}`
    : t.subject || "";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${t.subject || ""}${unread ? `, ${unread} unread` : ""}`}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 12,
        backgroundColor: pressed ? "#F9FAFB" : unread ? "#FFF7ED" : "#fff",
        borderLeftWidth: 3,
        borderLeftColor: unread ? CHAT_COLORS.saffron : "transparent",
        borderBottomWidth: 1,
        borderBottomColor: "#F3F4F6",
      })}
    >
      <View style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: avatarColor(t.reporter_public_id || name), alignItems: "center", justifyContent: "center" }}>
        <Text style={{ color: "#fff", fontWeight: "700" }}>{initials(name)}</Text>
      </View>
      <View style={{ flex: 1, gap: 3 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text style={{ flex: 1, color: "#111827", fontWeight: "700", fontSize: 15 }} numberOfLines={1}>
            {name}
            {type ? <Text style={{ color: CHAT_COLORS.grey, fontWeight: "500", fontSize: 12 }}>{`  ${type}`}</Text> : null}
          </Text>
          <Text style={{ color: unread ? CHAT_COLORS.saffron : CHAT_COLORS.grey, fontSize: 11 }}>{shortWhen(t.last_activity_at || t.created_at)}</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text style={{ flex: 1, color: unread ? "#111827" : CHAT_COLORS.grey, fontSize: 13, fontWeight: unread ? "600" : "400" }} numberOfLines={1}>
            {preview}
          </Text>
          {unread > 0 ? (
            <View style={{ minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, backgroundColor: CHAT_COLORS.saffron, alignItems: "center", justifyContent: "center" }}>
              <Text style={{ color: "#fff", fontSize: 11, fontWeight: "700" }}>{unread > 99 ? "99+" : unread}</Text>
            </View>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <SupportPriorityBadge priority={String(t.priority || "medium")} />
          <SupportStatusBadge status={String(t.status || "open")} />
          {sla && sla.level !== "ok" ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 999, backgroundColor: "#FEE2E2" }}>
              <Ionicons name="alarm-outline" size={11} color={CHAT_COLORS.danger} />
              <Text style={{ color: CHAT_COLORS.danger, fontSize: 10, fontWeight: "700" }}>{sla.label}</Text>
            </View>
          ) : null}
          {t.booking_number ? <Text style={{ color: CHAT_COLORS.grey, fontSize: 11 }}>{t.booking_number}</Text> : null}
        </View>
      </View>
    </Pressable>
  );
}

export default function SupportInbox() {
  const router = useRouter();
  const params = useLocalSearchParams<{ status?: string; filter?: string }>();
  const [filter, setFilter] = useState<FilterId>("open");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [focused, setFocused] = useState(true);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, [])
  );

  useEffect(() => {
    const p = String(params.filter || params.status || "");
    if (p === "resolved" || p === "all" || p === "mine" || p === "unassigned" || p === "urgent" || p === "open") setFilter(p);
  }, [params.filter, params.status]);

  useEffect(() => {
    const h = setTimeout(() => setQ(search.trim()), 350);
    return () => clearTimeout(h);
  }, [search]);

  const poll = focused ? 30_000 : false;

  const meta = useQuery({
    queryKey: ["support-meta"],
    queryFn: () => apiClient.api<SupportMeta>("/support/tickets/meta"),
    staleTime: 5 * 60_000,
  });
  const isSuper = !!meta.data?.me?.is_super_admin;

  // Counts for the header and chips (all tickets, no filters).
  const summary = useQuery({
    queryKey: ["support-tickets", "summary"],
    queryFn: () => apiClient.api<TicketListResponse>("/support/tickets?page_size=1"),
    refetchInterval: poll,
  });

  const list = useQuery({
    queryKey: ["support-tickets", "inbox", filter, q],
    queryFn: () => apiClient.api<TicketListResponse>(listPath({ ...FILTER_PARAMS[filter], ...(q ? { q } : {}) })),
    refetchInterval: poll,
    placeholderData: (prev) => prev,
  });

  // Old in-app live chats: only offered while any exist.
  const oldChats = useQuery({
    queryKey: ["support-conversations"],
    queryFn: () => apiClient.api<unknown[]>("/support/conversations"),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const hasOldChats = Array.isArray(oldChats.data) && oldChats.data.length > 0;

  const rows = useMemo(() => {
    const items = Array.isArray(list.data?.items) ? list.data.items : [];
    const filtered = OPEN_ONLY.has(filter) ? items.filter(isOpenWork) : items;
    return [...filtered].sort((a, b) => {
      const ta = new Date(a.last_activity_at || a.created_at || 0).getTime() || 0;
      const tb = new Date(b.last_activity_at || b.created_at || 0).getTime() || 0;
      return tb - ta;
    });
  }, [list.data, filter]);

  const counts = summary.data?.counts || {};
  const inbox = summary.data?.inbox || {};
  const openCount = OPEN_WORK.reduce((n, s) => n + Number(counts[s] || 0), 0);
  const slaRisk = rows.filter((t) => {
    const s = slaState(t);
    return s && s.level !== "ok";
  }).length;

  const chips: { id: FilterId; label: string }[] = [
    { id: "open", label: `Open ${openCount}` },
    { id: "mine", label: `Mine ${inbox.mine ?? 0}` },
    { id: "unassigned", label: `Unassigned ${inbox.unassigned ?? 0}` },
    { id: "urgent", label: "Urgent" },
    ...(isSuper ? [{ id: "escalated_to_me" as FilterId, label: `Escalated to me ${inbox.escalated_to_me ?? 0}` }] : []),
    { id: "resolved", label: `Resolved ${Number(counts.resolved || 0)}` },
    { id: "all", label: "All" },
  ];

  const subtitle = [`${openCount} open`, `${inbox.mine ?? 0} mine`, slaRisk ? `${slaRisk} SLA at risk` : "", inbox.unread ? `${inbox.unread} unread` : ""]
    .filter(Boolean)
    .join(" · ");

  return (
    <Screen watermark={false} style={{ backgroundColor: "#fff" }}>
      <SafeAreaView edges={["top"]} style={{ backgroundColor: CHAT_COLORS.navy }}>
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingVertical: 10, gap: 6 }}>
          <Pressable
            onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Back"
            style={{ minWidth: 36, minHeight: 44, justifyContent: "center" }}
          >
            <Ionicons name="chevron-back" size={24} color="#fff" />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={{ color: "#fff", fontWeight: "700", fontSize: 18 }}>Support Inbox</Text>
            <Text style={{ color: "rgba(255,255,255,0.75)", fontSize: 12 }} numberOfLines={1}>
              {summary.data ? subtitle : " "}
            </Text>
          </View>
          <Pressable
            onPress={() => router.push("/support/create")}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Create ticket"
            style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}
          >
            <Ionicons name="create-outline" size={24} color="#fff" />
          </Pressable>
        </View>
      </SafeAreaView>

      <View style={{ paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6, gap: 8, borderBottomWidth: 1, borderBottomColor: "#F3F4F6" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderColor: "#E5E7EB", borderRadius: 10, paddingHorizontal: 10, minHeight: 42, backgroundColor: "#F9FAFB" }}>
          <Ionicons name="search" size={16} color={CHAT_COLORS.grey} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Name, phone, ticket, booking"
            placeholderTextColor="#9CA3AF"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel="Search tickets"
            style={{ flex: 1, fontSize: 15, color: "#111827", paddingVertical: 8 }}
          />
          {search ? (
            <Pressable onPress={() => setSearch("")} hitSlop={8} accessibilityRole="button" accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={18} color={CHAT_COLORS.grey} />
            </Pressable>
          ) : null}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingVertical: 2 }} keyboardShouldPersistTaps="handled">
          {chips.map((c) => (
            <Chip key={c.id} label={c.label} active={filter === c.id} onPress={() => setFilter(c.id)} />
          ))}
        </ScrollView>
      </View>

      <FlatList
        data={rows}
        keyExtractor={(t) => t.id}
        keyboardShouldPersistTaps="handled"
        refreshControl={<PullToRefresh onRefresh={() => Promise.all([list.refetch(), summary.refetch(), oldChats.refetch()])} />}
        renderItem={({ item }) => <InboxRow t={item} onPress={() => router.push(`/support/${item.id}` as never)} />}
        ListHeaderComponent={
          list.error ? (
            <View style={{ padding: 12 }}>
              <ErrorBanner message={errorMessage(list.error, "Could not load the inbox")} />
            </View>
          ) : null
        }
        ListEmptyComponent={
          list.isLoading ? (
            <LoadingBlock />
          ) : list.error ? null : (
            <EmptyState
              title={q ? "No matching chats" : filter === "open" ? "Inbox zero" : "Nothing here"}
              subtitle={q ? "Try a name, phone number, ticket or booking number." : "New chats from customers and pujaris show up here."}
            />
          )
        }
        ListFooterComponent={
          <View style={{ padding: 16, gap: 10, alignItems: "center" }}>
            {(list.data?.total ?? 0) > rows.length && !OPEN_ONLY.has(filter) ? (
              <Text style={{ color: CHAT_COLORS.grey, fontSize: 12 }}>Showing the latest {rows.length}. Search to find older chats.</Text>
            ) : null}
            {hasOldChats ? (
              <Pressable onPress={() => router.push("/support/conversations")} accessibilityRole="link" hitSlop={8}>
                <Text style={{ color: CHAT_COLORS.grey, fontSize: 12, textDecorationLine: "underline" }}>Old live chats</Text>
              </Pressable>
            ) : null}
          </View>
        }
        contentContainerStyle={{ paddingBottom: 24 }}
      />
      <SafeAreaView edges={["bottom"]} />
    </Screen>
  );
}
