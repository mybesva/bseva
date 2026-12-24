import { formatDisplayDate } from "@bseva/locales";
import { adminBookingCanAssign, adminBookingDisplayStatus, displayTokenLabel, rupees } from "@bseva/config";
import type { AssignablePujari } from "@bseva/config";
import type { Booking } from "@bseva/types";
import { useLocalSearchParams } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Alert, ScrollView, View } from "react-native";
import { AdminFormModal } from "@/components/admin/AdminFormModal";
import { AssignPujariPicker, type AvailablePujarisResponse } from "@/components/admin/AssignPujariPicker";
import { PujaTitle } from "@/components/PujaTitle";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, ErrorBanner, Field, LoadingBlock, PrimaryButton, Screen, StatusBadge } from "@/components/ui";
import { useAdmin } from "@/providers/AdminProvider";
import { apiClient } from "@/services/api";
import { useI18n } from "@/providers/I18nProvider";
import { useAppTheme } from "@/theme/ThemeContext";

/** Under way or closed: there is nothing to assign, so the Assign section is not shown at all. */
const ASSIGN_HIDDEN_STATUSES = ["in_progress", "completed", "cancelled"];

/** Same minimum as the server (AdminOverrideIn.reason). */
const MIN_OVERRIDE_REASON = 5;

type OverrideAction = "start" | "complete";

const OVERRIDE_COPY: Record<OverrideAction, { button: string; confirm: string; done: string; explain: string; doneStatus: string }> = {
  start: {
    button: "Start Puja (Override)",
    confirm: "Confirm Start",
    done: "Puja started",
    doneStatus: "In Progress",
    explain:
      "moves to In Progress without the customer's start OTP. Use this only when the pujari cannot start the puja in the app.",
  },
  complete: {
    button: "Complete Puja (Override)",
    confirm: "Confirm Completion",
    done: "Puja completed",
    doneStatus: "Completed",
    explain:
      "is marked Completed without the customer's completion OTP. The pujari's settlement and notifications follow as for a normal completion.",
  },
};

/** Admin override the server allows: start a confirmed booking, complete one in progress (both need a pujari). */
function overrideFor(b: Booking): OverrideAction | null {
  if (!b.pujari_id) return null;
  if (b.status === "confirmed") return "start";
  if (b.status === "in_progress") return "complete";
  return null;
}

export default function AdminBookingDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useI18n();
  const { can } = useAdmin();
  const { colors } = useAppTheme();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["booking", id], queryFn: () => apiClient.getBooking(id), enabled: !!id });
  // Cancelled, completed, in-progress, unpaid and past bookings cannot take a pujari: don't offer the picker.
  const canAssign = q.data ? adminBookingCanAssign(q.data as Booking) : false;
  const available = useQuery({
    queryKey: ["available-pujaris", id],
    queryFn: () => apiClient.api<AvailablePujarisResponse>(`/admin/bookings/${id}/available-pujaris`),
    enabled: !!id && can("manage_bookings") && canAssign,
  });
  const [selected, setSelected] = useState<AssignablePujari | null>(null);
  const [force, setForce] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The sheet keeps showing the last action while it slides closed.
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [override, setOverride] = useState<OverrideAction>("start");
  const [overrideReason, setOverrideReason] = useState("");
  const [overrideReasonError, setOverrideReasonError] = useState<string | null>(null);
  const [overrideError, setOverrideError] = useState<string | null>(null);
  const [overrideBusy, setOverrideBusy] = useState(false);
  const b = q.data as Booking | undefined;

  // The server refused the pujari list (e.g. the puja started meanwhile): this screen is out of date, reload it.
  const refetchBooking = q.refetch;
  useEffect(() => {
    if (available.error) void refetchBooking();
  }, [available.error, refetchBooking]);

  function requestAssign() {
    if (!selected) {
      setError("Select a pujari from the list.");
      return;
    }
    if (selected.schedule_conflict && !force) {
      Alert.alert(
        "Schedule conflict",
        `${selected.name || "This pujari"} has another confirmed booking around this time (including buffer time). Assign anyway?`,
        [{ text: "Cancel", style: "cancel" }, { text: "Assign anyway", onPress: () => void assign(selected, true) }],
      );
      return;
    }
    void assign(selected, force);
  }

  async function assign(pujari: AssignablePujari, forceAssign: boolean) {
    setBusy(true);
    setError(null);
    try {
      await apiClient.api(`/admin/bookings/${id}/assign`, {
        method: "POST",
        body: JSON.stringify({ pujari_id: pujari.id, force_assign: forceAssign }),
      });
      setSelected(null);
      await Promise.all([q.refetch(), available.refetch()]);
      await qc.invalidateQueries({ queryKey: ["admin-bookings"] });
      Alert.alert(
        "Pujari assigned",
        `${pujari.name || "The pujari"} has been assigned to ${b?.booking_number || "this booking"} and asked to accept it.`,
      );
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Assign failed");
      // The booking may have moved on (started, cancelled …): show what the server has now.
      void q.refetch();
    } finally {
      setBusy(false);
    }
  }

  function openOverride(action: OverrideAction) {
    setOverride(action);
    setOverrideOpen(true);
    setOverrideReason("");
    setOverrideReasonError(null);
    setOverrideError(null);
  }

  function closeOverride() {
    if (overrideBusy) return;
    setOverrideOpen(false);
  }

  async function submitOverride() {
    const action = override;
    const reason = overrideReason.trim();
    if (reason.length < MIN_OVERRIDE_REASON) {
      setOverrideReasonError(`Enter a reason of at least ${MIN_OVERRIDE_REASON} characters.`);
      return;
    }
    setOverrideBusy(true);
    setOverrideReasonError(null);
    setOverrideError(null);
    try {
      await apiClient.api(`/bookings/${id}/admin/${action}`, { method: "POST", body: JSON.stringify({ reason }) });
    } catch (e: unknown) {
      setOverrideError(e instanceof Error ? e.message : "Could not update the booking");
      setOverrideBusy(false);
      void q.refetch();
      return;
    }
    setOverrideBusy(false);
    setOverrideOpen(false);
    await q.refetch();
    await qc.invalidateQueries({ queryKey: ["admin-bookings"] });
    Alert.alert(
      OVERRIDE_COPY[action].done,
      `${b?.booking_number || "The booking"} is now ${OVERRIDE_COPY[action].doneStatus}. Your reason was saved in the audit log.`,
    );
  }

  if (q.isLoading) {
    return (
      <Screen>
        <ScreenHeader title={t("admin.bookings")} back />
        <LoadingBlock />
      </Screen>
    );
  }
  if (!b) {
    return (
      <Screen>
        <ScreenHeader title={t("admin.bookings")} back />
        <ErrorBanner message="Booking not found" />
      </Screen>
    );
  }

  // Same permission the server checks for the booking's mode (virtual bookings also accept manage_virtual_puja).
  const canOverride = can(b.mode === "virtual" ? ["manage_bookings", "manage_virtual_puja"] : "manage_bookings");
  const overrideAction = canOverride ? overrideFor(b) : null;
  const showAssign = !ASSIGN_HIDDEN_STATUSES.includes(String(b.status));

  return (
    <Screen>
      <ScreenHeader title={b.booking_number || "Booking"} back />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}>
        <ErrorBanner message={error} />
        <Card>
          <PujaTitle name={b.service_name} variant="h2" />
          <View style={{ alignSelf: "flex-start", marginTop: 4 }}>
            <StatusBadge status={adminBookingDisplayStatus(b)} />
          </View>
          <AppText>Customer: {b.customer_name}</AppText>
          <AppText>Pujari: {b.pujari_name ? (["pending", "pending_acceptance"].includes(String(b.status)) ? `${b.pujari_name} (awaiting acceptance)` : b.pujari_name) : "Unassigned"}</AppText>
          {b.assigned_by_head_name ? <AppText variant="small">{`Assigned by Head Pujari ${b.assigned_by_head_name}`}</AppText> : null}
          <AppText>
            {`${formatDisplayDate(b.booking_date)} ${String(b.start_time || "").slice(0, 5)}`}
          </AppText>
          <AppText>{b.location_label || b.address}</AppText>
          <AppText variant="price">{rupees(b.total_paise)}</AppText>
          <AppText variant="small">Payment: {displayTokenLabel(b.payment_status, "")}</AppText>
        </Card>
        {overrideAction ? (
          <PrimaryButton title={OVERRIDE_COPY[overrideAction].button} variant="outline" onPress={() => openOverride(overrideAction)} />
        ) : null}
        {can("manage_bookings") ? (
          <>
            {showAssign ? (
              <>
                <AppText variant="h3">{t("admin.assign")}</AppText>
                {canAssign ? (
                  <>
                    <AssignPujariPicker
                      data={available.data}
                      loading={available.isLoading}
                      selectedId={selected?.id ?? null}
                      onSelect={(p) => {
                        setSelected(p);
                        setError(null);
                      }}
                    />
                    {available.error ? (
                      <ErrorBanner message={available.error instanceof Error ? available.error.message : "Could not load pujaris"} />
                    ) : null}
                    <PrimaryButton title={force ? "Force Assign ON" : "Force Assign OFF"} variant="ghost" onPress={() => setForce((v) => !v)} />
                    <PrimaryButton
                      title={selected ? `${t("admin.assign")}: ${selected.name || "pujari"}` : t("admin.assign")}
                      loading={busy}
                      disabled={!selected}
                      onPress={requestAssign}
                    />
                  </>
                ) : (
                  <Card>
                    <AppText variant="small">{b.assign_block_reason || "A pujari cannot be assigned to this booking."}</AppText>
                  </Card>
                )}
              </>
            ) : null}
            <PrimaryButton
              title="No-show penalty"
              variant="outline"
              onPress={() =>
                Alert.alert("No-show penalty", "Apply the configured no-show penalty?", [
                  { text: "Cancel" },
                  {
                    text: "Apply",
                    onPress: () =>
                      void apiClient
                        .api(`/bookings/${id}/no-show-penalty`, { method: "POST", body: JSON.stringify({ waive: false, reason: "admin" }) })
                        .then(() => q.refetch())
                        .catch((e: unknown) => setError(e instanceof Error ? e.message : "Failed")),
                  },
                ])
              }
            />
          </>
        ) : null}
      </ScrollView>
      <AdminFormModal
        visible={overrideOpen}
        title={OVERRIDE_COPY[override].button}
        onClose={closeOverride}
        submitLabel={OVERRIDE_COPY[override].confirm}
        onSubmit={() => void submitOverride()}
        loading={overrideBusy}
      >
        <AppText>
          {`${b.booking_number || "This booking"} ${OVERRIDE_COPY[override].explain} Your reason is saved in the audit log.`}
        </AppText>
        <Field
          label="Reason (required)"
          value={overrideReason}
          onChangeText={(v) => {
            setOverrideReason(v);
            setOverrideReasonError(null);
          }}
          error={overrideReasonError}
          placeholder="e.g. Customer could not share the OTP; confirmed by phone"
          multiline
          numberOfLines={3}
          textAlignVertical="top"
          maxLength={500}
        />
        {overrideReasonError ? null : (
          <AppText variant="small" color={colors.mutedForeground}>
            {`At least ${MIN_OVERRIDE_REASON} characters.`}
          </AppText>
        )}
        <ErrorBanner message={overrideError} />
      </AdminFormModal>
    </Screen>
  );
}
