import {
  FOOD_ORDER_LABELS,
  FOOD_PAPER_LABELS,
  KITCHEN_STATUS_LABELS,
  KITCHEN_TYPE_LABELS,
  formatFoodTime,
  formatSlotTime,
  rupees,
  type AdminFoodOrder,
  type AdminFoodOrders,
  type AdminKitchen,
  type AdminKitchenRow,
  type FoodSummary,
  type KitchenStatus,
  type MyDish,
} from "@bseva/config";
import { ArrowLeft, FileText } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import AdminLayout from "@/components/AdminLayout";
import AdminPageHeader from "@/components/AdminPageHeader";
import { AdminPager, DEFAULT_PAGE_SIZE } from "@/components/AdminPager";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useAdminCan } from "@/hooks/useAdminPermissions";
import { api, apiErrorInfo, mediaSrc, openFoodDocument } from "@/lib/api";

/** A question with one text box: a reason, or a payment reference. */
type Ask = { title: string; text: string; label: string; button: string; run: (value: string) => Promise<unknown>; done: string };

const fail = (err: unknown) => void toast.error(apiErrorInfo(err).message);
const post = <T,>(path: string, body: object, method = "POST") => api<T>(path, { method, body: JSON.stringify(body) });

function KitchenBadge({ status }: { status: KitchenStatus }) {
  return (
    <Badge variant={status === "approved" ? "default" : status === "pending" ? "outline" : status === "draft" ? "secondary" : "destructive"}>
      {KITCHEN_STATUS_LABELS[status]}
    </Badge>
  );
}

function AskDialog({ ask, onClose }: { ask: Ask | null; onClose: () => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setValue(""), [ask]);
  return (
    <Dialog open={Boolean(ask)} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{ask?.title}</DialogTitle>
          <DialogDescription>{ask?.text}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="food-ask">{ask?.label}</Label>
          <Textarea id="food-ask" rows={2} maxLength={300} value={value} onChange={(e) => setValue(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button
            disabled={busy || value.trim().length < 3}
            onClick={async () => {
              setBusy(true);
              try {
                await ask!.run(value.trim());
                toast.success(ask!.done);
                onClose();
              } catch (err) {
                fail(err);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Please wait…" : ask?.button}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The share B-Seva keeps. Empty means not set. */
function CommissionBox({ label, value, hint, onSave }: { label: string; value: number | null; hint: string; onSave: (percent: number | null) => Promise<unknown> }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(value === null ? "" : String(value)), [value]);
  const percent = text.trim() === "" ? null : Number(text);
  const valid = percent === null || (Number.isFinite(percent) && percent >= 0 && percent <= 50);
  return (
    <div className="space-y-1.5">
      <Label htmlFor="food-commission">{label}</Label>
      <div className="flex gap-2">
        <Input id="food-commission" inputMode="decimal" className="w-28" value={text} onChange={(e) => setText(e.target.value)} />
        <Button
          variant="outline"
          disabled={busy || !valid || percent === value}
          onClick={async () => {
            setBusy(true);
            try {
              await onSave(percent);
              toast.success("Saved. It counts for new orders");
            } catch (err) {
              fail(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          Save
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{valid ? hint : "Enter a number from 0 to 50"}</p>
    </div>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="break-words font-medium">{v || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

function KitchenView({ id, canManage, isSuper, onClose }: { id: string; canManage: boolean; isSuper: boolean; onClose: () => void }) {
  const [k, setK] = useState<AdminKitchen | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<AdminKitchen>(`/admin/food/kitchens/${id}`).then(setK).catch(fail);
  }, [id]);

  async function approve(path: string, done: string) {
    setBusy(true);
    try {
      setK(await post<AdminKitchen>(path, { note: "" }));
      toast.success(done);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }
  const reason = (title: string, text: string, button: string, path: string, done: string) =>
    setAsk({ title, text, button, done, label: "Reason (the kitchen sees this)", run: async (note) => setK(await post<AdminKitchen>(path, { note })) });

  const back = (
    <Button variant="ghost" size="sm" onClick={onClose}>
      <ArrowLeft size="1rem" className="mr-1" /> All Kitchens
    </Button>
  );
  if (!k) return back;
  const base = `/admin/food/kitchens/${k.id}`;
  const place = [k.address, k.locality, k.city, k.state, k.pincode].filter(Boolean).join(", ");
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {back}
        <h2 className="text-lg font-bold">{k.name || "No name yet"}</h2>
        <KitchenBadge status={k.status} />
        {k.status === "approved" && !k.is_open ? <Badge variant="secondary">Closed for new orders</Badge> : null}
        {canManage ? (
          <div className="ml-auto flex flex-wrap gap-2">
            {k.status === "pending" || k.status === "suspended" ? (
              <Button disabled={busy || k.missing.length > 0} onClick={() => void approve(`${base}/approve`, "Kitchen approved")}>Approve Kitchen</Button>
            ) : null}
            {k.status === "pending" ? (
              <Button variant="outline" onClick={() => reason("Ask for a change?", "The kitchen can change its details and send them again.", "Send Back", `${base}/reject`, "Sent back to the kitchen")}>
                Ask for a Change
              </Button>
            ) : null}
            {k.status === "approved" ? (
              <Button variant="outline" onClick={() => reason("Stop this kitchen?", "Customers no longer see it. Orders already taken stay open.", "Stop Kitchen", `${base}/suspend`, "Kitchen stopped")}>
                Stop Kitchen
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {k.status_note ? <p className="rounded-lg bg-muted/40 p-3 text-sm">Last note to the kitchen: {k.status_note}</p> : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-4 rounded-lg border p-4">
          <h3 className="font-semibold">Kitchen</h3>
          {k.photo_url ? <img src={mediaSrc(k.photo_url)} alt={k.name} className="h-44 w-full rounded-lg object-cover" /> : null}
          <Facts
            rows={[
              ["Kind", KITCHEN_TYPE_LABELS[k.kitchen_type]],
              ["About", k.about],
              ["Owner", `${k.owner.name} (${k.owner.email})`],
              ["Phone", k.phone],
              ["Address", place],
              ["Map", k.latitude != null ? <a className="text-primary underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${k.latitude},${k.longitude}`}>Open in maps</a> : null],
              ["Delivery", k.delivers ? `Up to ${k.delivery_radius_km} km, ${k.delivery_fee_paise ? rupees(k.delivery_fee_paise) : "free"}` : "No"],
              ["Pickup", k.pickup ? "Yes" : "No"],
              ["Smallest order", k.min_order_paise ? rupees(k.min_order_paise) : "None"],
              ["Food times", `${formatSlotTime(k.opens_at)} to ${formatSlotTime(k.closes_at)}, order ${k.notice_hours} hours before`],
              ["Satvik promise", k.satvik_agreed_at ? `Agreed on ${formatFoodTime(k.satvik_agreed_at)}` : "Not yet"],
            ]}
          />
        </section>
        <div className="space-y-4">
          <section className="space-y-3 rounded-lg border p-4">
            <h3 className="font-semibold">Papers</h3>
            <Facts rows={[["FSSAI number", k.fssai_number]]} />
            {canManage ? (
              <div className="flex flex-wrap gap-2">
                {k.documents.map((d) => (
                  <Button key={d.id} variant="outline" size="sm" onClick={() => void openFoodDocument(d.id).catch(fail)}>
                    <FileText size="1rem" className="mr-1.5" /> {FOOD_PAPER_LABELS[d.document_type]}
                  </Button>
                ))}
                {!k.documents.length ? <p className="text-sm text-muted-foreground">Nothing uploaded yet</p> : null}
              </div>
            ) : null}
            <p className="text-xs text-muted-foreground">Check that the licence number, name and address match before approving.</p>
          </section>
          {k.earnings ? (
            <section className="space-y-3 rounded-lg border p-4">
              <h3 className="font-semibold">Money</h3>
              <Facts
                rows={[
                  ["To pay now", `${rupees(k.earnings.due_paise)} (${k.earnings.due_orders} order${k.earnings.due_orders === 1 ? "" : "s"})`],
                  ["From open orders", rupees(k.earnings.coming_paise)],
                  ["Already paid", rupees(k.earnings.paid_paise)],
                  ["Pay to", k.payout_holder],
                  ...(k.upi_id ? [["UPI ID", k.upi_id] as [string, ReactNode]] : []),
                  ...(k.bank_account_number ? [["Bank", `${k.bank_name}, ${k.bank_account_number}, ${k.bank_ifsc}`] as [string, ReactNode]] : []),
                ]}
              />
              {isSuper && k.earnings.due_paise > 0 ? (
                <Button
                  onClick={() => {
                    const due = k.earnings!.due_paise;
                    setAsk({
                      title: `Mark ${rupees(due)} as paid?`,
                      text: "Send the money from your bank or UPI app first. This only records it and tells the kitchen.",
                      label: "Payment reference (UTR)",
                      button: "Mark as Paid",
                      done: "Recorded as paid",
                      run: async (reference) => setK(await post<AdminKitchen>(`${base}/pay`, { expected_paise: due, reference })),
                    });
                  }}
                >
                  Mark as Paid
                </Button>
              ) : null}
              {isSuper ? (
                <CommissionBox
                  label="Commission for this kitchen (%)"
                  value={k.own_commission_percent}
                  hint="Leave empty to use the common rate."
                  onSave={async (percent) => setK(await post<AdminKitchen>(`${base}/commission`, { percent }, "PUT"))}
                />
              ) : null}
              {k.earnings.payouts.map((p) => (
                <p key={p.id} className="flex justify-between gap-3 border-t pt-2 text-sm">
                  <span>{formatFoodTime(p.paid_at)} · {p.reference}</span>
                  <strong>{rupees(p.amount_paise)}</strong>
                </p>
              ))}
            </section>
          ) : null}
        </div>
      </div>

      <section className="space-y-3 rounded-lg border p-4">
        <h3 className="font-semibold">Dishes ({k.dishes.length})</h3>
        <p className="text-xs text-muted-foreground">Only approved dishes show to customers. Check that everything in them is satvik.</p>
        {k.dishes.map((d) => (
          <DishLine
            key={d.id}
            dish={d}
            busy={busy}
            canManage={canManage}
            onApprove={() => void approve(`/admin/food/dishes/${d.id}/approve`, "Dish approved")}
            onReject={() => reason(`Send back ${d.name}?`, "Customers do not see it until it is changed and approved.", "Send Back", `/admin/food/dishes/${d.id}/reject`, "Sent back to the kitchen")}
          />
        ))}
      </section>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}

function DishLine({ dish: d, busy, canManage, onApprove, onReject }: { dish: MyDish; busy: boolean; canManage: boolean; onApprove: () => void; onReject: () => void }) {
  return (
    <div className="flex flex-wrap items-start gap-3 border-t pt-3">
      {d.photo_url ? (
        <img src={mediaSrc(d.photo_url)} alt={d.name} loading="lazy" className="h-20 w-24 rounded border object-cover" />
      ) : (
        <span className="flex h-20 w-24 items-center justify-center rounded border bg-muted/40 text-xs text-muted-foreground">No photo</span>
      )}
      <div className="min-w-[14rem] flex-1 space-y-1 text-sm">
        <p className="font-semibold">
          {d.name}{" "}
          <Badge variant={d.status === "approved" ? "default" : d.status === "pending" ? "outline" : "destructive"}>
            {d.status === "approved" ? "Approved" : d.status === "pending" ? "To check" : "Sent back"}
          </Badge>
        </p>
        <p>{[rupees(d.price_paise), d.portion, d.is_available ? "" : "Not available now"].filter(Boolean).join(" · ")}</p>
        <p>Made of: {d.ingredients}</p>
        {d.description ? <p className="text-muted-foreground">{d.description}</p> : null}
        {d.status_note ? <p className="text-muted-foreground">Note: {d.status_note}</p> : null}
      </div>
      {canManage ? (
        <div className="flex gap-2">
          {d.status !== "approved" ? <Button size="sm" disabled={busy} onClick={onApprove}>Approve</Button> : null}
          {d.status !== "rejected" ? <Button size="sm" variant="outline" disabled={busy} onClick={onReject}>Send Back</Button> : null}
        </div>
      ) : null}
    </div>
  );
}

function Kitchens({ onOpen }: { onOpen: (id: string) => void }) {
  const [status, setStatus] = useState("all");
  const [rows, setRows] = useState<AdminKitchenRow[] | null>(null);
  useEffect(() => {
    let live = true;
    api<{ items: AdminKitchenRow[] }>(`/admin/food/kitchens${status === "all" ? "" : `?status=${status}`}`)
      .then((d) => live && setRows(d.items))
      .catch(fail);
    return () => void (live = false);
  }, [status]);
  return (
    <div className="space-y-3">
      <Tabs value={status} onValueChange={setStatus}>
        <TabsList aria-label="Filter kitchens">
          <TabsTrigger value="all">All</TabsTrigger>
          {(["pending", "approved", "rejected", "suspended", "draft"] as const).map((s) => (
            <TabsTrigger key={s} value={s}>{KITCHEN_STATUS_LABELS[s]}</TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Kitchen</TableHead>
            <TableHead>Owner</TableHead>
            <TableHead>Dishes</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Action</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows?.map((k) => (
            <TableRow key={k.id}>
              <TableCell>
                <p className="font-semibold">{k.name || "No name yet"}</p>
                <p className="text-xs text-muted-foreground">{[k.locality, k.city].filter(Boolean).join(", ")}</p>
              </TableCell>
              <TableCell>{k.owner_name}</TableCell>
              <TableCell>
                {k.dishes} {k.dishes_pending ? <Badge variant="outline">{k.dishes_pending} to check</Badge> : null}
              </TableCell>
              <TableCell><KitchenBadge status={k.status} /></TableCell>
              <TableCell className="text-right">
                <Button size="sm" variant="outline" onClick={() => onOpen(k.id)}>Open</Button>
              </TableCell>
            </TableRow>
          ))}
          {rows && !rows.length ? (
            <TableRow><TableCell colSpan={5} className="py-8 text-center text-sm text-muted-foreground">No kitchens here yet.</TableCell></TableRow>
          ) : null}
        </TableBody>
      </Table>
    </div>
  );
}

function Orders({ canManage }: { canManage: boolean }) {
  const [status, setStatus] = useState("open");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [data, setData] = useState<AdminFoodOrders | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api<AdminFoodOrders>(`/admin/food/orders?page=${page}&limit=${pageSize}${status === "all" ? "" : `&status=${status}`}`));
    } catch (err) {
      fail(err);
    }
  }, [page, pageSize, status]);
  useEffect(() => void load(), [load]);

  const close = (o: AdminFoodOrder, action: "cancel" | "complete") =>
    setAsk({
      title: action === "cancel" ? `Cancel ${o.order_number}?` : `Mark ${o.order_number} as given?`,
      text:
        action === "cancel"
          ? `The customer gets ${rupees(o.total_paise)} back the way they paid. This cannot be undone.`
          : "Use this only when the customer has the food but the code did not work. The kitchen is then owed its money.",
      label: "Reason",
      button: action === "cancel" ? "Cancel and Refund" : "Mark as Given",
      done: action === "cancel" ? "Cancelled. The refund has started" : "Marked as given",
      run: async (reason) => {
        await post(`/admin/food/orders/${o.id}/${action}`, { reason });
        await load();
      },
    });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={status} onValueChange={(v) => { setStatus(v); setPage(1); }}>
          <TabsList aria-label="Filter orders">
            <TabsTrigger value="open">Open</TabsTrigger>
            <TabsTrigger value="completed">Food Given</TabsTrigger>
            <TabsTrigger value="cancelled">Cancelled</TabsTrigger>
            <TabsTrigger value="all">All</TabsTrigger>
          </TabsList>
        </Tabs>
        {data ? (
          <AdminPager page={page} pages={data.pages} total={data.total} pageSize={pageSize} onPage={setPage} sizeLabel="Orders / Page" onPageSize={(n) => { setPageSize(n); setPage(1); }} />
        ) : null}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Order</TableHead>
            <TableHead>Food and kitchen</TableHead>
            <TableHead>Customer</TableHead>
            <TableHead>Total</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Action</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data?.items.map((o) => {
            const open = !["awaiting_payment", "completed", "cancelled"].includes(o.status);
            return (
              <TableRow key={o.id}>
                <TableCell className="min-w-[8rem] whitespace-normal">
                  <p className="font-semibold">{o.order_number}</p>
                  <p className="text-xs text-muted-foreground">For {formatFoodTime(o.scheduled_for)}</p>
                </TableCell>
                <TableCell className="min-w-[11rem] whitespace-normal">
                  <p>{o.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</p>
                  <p className="text-xs text-muted-foreground">{o.kitchen_name}</p>
                </TableCell>
                <TableCell>
                  <p>{o.customer_name}</p>
                  <p className="text-xs text-muted-foreground">{o.contact_phone}</p>
                </TableCell>
                <TableCell>{rupees(o.total_paise)}</TableCell>
                <TableCell>
                  <Badge variant={o.status === "cancelled" ? "destructive" : open ? "outline" : "secondary"}>{FOOD_ORDER_LABELS[o.status]}</Badge>
                  {o.handover_locked ? <p className="mt-1 text-xs font-semibold text-destructive">Code locked: 5 wrong tries</p> : null}
                  {o.cancel_reason ? <p className="mt-1 max-w-[14rem] whitespace-normal text-xs text-muted-foreground">{o.cancel_reason}</p> : null}
                </TableCell>
                <TableCell>
                  {canManage && open ? (
                    <div className="flex justify-end gap-2">
                      {o.status === "ready" || o.status === "out_for_delivery" ? (
                        <Button size="sm" variant="outline" onClick={() => close(o, "complete")}>Mark as Given</Button>
                      ) : null}
                      <Button size="sm" variant="ghost" className="text-destructive" onClick={() => close(o, "cancel")}>Cancel</Button>
                    </div>
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
          {data && !data.items.length ? (
            <TableRow><TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">No orders here yet.</TableCell></TableRow>
          ) : null}
        </TableBody>
      </Table>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}

function FoodPage() {
  const { can, isSuper } = useAdminCan();
  const canManage = can("manage_food");
  const [view, setView] = useState("kitchens");
  const [open, setOpen] = useState<string | null>(null);
  const [summary, setSummary] = useState<FoodSummary | null>(null);
  useEffect(() => {
    if (!open) api<FoodSummary>("/admin/food/summary").then(setSummary).catch(fail);
  }, [open, view]);
  return (
    <>
      {open ? (
        <KitchenView id={open} canManage={canManage} isSuper={isSuper} onClose={() => setOpen(null)} />
      ) : (
        <>
          <AdminPageHeader description="Satvik food from kitchens. Approve kitchens and their dishes, follow orders and pay kitchens." />
          {summary ? (
            <div className="mb-4 flex flex-wrap items-start gap-4 rounded-lg border p-4">
              {(
                [
                  ["Kitchens to check", summary.kitchens_pending],
                  ["Dishes to check", summary.dishes_pending],
                  ["Open orders", summary.orders_open],
                ] as const
              ).map(([label, n]) => (
                <div key={label} className="min-w-[8rem]">
                  <p className="text-2xl font-bold">{n}</p>
                  <p className="text-sm text-muted-foreground">{label}</p>
                </div>
              ))}
              <div className="ml-auto">
                {isSuper ? (
                  <CommissionBox
                    label="B-Seva commission (%)"
                    value={summary.commission_percent}
                    hint={summary.commission_percent === null ? "Not set: customers cannot order food yet." : "Kept from the food price. Empty closes food orders."}
                    onSave={async (percent) => setSummary(await post<FoodSummary>("/admin/food/commission", { percent }, "PUT"))}
                  />
                ) : summary.commission_percent === null ? (
                  <p className="text-sm font-semibold">Food orders are closed until a Super Admin sets the commission.</p>
                ) : null}
              </div>
            </div>
          ) : null}
          <Tabs value={view} onValueChange={setView} className="mb-4">
            <TabsList aria-label="Food">
              <TabsTrigger value="kitchens">Kitchens</TabsTrigger>
              <TabsTrigger value="orders">Orders</TabsTrigger>
            </TabsList>
          </Tabs>
          {view === "kitchens" ? <Kitchens onOpen={setOpen} /> : <Orders canManage={canManage} />}
        </>
      )}
    </>
  );
}

/** The page is inside the layout, so it loads its data only after the admin has signed in. */
export default function FoodAdmin() {
  return (
    <AdminLayout>
      <FoodPage />
    </AdminLayout>
  );
}
