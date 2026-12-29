import {
  FOOD_ORDER_LABELS,
  FOOD_PAPER_LABELS,
  KITCHEN_STATUS_LABELS,
  KITCHEN_TYPE_LABELS,
  formatFoodTime,
  formatSlotTime,
  rupees,
  type AdminFoodOrder,
  type AdminKitchen,
  type FoodSummary,
  type KitchenStatus,
  type MyDish,
} from "@bseva/config";
import { Ionicons } from "@expo/vector-icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Image, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { BackgroundStatusBar } from "@/components/BackgroundStatusBar";
import { PullToRefresh } from "@/components/PullToRefresh";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, ChoiceChips, EmptyState, ErrorBanner, Field, LoadingBlock, PrimaryButton, Screen, SuccessBanner } from "@/components/ui";
import { useAdmin } from "@/providers/AdminProvider";
import { useAuth } from "@/providers/AuthProvider";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { downloadAuthorizedFile } from "@/utils/files";

const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Please try again");

/** An action that needs a few words first: a reason, or a payment reference. */
type Ask = { title: string; text: string; label: string; button: string; done: string; run: (value: string) => Promise<unknown> };

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function AskCard({ ask, onClose }: { ask: Ask; onClose: (done?: string) => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card style={{ gap: 10 }}>
      <AppText variant="h3">{ask.title}</AppText>
      <AppText>{ask.text}</AppText>
      <Field label={ask.label} value={value} onChangeText={setValue} maxLength={300} autoFocus />
      <ErrorBanner message={error} />
      <PrimaryButton
        title={ask.button}
        loading={busy}
        disabled={value.trim().length < 3}
        onPress={async () => {
          setBusy(true);
          setError(null);
          try {
            await ask.run(value.trim());
            onClose(ask.done);
          } catch (e: unknown) {
            setError(message(e));
            setBusy(false);
          }
        }}
      />
      <PrimaryButton title="Cancel" variant="ghost" disabled={busy} onPress={() => onClose()} />
    </Card>
  );
}

/** A full-screen sheet with a title, a close button and a form that stays above the keyboard. */
function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const { colors } = useAppTheme();
  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
        <BackgroundStatusBar />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 8 }}>
          <AppText variant="h3" numberOfLines={1} style={{ flex: 1 }}>{title}</AppText>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}
          >
            <Ionicons name="close" size={24} color={colors.foreground} />
          </Pressable>
        </View>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function useKitchenColor() {
  const { colors } = useAppTheme();
  return (s: KitchenStatus) => (s === "approved" ? colors.success : s === "pending" ? colors.warning : s === "draft" ? colors.mutedForeground : colors.destructive);
}

function Fact({ label, value }: { label: string; value: string | null | undefined }) {
  const { colors } = useAppTheme();
  return (
    <View>
      <AppText variant="small" color={colors.mutedForeground}>{label}</AppText>
      <AppText>{value || "—"}</AppText>
    </View>
  );
}

function KitchenSheet({ id, canManage, isSuper, onClose }: { id: string; canManage: boolean; isSuper: boolean; onClose: () => void }) {
  const { colors } = useAppTheme();
  const client = useQueryClient();
  const color = useKitchenColor();
  const key = ["admin-kitchen", id];
  const q = useQuery({ queryKey: key, queryFn: () => apiClient.adminKitchen(id) });
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const keep = (next: AdminKitchen) => client.setQueryData(key, next);

  async function run(work: () => Promise<AdminKitchen>, text: string) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      keep(await work());
      setDone(text);
    } catch (e: unknown) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  const k = q.data;
  if (!k) {
    return (
      <Sheet title="Kitchen" onClose={onClose}>
        {q.error ? <ErrorBanner message={message(q.error)} /> : <LoadingBlock />}
      </Sheet>
    );
  }
  if (ask) {
    return (
      <Sheet title={k.name} onClose={() => setAsk(null)}>
        <AskCard
          ask={ask}
          onClose={(text) => {
            setAsk(null);
            setDone(text ?? null);
          }}
        />
      </Sheet>
    );
  }
  const reason = (title: string, text: string, button: string, finished: string, send: (note: string) => Promise<AdminKitchen>) =>
    setAsk({ title, text, button, done: finished, label: "Reason (the kitchen sees this)", run: async (note) => keep(await send(note)) });
  const due = k.earnings?.due_paise ?? 0;
  return (
    <Sheet title={k.name || "Kitchen"} onClose={onClose}>
      <SuccessBanner message={done} />
      <ErrorBanner message={error} />
      <AppText color={color(k.status)} style={{ fontWeight: "700" }}>{KITCHEN_STATUS_LABELS[k.status]}</AppText>
      {k.status_note ? <AppText>Last note to the kitchen: {k.status_note}</AppText> : null}
      {k.photo_url ? <Image source={{ uri: apiClient.mediaUrl(k.photo_url) }} style={{ height: 170, borderRadius: 12 }} accessibilityLabel={k.name} /> : null}
      <Card style={{ gap: 8 }}>
        <Fact label="Kind" value={KITCHEN_TYPE_LABELS[k.kitchen_type]} />
        {k.about ? <Fact label="About" value={k.about} /> : null}
        <Fact label="Owner" value={`${k.owner.name} (${k.owner.email})`} />
        <Fact label="Phone" value={k.phone} />
        <Fact label="Address" value={[k.address, k.locality, k.city, k.state, k.pincode].filter(Boolean).join(", ")} />
        <Fact label="Delivery" value={k.delivers ? `Up to ${k.delivery_radius_km} km, ${k.delivery_fee_paise ? rupees(k.delivery_fee_paise) : "free"}` : "No"} />
        <Fact label="Pickup" value={k.pickup ? "Yes" : "No"} />
        <Fact label="Food times" value={`${formatSlotTime(k.opens_at)} to ${formatSlotTime(k.closes_at)}, order ${k.notice_hours} hours before`} />
        <Fact label="Satvik promise" value={k.satvik_agreed_at ? `Agreed on ${formatFoodTime(k.satvik_agreed_at)}` : "Not yet"} />
        <Fact label="FSSAI number" value={k.fssai_number} />
        {k.latitude != null ? (
          <PrimaryButton title="Open in Maps" variant="outline" onPress={() => void Linking.openURL(`https://www.google.com/maps?q=${k.latitude},${k.longitude}`)} />
        ) : null}
        {canManage
          ? k.documents.map((d) => (
              <PrimaryButton
                key={d.id}
                title={`View ${FOOD_PAPER_LABELS[d.document_type]}`}
                variant="outline"
                onPress={() =>
                  void downloadAuthorizedFile(`/food/documents/${d.id}/file`, `${d.document_type}-${d.id}`, "application/octet-stream").catch((e) => setError(message(e)))
                }
              />
            ))
          : null}
      </Card>
      {canManage && (k.status === "pending" || k.status === "suspended") ? (
        <PrimaryButton title="Approve Kitchen" loading={busy} disabled={k.missing.length > 0} onPress={() => void run(() => apiClient.reviewKitchen(k.id, "approve"), "Kitchen approved")} />
      ) : null}
      {canManage && k.status === "pending" ? (
        <PrimaryButton
          title="Ask for a Change"
          variant="outline"
          onPress={() => reason("Ask for a change?", "The kitchen can change its details and send them again.", "Send Back", "Sent back to the kitchen", (n) => apiClient.reviewKitchen(k.id, "reject", n))}
        />
      ) : null}
      {canManage && k.status === "approved" ? (
        <PrimaryButton
          title="Stop Kitchen"
          variant="outline"
          onPress={() => reason("Stop this kitchen?", "Customers no longer see it. Orders already taken stay open.", "Stop Kitchen", "Kitchen stopped", (n) => apiClient.reviewKitchen(k.id, "suspend", n))}
        />
      ) : null}

      {k.earnings ? (
        <Card style={{ gap: 8 }}>
          <AppText variant="h3">Money</AppText>
          <Fact label="To pay now" value={`${rupees(due)} (${count(k.earnings.due_orders, "order")})`} />
          <Fact label="Already paid" value={rupees(k.earnings.paid_paise)} />
          <Fact label="Pay to" value={[k.payout_holder, k.upi_id, k.bank_account_number ? `${k.bank_name}, ${k.bank_account_number}, ${k.bank_ifsc}` : ""].filter(Boolean).join("\n")} />
          {isSuper && due > 0 ? (
            <PrimaryButton
              title="Mark as Paid"
              onPress={() =>
                setAsk({
                  title: `Mark ${rupees(due)} as paid?`,
                  text: "Send the money from your bank or UPI app first. This only records it and tells the kitchen.",
                  label: "Payment reference (UTR)",
                  button: "Mark as Paid",
                  done: "Recorded as paid",
                  run: async (reference) => keep(await apiClient.payKitchen(k.id, due, reference)),
                })
              }
            />
          ) : null}
        </Card>
      ) : null}
      {isSuper ? (
        <CommissionCard
          label="Commission for this kitchen (%)"
          value={k.own_commission_percent}
          hint="Leave empty to use the common rate."
          onSave={async (percent) => {
            keep(await apiClient.setKitchenCommission(k.id, percent));
            setDone("Saved. It counts for new orders");
          }}
        />
      ) : null}

      <AppText variant="h3">Dishes ({k.dishes.length})</AppText>
      <AppText variant="small" color={colors.mutedForeground}>Only approved dishes show to customers. Check that everything in them is satvik.</AppText>
      {k.dishes.map((d) => (
        <DishCard
          key={d.id}
          dish={d}
          busy={busy}
          canManage={canManage}
          onApprove={() => void run(() => apiClient.reviewDish(d.id, "approve"), `${d.name} approved`)}
          onReject={() => reason(`Send back ${d.name}?`, "Customers do not see it until it is changed and approved.", "Send Back", "Sent back to the kitchen", (n) => apiClient.reviewDish(d.id, "reject", n))}
        />
      ))}
    </Sheet>
  );
}

function DishCard({ dish: d, busy, canManage, onApprove, onReject }: { dish: MyDish; busy: boolean; canManage: boolean; onApprove: () => void; onReject: () => void }) {
  const { colors } = useAppTheme();
  const color = d.status === "approved" ? colors.success : d.status === "pending" ? colors.warning : colors.destructive;
  return (
    <Card style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", gap: 12 }}>
        {d.photo_url ? <Image source={{ uri: apiClient.mediaUrl(d.photo_url) }} style={{ width: 84, height: 84, borderRadius: 8 }} accessibilityLabel={d.name} /> : null}
        <View style={{ flex: 1, gap: 2 }}>
          <AppText style={{ fontWeight: "700" }}>{d.name}</AppText>
          <AppText>{[rupees(d.price_paise), d.portion].filter(Boolean).join(" · ")}</AppText>
          <AppText variant="small">Made of: {d.ingredients}</AppText>
          <AppText variant="small" color={color} style={{ fontWeight: "700" }}>
            {d.status === "approved" ? "Approved" : d.status === "pending" ? "To check" : `Sent back: ${d.status_note}`}
          </AppText>
        </View>
      </View>
      {canManage ? (
        <View style={{ flexDirection: "row", gap: 10 }}>
          {d.status !== "approved" ? <View style={{ flex: 1 }}><PrimaryButton title="Approve" disabled={busy} onPress={onApprove} /></View> : null}
          {d.status !== "rejected" ? <View style={{ flex: 1 }}><PrimaryButton title="Send Back" variant="outline" disabled={busy} onPress={onReject} /></View> : null}
        </View>
      ) : null}
    </Card>
  );
}

function Kitchens({ onOpen }: { onOpen: (id: string) => void }) {
  const { colors } = useAppTheme();
  const color = useKitchenColor();
  const [status, setStatus] = useState("");
  const q = useQuery({ queryKey: ["admin-kitchens", status], queryFn: () => apiClient.adminKitchens(status || undefined) });
  return (
    <>
      <ChoiceChips
        options={[{ id: "", label: "All" }, ...(["pending", "approved", "rejected", "suspended"] as const).map((s) => ({ id: s, label: KITCHEN_STATUS_LABELS[s] }))]}
        value={status}
        onChange={(v) => setStatus(String(v))}
      />
      {q.isLoading ? <LoadingBlock /> : null}
      <ErrorBanner message={q.error ? message(q.error) : null} />
      {q.data && !q.data.length ? <EmptyState title="No kitchens here yet" /> : null}
      {q.data?.map((k) => (
        <Pressable key={k.id} onPress={() => onOpen(k.id)} accessibilityRole="button">
          <Card style={{ gap: 2 }}>
            <AppText style={{ fontWeight: "700" }}>{k.name || "No name yet"}</AppText>
            <AppText variant="small" color={colors.mutedForeground}>{[k.owner_name, k.locality, k.city].filter(Boolean).join(" · ")}</AppText>
            <AppText variant="small" color={color(k.status)} style={{ fontWeight: "700" }}>
              {[KITCHEN_STATUS_LABELS[k.status], count(k.dishes, "dish", "dishes"), k.dishes_pending ? `${k.dishes_pending} to check` : ""].filter(Boolean).join(" · ")}
            </AppText>
          </Card>
        </Pressable>
      ))}
    </>
  );
}

function Orders({ canManage, onAsk }: { canManage: boolean; onAsk: (ask: Ask) => void }) {
  const { colors } = useAppTheme();
  const client = useQueryClient();
  const [status, setStatus] = useState("open");
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ["admin-food-orders", status, page], queryFn: () => apiClient.adminFoodOrders({ status: status || undefined, page }) });
  const close = (o: AdminFoodOrder, action: "cancel" | "complete") =>
    onAsk({
      title: action === "cancel" ? `Cancel ${o.order_number}?` : `Mark ${o.order_number} as given?`,
      text:
        action === "cancel"
          ? `The customer gets ${rupees(o.total_paise)} back the way they paid. This cannot be undone.`
          : "Use this only when the customer has the food but the code did not work. The kitchen is then owed its money.",
      label: "Reason",
      button: action === "cancel" ? "Cancel and Refund" : "Mark as Given",
      done: action === "cancel" ? "Cancelled. The refund has started" : "Marked as given",
      run: async (reason) => {
        await apiClient.closeFoodOrder(o.id, action, reason);
        await client.invalidateQueries({ queryKey: ["admin-food-orders"] });
      },
    });
  return (
    <>
      <ChoiceChips
        options={[
          { id: "open", label: "Open" },
          { id: "completed", label: "Food Given" },
          { id: "cancelled", label: "Cancelled" },
          { id: "", label: "All" },
        ]}
        value={status}
        onChange={(v) => {
          setStatus(String(v));
          setPage(1);
        }}
      />
      {q.isLoading ? <LoadingBlock /> : null}
      <ErrorBanner message={q.error ? message(q.error) : null} />
      {q.data && !q.data.items.length ? <EmptyState title="No orders here yet" /> : null}
      {q.data?.items.map((o) => {
        const open = !["awaiting_payment", "completed", "cancelled"].includes(o.status);
        return (
          <Card key={o.id} style={{ gap: 4 }}>
            <AppText style={{ fontWeight: "700" }}>{o.order_number} · {FOOD_ORDER_LABELS[o.status]}</AppText>
            <AppText variant="small">For {formatFoodTime(o.scheduled_for)}</AppText>
            <AppText>{o.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</AppText>
            <AppText variant="small" color={colors.mutedForeground}>{o.kitchen_name} to {[o.customer_name, o.contact_phone].filter(Boolean).join(", ")}</AppText>
            <AppText style={{ fontWeight: "700" }}>{rupees(o.total_paise)}</AppText>
            {o.handover_locked ? <AppText color={colors.destructive}>Code locked: 5 wrong tries</AppText> : null}
            {o.cancel_reason ? <AppText variant="small">Reason: {o.cancel_reason}</AppText> : null}
            {canManage && open ? (
              <View style={{ gap: 6 }}>
                {o.status === "ready" || o.status === "out_for_delivery" ? <PrimaryButton title="Mark as Given" variant="outline" onPress={() => close(o, "complete")} /> : null}
                <PrimaryButton title="Cancel Order" variant="ghost" onPress={() => close(o, "cancel")} />
              </View>
            ) : null}
          </Card>
        );
      })}
      {q.data && q.data.pages > 1 ? <AdminPagination page={page} pages={q.data.pages} total={q.data.total} pageSize={20} onPage={setPage} /> : null}
    </>
  );
}

/** The share B-Seva keeps. Empty means not set. */
function CommissionCard({ label, value, hint, onSave }: { label: string; value: number | null; hint: string; onSave: (percent: number | null) => Promise<unknown> }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const percent = text.trim() === "" ? null : Number(text);
  const valid = percent === null || (Number.isFinite(percent) && percent >= 0 && percent <= 50);
  return (
    <Card style={{ gap: 8 }}>
      <Field label={label} value={text} onChangeText={setText} keyboardType="decimal-pad" maxLength={5} error={valid ? null : "Enter a number from 0 to 50"} />
      <AppText variant="small">{hint}</AppText>
      <ErrorBanner message={error} />
      <PrimaryButton
        title="Save Commission"
        variant="outline"
        loading={busy}
        disabled={!valid || percent === value}
        onPress={async () => {
          setBusy(true);
          setError(null);
          try {
            await onSave(percent);
          } catch (e: unknown) {
            setError(message(e));
          } finally {
            setBusy(false);
          }
        }}
      />
    </Card>
  );
}

export default function AdminFoodScreen() {
  const { t } = useI18n();
  const { can } = useAdmin();
  const { user } = useAuth();
  const client = useQueryClient();
  const isSuper = user?.role === "super_admin";
  const canManage = can("manage_food");
  const [view, setView] = useState("kitchens");
  const [open, setOpen] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const summary = useQuery({ queryKey: ["admin-food-summary"], queryFn: () => apiClient.adminFoodSummary(), enabled: can(["view_food", "manage_food"]) });
  const refresh = () =>
    Promise.all([
      summary.refetch(),
      client.invalidateQueries({ queryKey: ["admin-kitchens"] }),
      client.invalidateQueries({ queryKey: ["admin-food-orders"] }),
    ]);
  const s = summary.data;
  return (
    <Screen>
      <ScreenHeader title={t("admin.food")} back />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 40 }} refreshControl={<PullToRefresh onRefresh={refresh} />}>
        <SuccessBanner message={done} />
        <ErrorBanner message={summary.error ? message(summary.error) : null} />
        {s ? <AppText>{`${count(s.kitchens_pending, "kitchen")} and ${count(s.dishes_pending, "dish", "dishes")} to check · ${count(s.orders_open, "open order")}`}</AppText> : null}
        {s && !isSuper && s.commission_percent === null ? <AppText>Food orders are closed until a Super Admin sets the commission.</AppText> : null}
        <ChoiceChips
          options={[{ id: "kitchens", label: "Kitchens" }, { id: "orders", label: "Orders" }, ...(isSuper ? [{ id: "commission", label: "Commission" }] : [])]}
          value={view}
          onChange={(v) => setView(String(v))}
        />
        {view === "kitchens" ? <Kitchens onOpen={setOpen} /> : null}
        {view === "orders" ? <Orders canManage={canManage} onAsk={setAsk} /> : null}
        {view === "commission" && s ? (
          <CommissionCard
            label="B-Seva commission (%)"
            value={s.commission_percent}
            hint={s.commission_percent === null ? "Not set: customers cannot order food yet." : "Kept from the food price. Empty closes food orders."}
            onSave={async (percent) => {
              client.setQueryData(["admin-food-summary"], await apiClient.setFoodCommission(percent));
              setDone("Saved. It counts for new orders");
            }}
          />
        ) : null}
      </ScrollView>
      <Modal visible={Boolean(open)} animationType="slide" onRequestClose={() => setOpen(null)}>
        {open ? (
          <KitchenSheet
            id={open}
            canManage={canManage}
            isSuper={isSuper}
            onClose={() => {
              setOpen(null);
              void refresh();
            }}
          />
        ) : null}
      </Modal>
      <Modal visible={Boolean(ask)} animationType="slide" onRequestClose={() => setAsk(null)}>
        {ask ? (
          <Sheet title="Food Order" onClose={() => setAsk(null)}>
            <AskCard
              ask={ask}
              onClose={(text) => {
                setAsk(null);
                if (text) setDone(text);
                void summary.refetch();
              }}
            />
          </Sheet>
        ) : null}
      </Modal>
    </Screen>
  );
}
