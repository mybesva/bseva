import { SUPPORT_CATEGORIES, SUPPORT_ESCALATIONS, SUPPORT_PRIORITIES, SUPPORT_RESOLUTIONS, TICKET_STATUSES } from "@bseva/config";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AppText, ErrorBanner, Field, PrimaryButton, SuccessBanner } from "@/components/ui";
import { STATUS_LABELS } from "@/lib/supportLabels";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { SupportPriorityBadge } from "../SupportPriorityBadge";
import { SupportStatusBadge } from "../SupportStatusBadge";
import {
  avatarColor,
  CHAT_COLORS,
  dateLabel,
  errorMessage,
  errorStatus,
  initials,
  monthYear,
  optionsOr,
  prettyToken,
  reporterName,
  reporterTypeLabel,
  rupees,
  shortWhen,
} from "./helpers";
import type { ChatTicket, IdLabel, SupportMeta, TicketListResponse } from "./types";

const SUPER_LOCK_MSG =
  "This ticket is escalated to the Super Admin. Only a Super Admin can change it; you can still reply and add internal notes.";

export function whatsappUrl(phone?: string | null): string | null {
  let digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 10) digits = `91${digits}`;
  return `https://wa.me/${digits}`;
}

export function callReporter(phone?: string | null) {
  const p = String(phone || "").replace(/[^\d+]/g, "");
  if (p) void Linking.openURL(`tel:${p}`);
}

/** A row like "Status ........ Open ⌄" that opens a bottom list. */
function RowSelect({
  label,
  value,
  options,
  onChange,
  disabled,
  valueColor,
}: {
  label: string;
  value: string;
  options: IdLabel[];
  onChange: (id: string) => void;
  disabled?: boolean;
  valueColor?: string;
}) {
  const { colors } = useAppTheme();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.id === value);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${current?.label || "None"}`}
        accessibilityState={{ disabled: !!disabled }}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          borderWidth: 1,
          borderColor: CHAT_COLORS.bubbleBorder,
          borderRadius: 10,
          paddingHorizontal: 12,
          minHeight: 46,
          backgroundColor: "#fff",
          opacity: disabled ? 0.55 : 1,
        }}
      >
        <Text style={{ flex: 1, color: "#111827", fontSize: 14 }}>{label}</Text>
        <Text style={{ color: valueColor || "#111827", fontWeight: "700", fontSize: 14, maxWidth: "60%" }} numberOfLines={1}>
          {current?.label || "—"}
        </Text>
        <Ionicons name="chevron-down" size={16} color={CHAT_COLORS.grey} style={{ marginLeft: 4 }} />
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, justifyContent: "flex-end" }}>
          <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.4)" }} onPress={() => setOpen(false)} />
          <View style={{ maxHeight: "60%", backgroundColor: colors.background, borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16, gap: 8 }}>
            <AppText variant="h3">{label}</AppText>
            <ScrollView style={{ flexGrow: 0, flexShrink: 1 }}>
              {options.map((o) => {
                const active = o.id === value;
                return (
                  <Pressable
                    key={o.id || "__none__"}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      setOpen(false);
                      if (o.id !== value) onChange(o.id);
                    }}
                    style={{
                      paddingVertical: 14,
                      paddingHorizontal: 10,
                      borderRadius: 8,
                      backgroundColor: active ? colors.primary : "transparent",
                      borderBottomWidth: 0.5,
                      borderBottomColor: colors.border,
                    }}
                  >
                    <AppText color={active ? colors.primaryForeground : colors.foreground} style={{ fontWeight: active ? "700" : "400" }}>
                      {o.label}
                    </AppText>
                  </Pressable>
                );
              })}
            </ScrollView>
            <SafeAreaView edges={["bottom"]}>
              <PrimaryButton title="Close" variant="outline" onPress={() => setOpen(false)} />
            </SafeAreaView>
          </View>
        </View>
      </Modal>
    </>
  );
}

function SectionTitle({ children }: { children: string }) {
  return <Text style={{ color: CHAT_COLORS.grey, fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.4 }}>{children}</Text>;
}

const PRIORITY_COLOR: Record<string, string> = { urgent: "#DC2626", high: "#EA580C", medium: "#2563EB", low: "#64748B" };

export function DetailsSheet({
  visible,
  onClose,
  ticket,
  meta,
  onChanged,
}: {
  visible: boolean;
  onClose: () => void;
  ticket: ChatTicket;
  meta?: SupportMeta;
  onChanged: () => Promise<unknown> | void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [panel, setPanel] = useState<"" | "escalate" | "resolve" | "handback">("");
  const [escTo, setEscTo] = useState("super_admin");
  const [escReason, setEscReason] = useState("");
  const [escAction, setEscAction] = useState("");
  const [resType, setResType] = useState("information_provided");
  const [resDetails, setResDetails] = useState("");
  const [handbackAgent, setHandbackAgent] = useState("");

  useEffect(() => {
    if (!visible) {
      setError(null);
      setSuccess(null);
      setPanel("");
    }
  }, [visible]);

  const isSuper = !!meta?.me?.is_super_admin;
  const escalatedToSuper = ticket.status === "escalated" && ticket.escalated_to === "super_admin";
  const locked = escalatedToSuper && !isSuper;
  const status = String(ticket.status || "open");
  const closed = status === "resolved" || status === "closed";

  const statuses = optionsOr(meta?.statuses, TICKET_STATUSES.map((s) => ({ id: s, label: STATUS_LABELS[s] || prettyToken(s) })));
  const priorities = optionsOr(meta?.priorities, SUPPORT_PRIORITIES.map((p) => ({ ...p })));
  const categories = optionsOr(meta?.categories, SUPPORT_CATEGORIES.map((c) => ({ ...c })));
  const resolutionTypes = optionsOr(meta?.resolution_types, SUPPORT_RESOLUTIONS.map((r) => ({ ...r })));
  const teamsRaw = optionsOr(meta?.escalation_teams, [{ id: "super_admin", label: "Super Admin" }, ...SUPPORT_ESCALATIONS.map((e) => ({ ...e }))]);
  const teams = [...teamsRaw.filter((t) => t.id === "super_admin"), ...teamsRaw.filter((t) => t.id !== "super_admin")];
  const agents = (meta?.agents || []).map((a) => ({ id: a.id, label: a.name || a.email || "Agent" }));
  const agentOptions: IdLabel[] = [{ id: "", label: "Unassigned" }, ...agents];
  if (ticket.assigned_admin_id && !agents.some((a) => a.id === ticket.assigned_admin_id)) {
    agentOptions.push({ id: ticket.assigned_admin_id, label: ticket.assigned_agent_name || "Assigned agent" });
  }

  const pastKey = ticket.reporter_public_id || ticket.reporter_phone || "";
  const past = useQuery({
    queryKey: ["support-past-tickets", pastKey],
    enabled: visible && !!pastKey,
    queryFn: () =>
      apiClient.api<TicketListResponse>(
        `/support/tickets?q=${encodeURIComponent(pastKey)}&sort=last_activity_at&dir=desc&page_size=10`
      ),
  });
  const pastRows = (past.data?.items || []).filter((t) => t.id !== ticket.id);

  async function run(path: string, method: "PATCH" | "POST", body: Record<string, unknown>, done: string) {
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await apiClient.api(path, { method, body: JSON.stringify(body) });
      await onChanged();
      setSuccess(done);
      return true;
    } catch (e: unknown) {
      setError(errorStatus(e) === 403 ? errorMessage(e, SUPER_LOCK_MSG) : errorMessage(e, "Update failed"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const tid = encodeURIComponent(ticket.id);
  const patch = (body: Record<string, unknown>, done = "Saved.") => run(`/support/tickets/${tid}`, "PATCH", body, done);

  const name = reporterName(ticket);
  const wa = whatsappUrl(ticket.reporter_phone);
  const booking = ticket.booking;
  const settlement = booking?.settlement;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={{ flex: 1, justifyContent: "flex-end" }}>
          <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.35)" }} onPress={onClose} accessibilityLabel="Close details" />
          <View style={{ maxHeight: "88%", backgroundColor: CHAT_COLORS.cream, borderTopLeftRadius: 18, borderTopRightRadius: 18 }}>
            <View style={{ alignItems: "center", paddingTop: 8 }}>
              <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: "#D1D5DB" }} />
            </View>
            <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
              {/* Reporter */}
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: avatarColor(ticket.reporter_public_id || name), alignItems: "center", justifyContent: "center" }}>
                  <Text style={{ color: "#fff", fontWeight: "700" }}>{initials(name)}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontWeight: "700", fontSize: 16, color: "#111827" }}>{name}</Text>
                  <Text style={{ color: CHAT_COLORS.grey, fontSize: 12 }}>
                    {[reporterTypeLabel(ticket), ticket.reporter_public_id, ticket.reporter_since ? `since ${monthYear(ticket.reporter_since)}` : ""]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                  {ticket.reporter_phone ? <Text style={{ color: CHAT_COLORS.grey, fontSize: 12 }}>{ticket.reporter_phone}</Text> : null}
                </View>
                <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
                  <Ionicons name="close" size={24} color={CHAT_COLORS.grey} />
                </Pressable>
              </View>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  disabled={!ticket.reporter_phone}
                  onPress={() => callReporter(ticket.reporter_phone)}
                  style={{ flex: 1, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center", minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: CHAT_COLORS.bubbleBorder, backgroundColor: "#fff", opacity: ticket.reporter_phone ? 1 : 0.5 }}
                >
                  <Ionicons name="call" size={16} color={CHAT_COLORS.navy} />
                  <Text style={{ fontWeight: "700", color: CHAT_COLORS.navy }}>Call</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={!wa}
                  onPress={() => wa && void Linking.openURL(wa)}
                  style={{ flex: 1, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center", minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: CHAT_COLORS.bubbleBorder, backgroundColor: "#fff", opacity: wa ? 1 : 0.5 }}
                >
                  <Ionicons name="logo-whatsapp" size={16} color="#16A34A" />
                  <Text style={{ fontWeight: "700", color: CHAT_COLORS.navy }}>WhatsApp</Text>
                </Pressable>
              </View>

              <View style={{ flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <Text style={{ color: CHAT_COLORS.grey, fontSize: 12 }}>{ticket.ticket_number}</Text>
                <SupportStatusBadge status={status} />
                <SupportPriorityBadge priority={String(ticket.priority || "medium")} />
              </View>

              {locked ? (
                <View style={{ backgroundColor: CHAT_COLORS.noteBg, borderRadius: 10, padding: 10 }}>
                  <Text style={{ color: CHAT_COLORS.noteText, fontSize: 13 }}>{SUPER_LOCK_MSG}</Text>
                </View>
              ) : null}
              {status === "escalated" && ticket.escalated_to ? (
                <Text style={{ color: CHAT_COLORS.grey, fontSize: 12 }}>
                  Escalated to {ticket.escalated_to_label || prettyToken(ticket.escalated_to)}
                  {ticket.escalation_reason ? ` — ${ticket.escalation_reason}` : ""}
                </Text>
              ) : null}

              <ErrorBanner message={error} />
              <SuccessBanner message={success} />

              {/* Super Admin hand-back */}
              {isSuper && escalatedToSuper ? (
                <View style={{ gap: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: CHAT_COLORS.saffron, backgroundColor: "#FFF7ED" }}>
                  <Text style={{ fontWeight: "700", color: CHAT_COLORS.navy }}>Escalated to you</Text>
                  <Text style={{ color: CHAT_COLORS.grey, fontSize: 12 }}>Hand it back to an agent when you're done; it goes back to In progress.</Text>
                  {panel === "handback" ? (
                    <>
                      <RowSelect label="Agent" value={handbackAgent} options={[{ id: "", label: "Choose an agent" }, ...agents]} onChange={setHandbackAgent} />
                      <PrimaryButton
                        title="Hand back to agent"
                        variant="navy"
                        loading={busy}
                        disabled={!handbackAgent}
                        onPress={() =>
                          void patch({ status: "in_progress", assigned_admin_id: handbackAgent }, "Handed back to the agent.").then((ok) => ok && setPanel(""))
                        }
                      />
                    </>
                  ) : (
                    <PrimaryButton
                      title="Hand back to an agent"
                      variant="navy"
                      onPress={() => {
                        setHandbackAgent(ticket.assigned_admin_id || "");
                        setPanel("handback");
                      }}
                    />
                  )}
                </View>
              ) : null}

              <RowSelect label="Status" value={status} options={statuses} disabled={busy || locked} onChange={(v) => void patch({ status: v })} />
              <RowSelect
                label="Priority"
                value={String(ticket.priority || "medium")}
                options={priorities}
                valueColor={PRIORITY_COLOR[String(ticket.priority || "medium")]}
                disabled={busy || locked}
                onChange={(v) => void patch({ priority: v })}
              />
              <RowSelect
                label="Agent"
                value={String(ticket.assigned_admin_id || "")}
                options={agentOptions}
                disabled={busy || locked}
                onChange={(v) => void patch(v ? { assigned_admin_id: v } : { unassign: true })}
              />
              <RowSelect label="Category" value={String(ticket.category || "other")} options={categories} disabled={busy || locked} onChange={(v) => void patch({ category: v })} />

              {/* Booking */}
              {booking ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    onClose();
                    router.push(`/booking/${booking.id}` as never);
                  }}
                  style={{ borderRadius: 12, borderWidth: 1, borderColor: "#FED7AA", backgroundColor: "#FFF7ED", padding: 12, gap: 2 }}
                >
                  <Text style={{ fontWeight: "700", color: "#111827" }}>{booking.service_name || "Booking"}</Text>
                  <Text style={{ color: CHAT_COLORS.grey, fontSize: 12 }}>
                    {[booking.booking_number, dateLabel(booking.booking_date), String(booking.start_time || "").slice(0, 5), prettyToken(booking.status)].filter(Boolean).join(" · ")}
                  </Text>
                  {booking.location_label ? <Text style={{ color: CHAT_COLORS.grey, fontSize: 12 }}>{booking.location_label}</Text> : null}
                  {settlement ? (
                    <Text style={{ color: CHAT_COLORS.navy, fontSize: 12, marginTop: 4 }}>
                      Settlement: {prettyToken(settlement.status)}
                      {settlement.settlement_amount_paise != null ? ` · ${rupees(settlement.settlement_amount_paise)}` : ""}
                      {settlement.samagri_kit_paise ? ` · kit ${rupees(settlement.samagri_kit_paise)}` : ""}
                      {settlement.payment_reference ? ` · UTR ${settlement.payment_reference}` : ""}
                      {settlement.settled_at || settlement.paid_offline_on
                        ? ` · paid ${dateLabel(settlement.settled_at || settlement.paid_offline_on)}`
                        : settlement.due_date
                          ? ` · due ${dateLabel(settlement.due_date)}`
                          : ""}
                    </Text>
                  ) : null}
                </Pressable>
              ) : (
                <Text style={{ color: CHAT_COLORS.grey, fontSize: 12 }}>No booking linked.</Text>
              )}

              {/* Escalate */}
              {!closed && !escalatedToSuper ? (
                panel === "escalate" ? (
                  <View style={{ gap: 8, padding: 12, borderRadius: 12, backgroundColor: "#fff", borderWidth: 1, borderColor: CHAT_COLORS.bubbleBorder }}>
                    <SectionTitle>Escalate</SectionTitle>
                    <RowSelect label="Escalate to" value={escTo} options={teams} onChange={setEscTo} />
                    <Field label="Reason (at least 5 characters)" value={escReason} onChangeText={setEscReason} multiline />
                    <Field label="Required action (optional)" value={escAction} onChangeText={setEscAction} />
                    <PrimaryButton
                      title="Escalate"
                      loading={busy}
                      disabled={escReason.trim().length < 5 || locked}
                      onPress={() =>
                        void run(
                          `/support/tickets/${tid}/escalate`,
                          "POST",
                          { escalated_to: escTo, reason: escReason.trim(), required_action: escAction.trim() || undefined },
                          "Escalated."
                        ).then((ok) => {
                          if (ok) {
                            setPanel("");
                            setEscReason("");
                            setEscAction("");
                          }
                        })
                      }
                    />
                    <PrimaryButton title="Cancel" variant="ghost" onPress={() => setPanel("")} />
                  </View>
                ) : null
              ) : null}

              {/* Resolve */}
              {!closed && panel === "resolve" ? (
                <View style={{ gap: 8, padding: 12, borderRadius: 12, backgroundColor: "#fff", borderWidth: 1, borderColor: CHAT_COLORS.bubbleBorder }}>
                  <SectionTitle>Resolve</SectionTitle>
                  <RowSelect label="Resolution" value={resType} options={resolutionTypes} onChange={setResType} />
                  <Field label="Details for the customer (at least 5 characters)" value={resDetails} onChangeText={setResDetails} multiline />
                  <PrimaryButton
                    title="Resolve ticket"
                    loading={busy}
                    disabled={resDetails.trim().length < 5 || locked}
                    onPress={() =>
                      void run(
                        `/support/tickets/${tid}/resolve`,
                        "POST",
                        { resolution_type: resType, resolution_details: resDetails.trim() },
                        "Ticket resolved."
                      ).then((ok) => {
                        if (ok) {
                          setPanel("");
                          setResDetails("");
                        }
                      })
                    }
                  />
                  <PrimaryButton title="Cancel" variant="ghost" onPress={() => setPanel("")} />
                </View>
              ) : null}

              {!closed && panel === "" ? (
                <View style={{ flexDirection: "row", gap: 8 }}>
                  {!escalatedToSuper ? (
                    <Pressable
                      accessibilityRole="button"
                      disabled={locked}
                      onPress={() => setPanel("escalate")}
                      style={{ flex: 1, minHeight: 46, borderRadius: 10, borderWidth: 1, borderColor: "#FCA5A5", backgroundColor: "#fff", alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 6 }}
                    >
                      <Ionicons name="arrow-up-circle-outline" size={18} color={CHAT_COLORS.danger} />
                      <Text style={{ color: CHAT_COLORS.danger, fontWeight: "700" }}>Escalate</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    disabled={locked}
                    onPress={() => setPanel("resolve")}
                    style={{ flex: 1, minHeight: 46, borderRadius: 10, borderWidth: 1, borderColor: "#86EFAC", backgroundColor: "#fff", alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 6, opacity: locked ? 0.55 : 1 }}
                  >
                    <Ionicons name="checkmark" size={18} color="#15803D" />
                    <Text style={{ color: "#15803D", fontWeight: "700" }}>Resolve ticket</Text>
                  </Pressable>
                </View>
              ) : null}
              {closed ? (
                <PrimaryButton
                  title="Reopen"
                  variant="outline"
                  loading={busy}
                  onPress={() => void run(`/support/tickets/${tid}/reopen`, "POST", {}, "Reopened.")}
                />
              ) : null}

              {/* Past tickets */}
              <SectionTitle>Past tickets</SectionTitle>
              {past.isLoading ? <Text style={{ color: CHAT_COLORS.grey, fontSize: 12 }}>Loading…</Text> : null}
              {!past.isLoading && pastRows.length === 0 ? <Text style={{ color: CHAT_COLORS.grey, fontSize: 12 }}>No other tickets from {name}.</Text> : null}
              {pastRows.map((p) => (
                <Pressable
                  key={p.id}
                  accessibilityRole="button"
                  onPress={() => {
                    onClose();
                    router.push(`/support/${p.id}` as never);
                  }}
                  style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, borderBottomWidth: 0.5, borderBottomColor: CHAT_COLORS.bubbleBorder }}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: "#111827", fontSize: 13, fontWeight: "600" }} numberOfLines={1}>
                      {p.subject || p.ticket_number}
                    </Text>
                    <Text style={{ color: CHAT_COLORS.grey, fontSize: 11 }}>
                      {[p.ticket_number, shortWhen(p.last_activity_at || p.created_at)].filter(Boolean).join(" · ")}
                    </Text>
                  </View>
                  <SupportStatusBadge status={String(p.status || "open")} />
                </Pressable>
              ))}
            </ScrollView>
            <SafeAreaView edges={["bottom"]} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
