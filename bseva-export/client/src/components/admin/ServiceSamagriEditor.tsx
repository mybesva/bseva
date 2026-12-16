import { useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import * as XLSX from "xlsx";
import { toast } from "sonner";
import { CheckCircle2, ChevronDown, Download, GripVertical, Upload, X, AlertTriangle, CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SamagriItemPicker } from "@/components/admin/SamagriItemPicker";
import { adminPath } from "@/const";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

export type SamagriReviewStatus = "UNVERIFIED" | "VERIFIED" | "NEEDS_REVIEW";
type Side = "kit" | "customer";

const KIT_PROVIDERS = ["BSEVA", "PUJARI", "INCLUDED_IN_SAMAGRI_PACKAGE"];
export const isKitItem = (it: { provided_by?: string | null }) =>
  KIT_PROVIDERS.includes(String(it.provided_by || "").toUpperCase());
const sideOf = (it: any): Side => (isKitItem(it) ? "kit" : "customer");
const isOptional = (it: any) => Boolean(it.optional) || String(it.provided_by || "").toUpperCase() === "OPTIONAL";

/** Stored quantities sometimes include the unit: "50g" → 50 + g, "15 pcs" → 15 + pcs. */
function splitQty(value: unknown, unit?: string | null): { qty: string; unit: string } {
  const text = String(value ?? "").trim();
  const m = text.match(/^(\d+(?:\.\d+)?)\s*(.*)$/);
  return m ? { qty: m[1], unit: m[2] || unit || "" } : { qty: text, unit: unit || "" };
}

function qtyWithUnit(value: unknown, unit?: string | null): string {
  const v = String(value ?? "").trim();
  if (!v || !unit || /[a-z]/i.test(v)) return v;
  return `${v} ${unit}`;
}

const STATUS: Record<SamagriReviewStatus, { label: string; note: string; box: string; Icon: typeof CheckCircle2 }> = {
  VERIFIED: {
    label: "Ready for customers",
    note: "Customers see this list on their booking receipt.",
    box: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300",
    Icon: CheckCircle2,
  },
  UNVERIFIED: {
    label: "Not ready",
    note: "Customers don't see this list yet. Check the items, then set it to Ready.",
    box: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300",
    Icon: AlertTriangle,
  },
  NEEDS_REVIEW: {
    label: "Needs review",
    note: "Something in this list needs checking before customers see it.",
    box: "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300",
    Icon: CircleAlert,
  },
};

// The one-sheet Excel template (public/templates). Row 4 holds these headers; a trailing ▼ marks a dropdown.
const TEMPLATE_URL = "/templates/BSeva-Samagri-Template.xlsx";
const HEADERS = ["Item Name (English) *", "Item Name (Telugu)", "Quantity *", "Unit", "Who Provides *", "Optional Item"];
const WHO: Record<string, "BSEVA" | "CUSTOMER"> = { "b-seva kit": "BSEVA", "customer arranges": "CUSTOMER" };
const cell = (v: unknown) => String(v ?? "").replace(/▼/g, "").replace(/\s+/g, " ").trim();
const normName = (v: unknown) => cell(v).toLowerCase();

type ImportRow = {
  row: number;
  item_name: string;
  item_name_te: string | null;
  qty: string;
  unit: string | null;
  provided_by: string;
  optional: boolean;
};
type ImportResult = {
  ok: boolean;
  errors: string[];
  /** Rows to check that still save: a row with no item name is left out, an item may have no quantity. */
  warnings?: string[];
  /** Rows with no item name: left out, not saved. */
  skipped_rows?: number[];
  /** Items saved without a quantity. */
  no_quantity?: { row: number; item_name: string }[];
  summary: { items: number; new_items: number; added: number; updated: number; unchanged: number; removed: number };
  rows: {
    row: number;
    item_name: string;
    matched_name: string | null;
    qty: string;
    unit: string | null;
    provided_by: string;
    optional: boolean;
    action: "new_item" | "add" | "update" | "same";
  }[];
};

/** Reads the filled template. Throws with a message for the admin when the file is not the template. */
function readTemplate(buf: ArrayBuffer): { puja: string; rows: ImportRow[] } {
  const wb = XLSX.read(buf, { type: "array" });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) throw new Error("This file has no sheet");
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "", raw: false, blankrows: true });
  const head = (aoa[3] || []).slice(0, 6).map(cell);
  if (HEADERS.some((h, i) => h !== head[i])) {
    throw new Error("This isn't the B-Seva samagri template. Download the template from here and fill that.");
  }
  const rows: ImportRow[] = [];
  aoa.slice(4).forEach((r, i) => {
    const [item, te, qty, unit, who, opt] = (r || []).slice(0, 6).map(cell);
    if (!(item || qty || who) || item.toLowerCase().startsWith("e.g.")) return;
    rows.push({
      row: i + 5,
      item_name: item,
      item_name_te: te || null,
      qty,
      unit: unit || null,
      provided_by: WHO[who.toLowerCase()] || who,
      optional: opt.toLowerCase() === "yes",
    });
  });
  return { puja: cell(aoa[0]?.[1]), rows };
}

const ACTION_LABEL: Record<ImportResult["rows"][number]["action"], { text: string; cls: string }> = {
  new_item: { text: "New item", cls: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300" },
  add: { text: "Add", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" },
  update: { text: "Update", cls: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" },
  same: { text: "No change", cls: "bg-muted text-muted-foreground" },
};

export function ServiceSamagriEditor({
  serviceId,
  serviceName,
  linked,
  reload,
  samagriItems,
  loadSamagriItems,
  canEdit,
  status,
  onStatusChange,
}: {
  serviceId: string;
  serviceName: string;
  linked: any[];
  reload: () => Promise<void>;
  samagriItems: any[];
  loadSamagriItems: () => void;
  canEdit: boolean;
  status: SamagriReviewStatus;
  onStatusChange: (s: SamagriReviewStatus) => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [dropSide, setDropSide] = useState<Side | null>(null);
  const [editing, setEditing] = useState<{ id: string; qty: string; unit: string; optional: boolean } | null>(null);
  const [adding, setAdding] = useState<{ side: Side; itemId: string; qty: string; unit: string; optional: boolean } | null>(
    null,
  );
  const [preview, setPreview] = useState<{ puja: string; rows: ImportRow[]; result: ImportResult; replace: boolean } | null>(
    null,
  );
  const fileRef = useRef<HTMLInputElement>(null);

  const idOf = (it: any) => String(it.samagri_item_id);
  const q = query.trim().toLowerCase();
  const visible = useMemo(
    () => (q ? linked.filter((it) => String(it.name || "").toLowerCase().includes(q)) : linked),
    [linked, q],
  );
  const lists: Record<Side, any[]> = {
    kit: visible.filter((it) => sideOf(it) === "kit"),
    customer: visible.filter((it) => sideOf(it) === "customer"),
  };
  const totals: Record<Side, number> = {
    kit: linked.filter((it) => sideOf(it) === "kit").length,
    customer: linked.filter((it) => sideOf(it) === "customer").length,
  };
  const selectedRows = linked.filter((it) => selected.has(idOf(it)));
  const st = STATUS[status] || STATUS.UNVERIFIED;

  const stopEnter = (e: KeyboardEvent) => {
    // These fields sit inside the service form; Enter must not submit the whole puja.
    if (e.key === "Enter") e.preventDefault();
  };

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      await reload();
      if (label) toast.success(label);
    } catch (e: any) {
      toast.error(e?.message || "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function bulk(ids: string[], action: string, label: string) {
    if (!ids.length) return;
    await run(label, () =>
      api(`/admin/services/${serviceId}/samagri/bulk`, {
        method: "POST",
        body: JSON.stringify({ samagri_item_ids: ids, action }),
      }),
    );
    setSelected(new Set());
  }

  async function changeStatus(next: SamagriReviewStatus) {
    try {
      await api(`/admin/services/${serviceId}/samagri-review`, {
        method: "PATCH",
        body: JSON.stringify({ samagri_review_status: next }),
      });
      onStatusChange(next);
      toast.success(`Samagri list set to ${STATUS[next].label}`);
    } catch (e: any) {
      toast.error(e?.message || "Could not change the status");
    }
  }

  function toggle(id: string, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function startEdit(it: any) {
    const parts = splitQty(it.qty_small ?? it.quantity, it.unit);
    setAdding(null);
    setEditing({ id: idOf(it), qty: parts.qty, unit: parts.unit, optional: isOptional(it) });
  }

  async function saveEdit(it: any) {
    if (!editing) return;
    const qty = editing.qty.trim();
    const n = parseFloat(qty);
    const provider = String(it.provided_by || "CUSTOMER").toUpperCase();
    await run("Item saved", () =>
      api(`/admin/services/${serviceId}/samagri`, {
        method: "POST",
        body: JSON.stringify({
          samagri_item_id: idOf(it),
          required: !editing.optional,
          optional: editing.optional,
          customer_provided: sideOf(it) === "customer",
          instructions: it.instructions ?? null,
          sort_order: it.sort_order ?? 0,
          quantity: Number.isFinite(n) ? n : null,
          unit: editing.unit.trim() || null,
          category: it.category || "PUJA_SAMAGRI",
          provided_by: provider === "OPTIONAL" ? "CUSTOMER" : provider,
          notes: it.notes ?? null,
          active: true,
          qty_small: qty || null,
          qty_medium: it.qty_medium ?? null,
          qty_large: it.qty_large ?? null,
          qty_grand: it.qty_grand ?? null,
          scale_override: Boolean(it.scale_override),
        }),
      }),
    );
    setEditing(null);
  }

  async function saveAdd() {
    if (!adding) return;
    if (!adding.itemId) {
      toast.error("Pick an item first");
      return;
    }
    const qty = adding.qty.trim();
    const n = parseFloat(qty);
    const kit = adding.side === "kit";
    await run("Item added", () =>
      api(`/admin/services/${serviceId}/samagri`, {
        method: "POST",
        body: JSON.stringify({
          samagri_item_id: adding.itemId,
          required: !adding.optional,
          optional: adding.optional,
          customer_provided: !kit,
          sort_order: linked.length + 1,
          quantity: Number.isFinite(n) ? n : null,
          unit: adding.unit.trim() || null,
          category: "PUJA_SAMAGRI",
          provided_by: kit ? "BSEVA" : "CUSTOMER",
          qty_small: qty || null,
        }),
      }),
    );
    setAdding(null);
  }

  async function removeOne(it: any) {
    if (!confirm(`Remove "${it.name}" from this puja's Samagri list?`)) return;
    await run("Item removed", () =>
      api(`/admin/services/${serviceId}/samagri/${idOf(it)}`, { method: "DELETE" }),
    );
    toggle(idOf(it), false);
  }

  // Drag: a selected row carries every selected row of its own table; an unselected row carries itself.
  function onDragStart(e: DragEvent, it: any) {
    const id = idOf(it);
    const side = sideOf(it);
    const ids = selected.has(id) ? selectedRows.filter((r) => sideOf(r) === side).map(idOf) : [id];
    e.dataTransfer.setData("text/plain", JSON.stringify({ ids, side }));
    e.dataTransfer.effectAllowed = "move";
  }

  function onDrop(e: DragEvent, side: Side) {
    e.preventDefault();
    setDropSide(null);
    try {
      const data = JSON.parse(e.dataTransfer.getData("text/plain") || "{}");
      if (!Array.isArray(data.ids) || data.side === side) return;
      const n = data.ids.length;
      void bulk(
        data.ids,
        side === "kit" ? "move_to_kit" : "move_to_customer",
        `${n} item${n === 1 ? "" : "s"} moved to ${side === "kit" ? "kit" : "customer arranges"}`,
      );
    } catch {
      /* not one of our rows */
    }
  }

  function downloadCurrent() {
    const byId = new Map(samagriItems.map((s: any) => [String(s.id), s]));
    const aoa: unknown[][] = [
      ["Puja Name", serviceName],
      [
        'One row per item, in the order used in the puja. Who Provides: "B-Seva Kit" or "Customer Arranges". Optional Item: Yes or No.',
      ],
      [],
      HEADERS,
      ...[...linked]
        .sort((a, b) => Number(isKitItem(b)) - Number(isKitItem(a)) || (a.sort_order ?? 0) - (b.sort_order ?? 0))
        .map((it) => {
          const item = byId.get(idOf(it));
          const parts = splitQty(it.qty_small ?? it.quantity, it.unit);
          return [
            item?.name || it.name,
            item?.translations?.te || "",
            parts.qty,
            parts.unit,
            isKitItem(it) ? "B-Seva Kit" : "Customer Arranges",
            isOptional(it) ? "Yes" : "No",
          ];
        }),
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = [{ wch: 34 }, { wch: 26 }, { wch: 12 }, { wch: 16 }, { wch: 24 }, { wch: 17 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Samagri");
    const safe = serviceName.replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "") || "puja";
    XLSX.writeFile(wb, `Samagri-${safe}.xlsx`);
  }

  async function onFile(file: File | undefined) {
    if (fileRef.current) fileRef.current.value = "";
    if (!file) return;
    if (!/\.xlsx$/i.test(file.name)) {
      toast.error("Upload the Excel file (.xlsx)");
      return;
    }
    setBusy(true);
    try {
      const { puja, rows } = readTemplate(await file.arrayBuffer());
      if (!rows.length) throw new Error("The file has no items. Fill rows from row 5 down.");
      const result = await api<ImportResult>(`/admin/services/${serviceId}/samagri/import`, {
        method: "POST",
        body: JSON.stringify({ rows, dry_run: true, replace: true }),
      });
      setPreview({ puja, rows, result, replace: false });
    } catch (e: any) {
      toast.error(e?.message || "Could not read this file");
    } finally {
      setBusy(false);
    }
  }

  async function applyImport() {
    if (!preview) return;
    const p = preview;
    await run("", async () => {
      const res = await api<ImportResult>(`/admin/services/${serviceId}/samagri/import`, {
        method: "POST",
        body: JSON.stringify({ rows: p.rows, dry_run: false, replace: p.replace }),
      });
      const s = res.summary;
      toast.success(
        `Excel saved: ${s.added} added, ${s.updated} updated${s.removed ? `, ${s.removed} removed` : ""}` +
          (s.new_items ? ` (${s.new_items} new to the Samagri catalogue)` : ""),
      );
      loadSamagriItems();
    });
    setPreview(null);
    setSelected(new Set());
  }

  const pujaMismatch =
    preview && preview.puja && normName(preview.puja) !== normName(serviceName) ? preview.puja : null;

  function renderTable(side: Side) {
    const rows = lists[side];
    const kit = side === "kit";
    const ids = rows.map(idOf);
    const picked = ids.filter((id) => selected.has(id)).length;
    const all = ids.length > 0 && picked === ids.length;
    return (
      <div
        data-testid={`samagri-table-${side}`}
        onDragOver={(e) => {
          if (!canEdit) return;
          e.preventDefault();
          setDropSide(side);
        }}
        onDragLeave={() => setDropSide((s) => (s === side ? null : s))}
        onDrop={(e) => canEdit && onDrop(e, side)}
        className={cn(
          "min-w-0 rounded-xl border bg-background overflow-hidden transition-colors",
          dropSide === side && (kit ? "border-orange-400 border-dashed border-2" : "border-indigo-400 border-dashed border-2"),
        )}
      >
        <div
          className={cn(
            "flex items-center justify-between px-3 py-2.5 font-bold",
            kit
              ? "bg-orange-100 text-orange-900 dark:bg-orange-950/50 dark:text-orange-200"
              : "bg-indigo-100 text-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-200",
          )}
        >
          <span>{kit ? "Included in kit" : "Customer arranges"}</span>
          <span>{q ? `${rows.length} of ${totals[side]}` : totals[side]}</span>
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/40 text-xs text-muted-foreground">
              <th className="w-8 py-2 pl-3 text-left">
                {canEdit && (
                  <Checkbox
                    aria-label={`Select all ${kit ? "kit" : "customer"} items`}
                    checked={all ? true : picked ? "indeterminate" : false}
                    onCheckedChange={(v) => ids.forEach((id) => toggle(id, v === true))}
                  />
                )}
              </th>
              <th className="py-2 text-left font-semibold">Item</th>
              <th className="w-24 py-2 text-left font-semibold">Qty</th>
              <th className="w-24 py-2" />
            </tr>
          </thead>
          <tbody>
            {rows.map((it) => {
              const id = idOf(it);
              const isSel = selected.has(id);
              if (editing?.id === id) {
                return (
                  <tr key={id} className="border-b bg-orange-50/70 dark:bg-orange-950/20">
                    <td />
                    <td className="py-2 pr-2">
                      <div className="font-semibold">{it.name}</div>
                      <label className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Checkbox
                          checked={editing.optional}
                          onCheckedChange={(v) => setEditing({ ...editing, optional: v === true })}
                        />
                        Optional item
                      </label>
                    </td>
                    <td className="py-2 pr-1" colSpan={2}>
                      <div className="flex items-center gap-1">
                        <Input
                          aria-label="Quantity"
                          className="h-8 w-16 px-2"
                          value={editing.qty}
                          onKeyDown={stopEnter}
                          onChange={(e) => setEditing({ ...editing, qty: e.target.value })}
                        />
                        <Input
                          aria-label="Unit"
                          className="h-8 w-16 px-2"
                          placeholder="unit"
                          value={editing.unit}
                          onKeyDown={stopEnter}
                          onChange={(e) => setEditing({ ...editing, unit: e.target.value })}
                        />
                        <Button type="button" size="sm" className="h-8" disabled={busy} onClick={() => saveEdit(it)}>
                          Save
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-8 w-8"
                          aria-label="Cancel"
                          onClick={() => setEditing(null)}
                        >
                          <X className="size-4" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              }
              return (
                <tr
                  key={id}
                  draggable={canEdit}
                  onDragStart={(e) => onDragStart(e, it)}
                  className={cn("border-b last:border-b-0", isSel && "bg-orange-50 dark:bg-orange-950/30")}
                >
                  <td className="py-2 pl-1">
                    <div className="flex items-center gap-0.5">
                      {canEdit && <GripVertical className="size-3.5 cursor-grab text-muted-foreground/50" aria-hidden />}
                      {canEdit && (
                        <Checkbox
                          aria-label={`Select ${it.name}`}
                          checked={isSel}
                          onCheckedChange={(v) => toggle(id, v === true)}
                        />
                      )}
                    </div>
                  </td>
                  <td className="py-2 pr-2">
                    <span>{it.name}</span>
                    {isOptional(it) && (
                      <span className="ml-1.5 rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">
                        Optional
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-2 whitespace-nowrap">{qtyWithUnit(it.qty_small || it.quantity, it.unit) || "—"}</td>
                  <td className="py-2 pr-3 text-right whitespace-nowrap">
                    {canEdit && (
                      <>
                        <button
                          type="button"
                          className="text-xs font-semibold text-primary hover:underline"
                          onClick={() => startEdit(it)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${it.name}`}
                          className="ml-2 align-middle text-destructive hover:opacity-70"
                          onClick={() => removeOne(it)}
                        >
                          <X className="inline size-4" />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="px-3 py-4 text-center text-sm text-muted-foreground">
                  {q ? "No items match your search" : canEdit ? "No items yet. Add one, or drag items here." : "No items yet"}
                </td>
              </tr>
            )}
            {adding?.side === side && (
              <tr className={kit ? "bg-orange-50/60 dark:bg-orange-950/20" : "bg-indigo-50/60 dark:bg-indigo-950/20"}>
                <td colSpan={4} className="space-y-2 px-3 py-3">
                  <SamagriItemPicker
                    items={samagriItems}
                    addedIds={linked.map(idOf)}
                    value={adding.itemId}
                    onOpen={loadSamagriItems}
                    onChange={(id) => {
                      const existing = linked.find((it) => idOf(it) === id);
                      if (existing) {
                        toast.info(`${existing.name} is already in this list`);
                        setAdding(null);
                        startEdit(existing);
                        return;
                      }
                      const item = samagriItems.find((s: any) => String(s.id) === id);
                      setAdding({ ...adding, itemId: id, unit: String(item?.unit || adding.unit || "") });
                    }}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      aria-label="Quantity"
                      className="h-8 w-20"
                      placeholder="Qty"
                      value={adding.qty}
                      onKeyDown={stopEnter}
                      onChange={(e) => setAdding({ ...adding, qty: e.target.value })}
                    />
                    <Input
                      aria-label="Unit"
                      className="h-8 w-20"
                      placeholder="Unit"
                      value={adding.unit}
                      onKeyDown={stopEnter}
                      onChange={(e) => setAdding({ ...adding, unit: e.target.value })}
                    />
                    <label className="flex items-center gap-1.5 text-xs">
                      <Checkbox
                        checked={adding.optional}
                        onCheckedChange={(v) => setAdding({ ...adding, optional: v === true })}
                      />
                      Optional
                    </label>
                    <div className="ml-auto flex gap-1">
                      <Button type="button" size="sm" className="h-8" disabled={busy} onClick={saveAdd}>
                        Add
                      </Button>
                      <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => setAdding(null)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Not in the list?{" "}
                    <a href={adminPath("/samagri")} target="_blank" rel="noreferrer" className="text-primary underline">
                      Add it in the Samagri tab
                    </a>{" "}
                    first, or upload it in the Excel.
                  </p>
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {canEdit && adding?.side !== side && (
          <button
            type="button"
            className={cn(
              "w-full border-t px-3 py-2.5 text-left text-sm font-semibold hover:bg-muted/40",
              kit ? "text-orange-600" : "text-indigo-700 dark:text-indigo-300",
            )}
            onClick={() => {
              setEditing(null);
              setAdding({ side, itemId: "", qty: "", unit: "", optional: false });
            }}
          >
            + {kit ? "Add to kit" : "Add for customer"}
          </button>
        )}
      </div>
    );
  }

  const kitSel = selectedRows.filter((r) => sideOf(r) === "kit").map(idOf);
  const custSel = selectedRows.filter((r) => sideOf(r) === "customer").map(idOf);

  return (
    <div className="space-y-3">
      <div className={cn("flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3", st.box)}>
        <div className="flex items-start gap-2 text-sm">
          <st.Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <span className="font-bold">{st.label}</span>
            <span className="ml-2">{st.note}</span>
          </span>
        </div>
        <Select value={status} onValueChange={(v) => changeStatus(v as SamagriReviewStatus)} disabled={!canEdit}>
          <SelectTrigger className="w-[13rem] bg-background text-foreground" aria-label="Samagri list status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="VERIFIED">Ready for customers</SelectItem>
            <SelectItem value="UNVERIFIED">Not ready</SelectItem>
            <SelectItem value="NEEDS_REVIEW">Needs review</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="min-w-[12rem] flex-1"
          placeholder={`Search ${linked.length} items`}
          value={query}
          onKeyDown={stopEnter}
          onChange={(e) => setQuery(e.target.value)}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline">
              <Download className="mr-1.5 size-4" /> Download Excel <ChevronDown className="ml-1 size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem asChild>
              <a href={TEMPLATE_URL} download="BSeva-Samagri-Template.xlsx">
                Blank template (with dropdowns)
              </a>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={downloadCurrent} disabled={!linked.length}>
              This puja's current list
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {canEdit && (
          <>
            <Button type="button" variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
              <Upload className="mr-1.5 size-4" /> Upload Excel
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="hidden"
              data-testid="samagri-excel-input"
              onChange={(e) => onFile(e.target.files?.[0])}
            />
          </>
        )}
      </div>

      {canEdit && selectedRows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#16233F] px-4 py-2.5 text-sm text-white">
          <span className="font-semibold">
            {selectedRows.length} item{selectedRows.length === 1 ? "" : "s"} selected
          </span>
          <div className="flex flex-wrap gap-1.5">
            {kitSel.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => bulk(kitSel, "move_to_customer", `${kitSel.length} moved to customer arranges`)}
              >
                Move to customer →
              </Button>
            )}
            {custSel.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => bulk(custSel, "move_to_kit", `${custSel.length} moved to kit`)}
              >
                ← Move to kit
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => bulk(selectedRows.map(idOf), "set_optional", "Marked optional")}
            >
              Mark optional
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => bulk(selectedRows.map(idOf), "set_required", "Marked required")}
            >
              Mark required
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="text-destructive"
              disabled={busy}
              onClick={() => {
                if (confirm(`Remove ${selectedRows.length} item(s) from this puja's Samagri list?`)) {
                  void bulk(selectedRows.map(idOf), "remove", `${selectedRows.length} removed`);
                }
              }}
            >
              Remove
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-white hover:bg-white/10 hover:text-white"
              onClick={() => setSelected(new Set())}
            >
              Clear
            </Button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {renderTable("kit")}
        {renderTable("customer")}
      </div>
      {canEdit && (
        <p className="text-xs text-muted-foreground">
          Tick items to move, mark or remove many at once, or drag a row to the other table. If the customer doesn't buy
          the kit, kit items move to their "arrange" list.
        </p>
      )}

      <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="sm:max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Check the Excel before saving</DialogTitle>
          </DialogHeader>
          {preview && (
            <div className="space-y-3 text-sm">
              {pujaMismatch && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  This file says "{pujaMismatch}", but you're editing "{serviceName}". Make sure it's the right file.
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <span className="rounded-full bg-muted px-3 py-1">{preview.result.summary.items} items in file</span>
                <span className="rounded-full bg-emerald-100 px-3 py-1 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                  {preview.result.summary.added} to add
                </span>
                <span className="rounded-full bg-amber-100 px-3 py-1 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                  {preview.result.summary.updated} to update
                </span>
                <span className="rounded-full bg-muted px-3 py-1">{preview.result.summary.unchanged} no change</span>
                {(preview.result.skipped_rows?.length ?? 0) > 0 && (
                  <span className="rounded-full bg-rose-100 px-3 py-1 text-rose-800 dark:bg-rose-950 dark:text-rose-300">
                    {preview.result.skipped_rows!.length} left out
                  </span>
                )}
                {preview.result.summary.new_items > 0 && (
                  <span className="rounded-full bg-violet-100 px-3 py-1 text-violet-800 dark:bg-violet-950 dark:text-violet-300">
                    {preview.result.summary.new_items} new to the Samagri catalogue
                  </span>
                )}
              </div>
              {preview.result.errors.length > 0 && (
                <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950/40 dark:text-red-300">
                  <p className="font-semibold">Fix these rows in the Excel and upload again:</p>
                  <ul className="mt-1 list-disc pl-5">
                    {preview.result.errors.map((e) => (
                      <li key={e}>{e}</li>
                    ))}
                  </ul>
                </div>
              )}
              {(preview.result.skipped_rows?.length ?? 0) > 0 && (
                <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
                  <p className="font-semibold">
                    Not saved: {preview.result.skipped_rows!.length} row{preview.result.skipped_rows!.length === 1 ? "" : "s"} with no item name
                  </p>
                  <p className="mt-1">
                    Row {preview.result.skipped_rows!.join(", ")}. These rows are left out. To include them, add the item
                    name in the Excel and upload again.
                  </p>
                </div>
              )}
              {(preview.result.no_quantity?.length ?? 0) > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  <p className="font-semibold">
                    Saved without a quantity: {preview.result.no_quantity!.length} item{preview.result.no_quantity!.length === 1 ? "" : "s"}
                  </p>
                  <ul className="mt-1 list-disc pl-5">
                    {preview.result.no_quantity!.map((r) => (
                      <li key={r.row}>
                        Row {r.row}: {r.item_name}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-xs">Fine for items like clothes or Dakshina. Add a quantity in the Excel if one is needed.</p>
                </div>
              )}
              <div className="overflow-hidden rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-2 py-1.5 text-left">Row</th>
                      <th className="px-2 py-1.5 text-left">Item</th>
                      <th className="px-2 py-1.5 text-left">Qty</th>
                      <th className="px-2 py-1.5 text-left">Who provides</th>
                      <th className="px-2 py-1.5 text-left">Optional</th>
                      <th className="px-2 py-1.5 text-left">What happens</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.result.rows.map((r) => (
                      <tr key={r.row} className="border-t">
                        <td className="px-2 py-1.5 text-muted-foreground">{r.row}</td>
                        <td className="px-2 py-1.5">
                          {r.item_name}
                          {r.matched_name && normName(r.matched_name) !== normName(r.item_name) && (
                            <span className="block text-xs text-muted-foreground">matches "{r.matched_name}"</span>
                          )}
                        </td>
                        <td className="px-2 py-1.5">
                          {qtyWithUnit(r.qty, r.unit) || <span className="text-amber-700 dark:text-amber-300">No quantity</span>}
                        </td>
                        <td className="px-2 py-1.5">{r.provided_by === "BSEVA" ? "B-Seva kit" : "Customer arranges"}</td>
                        <td className="px-2 py-1.5">{r.optional ? "Yes" : "No"}</td>
                        <td className="px-2 py-1.5">
                          <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", ACTION_LABEL[r.action].cls)}>
                            {ACTION_LABEL[r.action].text}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {preview.result.summary.removed > 0 && (
                <label className="flex items-start gap-2 rounded-lg border px-3 py-2">
                  <Checkbox
                    className="mt-0.5"
                    checked={preview.replace}
                    onCheckedChange={(v) => setPreview({ ...preview, replace: v === true })}
                  />
                  <span>
                    Also remove the {preview.result.summary.removed} item
                    {preview.result.summary.removed === 1 ? "" : "s"} on this puja that {preview.result.summary.removed === 1 ? "isn't" : "aren't"} in
                    the file
                    <span className="block text-xs text-muted-foreground">Leave this off to keep them.</span>
                  </span>
                </label>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPreview(null)}>
              Cancel
            </Button>
            <Button type="button" disabled={busy || !preview?.result.ok} onClick={applyImport}>
              Save {preview?.result.summary.items ?? 0} item{preview?.result.summary.items === 1 ? "" : "s"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
