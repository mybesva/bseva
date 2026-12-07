import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import AdminLayout from "@/components/AdminLayout";
import { adminPath } from "@/const";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { adminServiceActivationError, buildAdminServicePayload, uniqueServiceSlug, type AdminServiceForm } from "@bseva/config";
import { copyTextSafely } from "@/lib/browserActions";
import { SamagriItemPicker } from "@/components/admin/SamagriItemPicker";
import { LeadHoursControl } from "@/components/admin/LeadHoursControl";
import { api, rupees, apiBase, getToken } from "@/lib/api";
import { useAuth } from "@/_core/hooks/useAuth";
import { usePublicConfig } from "@/hooks/usePublicConfig";
import { toast } from "sonner";
import { Copy, FolderTree, ImageIcon, Package, Pencil, Plus, Search, X } from "lucide-react";

const KIT_PROVIDERS = ["BSEVA", "PUJARI", "INCLUDED_IN_SAMAGRI_PACKAGE"];
const isKitItem = (it: { provided_by?: string | null }) =>
  KIT_PROVIDERS.includes(String(it.provided_by || "").toUpperCase());

/** Stored quantities sometimes include the unit: "50g" → 50 + g, "15 pcs" → 15 + pcs. */
function splitQty(value: unknown, unit?: string | null): { qty: string; unit: string } {
  const text = String(value ?? "").trim();
  const m = text.match(/^(\d+(?:\.\d+)?)\s*(.*)$/);
  return m ? { qty: m[1], unit: m[2] || unit || "" } : { qty: text, unit: unit || "" };
}

/** "15" + "pcs" → "15 pcs"; "15 pcs" + "pcs" → "15 pcs" (stored values sometimes include the unit). */
function qtyWithUnit(value: unknown, unit?: string | null): string {
  const v = String(value ?? "").trim();
  if (!v || !unit || /[a-z]/i.test(v)) return v;
  return `${v} ${unit}`;
}
import { serviceImageUrl } from "@/lib/serviceImage";
import { useAdminCan } from "@/hooks/useAdminPermissions";

const PROVIDERS = [
  { value: "included", label: "Included in Price" },
  { value: "customer", label: "Customer Provides" },
  { value: "pujari", label: "Pujari Provides" },
  { value: "reimbursable", label: "Pujari Provides, Reimbursed" },
];

type CategoryRow = {
  id: string;
  slug: string;
  name: string;
  description?: string;
  sort_order: number;
  active: boolean;
};

const emptyCategoryForm = {
  slug: "",
  name: "",
  description: "",
  sort_order: 0,
  active: true,
};

const emptyForm = {
  name: "",
  slug: "",
  description: "",
  short_description: "",
  full_description: "",
  benefits: "",
  local_name: "",
  spiritual_meaning: "",
  common_occasions: "",
  deity: "",
  tradition_notes: "",
  location_notes: "",
  whats_included: "",
  admin_notes: "",
  process_steps_text: "",
  priests_min: 1,
  priests_max: 1,
  homa_included: false,
  prasadam_included: true,
  sankalpa_required: true,
  languages_text: "en, hi, te",
  online_nri_price_paise: null as number | null,
  virtual_domestic_price_paise: null as number | null,
  virtual_international_price_paise: null as number | null,
  category: "puja",
  category_slugs: [] as string[],
  search_aliases_text: "",
  required_level: 2,
  standard_price_paise: null as number | null,
  premium_price_paise: null as number | null,
  basic_price_paise: null as number | null,
  main_puja_price_paise: null as number | null,
  samagri_price_paise: 0,
  alankaram_price_paise: 0,
  food_price_paise: 0,
  samagri_provider: "included",
  alankaram_provider: "included",
  food_provider: "included",
  muhurta_consultation_enabled: false,
  muhurta_fee_paise: 0,
  dakshina_share_percent: 85,
  dakshina_amount_paise: null as number | null,
  premium_dakshina_amount_paise: null as number | null,
  premium_dakshina_share_percent: null as number | null,
  requires_muhurta: false,
  duration_minutes: 90,
  pujaris_required: 1,
  basic_pujaris_required: null as number | null,
  standard_pujaris_required: null as number | null,
  premium_pujaris_required: null as number | null,
  virtual_available: false,
  active: false,
  samagri_available: true,
  alankaram_available: false,
  food_available: false,
  image_path: "",
  image_url: "",
  is_popular: false,
  is_featured_home: false,
  is_seasonal: false,
  display_order: 1000,
  homepage_rank: null as number | null,
  pricing_status: "awaiting_pricing" as "priced" | "awaiting_pricing",
  samagri_review_status: "UNVERIFIED" as "UNVERIFIED" | "VERIFIED" | "NEEDS_REVIEW",
};

function parseAliases(text: string): string[] {
  return text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatPriceInput(paise: number | null | undefined): string {
  if (paise == null) return "";
  return String(paise / 100);
}

export default function ServicesAdmin() {
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const isSuper = user?.role === "super_admin";
  const { can } = useAdminCan();
  const canServices = can("manage_services");
  const canSamagri = can("manage_samagri");
  const { config: publicConfig } = usePublicConfig();
  const virtualFlagOn = Boolean(publicConfig.virtual_puja_enabled);

  const [rows, setRows] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [catalogCategories, setCatalogCategories] = useState<CategoryRow[]>([]);
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [samagriItems, setSamagriItems] = useState<any[]>([]);
  const [linked, setLinked] = useState<any[]>([]);
  const [linkItemId, setLinkItemId] = useState("");
  const [linkQty, setLinkQty] = useState("");
  // Medium / Large / Grand qty; empty = follow the Small qty × size factor.
  const [linkUnit, setLinkUnit] = useState("");
  const [linkCategory, setLinkCategory] = useState("PUJA_SAMAGRI");
  const [linkProvidedBy, setLinkProvidedBy] = useState("CUSTOMER");
  const [imageUploading, setImageUploading] = useState(false);
  const [imagePreviewKey, setImagePreviewKey] = useState(0);
  const [linkOptional, setLinkOptional] = useState(false);

  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [categoryEditId, setCategoryEditId] = useState<string | null>(null);
  const [categorySaving, setCategorySaving] = useState(false);
  const [categoryForm, setCategoryForm] = useState(emptyCategoryForm);

  async function loadCategories() {
    setCatalogCategories(await api<CategoryRow[]>("/admin/service-categories"));
  }

  async function load() {
    setRows(await api<any[]>("/admin/services"));
  }

  function isAvailable(s: any) {
    return (
      s.active !== false &&
      s.pricing_status === "priced" &&
      s.standard_price_paise != null &&
      (s.bookable === undefined ? true : Boolean(s.bookable))
    );
  }

  async function toggleAvailability(s: any, available: boolean) {
    try {
      await api(`/admin/services/${s.id}/availability`, {
        method: "PATCH",
        body: JSON.stringify({ available }),
      });
      toast.success(available ? `${s.name} is now Available` : `${s.name} set to Coming Soon`);
      await load();
    } catch (e: any) {
      toast.error(e.message || "Could not update availability");
    }
  }

  useEffect(() => {
    void load().catch((e) => toast.error(e.message));
    void loadCategories().catch((e) => toast.error(e.message));
    loadSamagriItems();
  }, []);

  function loadSamagriItems() {
    api<any[]>("/samagri/items")
      .then(setSamagriItems)
      .catch(() => setSamagriItems([]));
  }

  function resetLinkForm() {
    setLinkItemId("");
    setLinkQty("");
    setLinkUnit("");
    setLinkCategory("PUJA_SAMAGRI");
    setLinkProvidedBy("CUSTOMER");
    setLinkOptional(false);
  }

  // Load into the form; saving again updates the same row.
  function editLinkedItem(it: any) {
    const parts = splitQty(it.qty_small ?? it.quantity, it.unit);
    const provider = String(it.provided_by || "CUSTOMER").toUpperCase();
    setLinkItemId(String(it.samagri_item_id));
    setLinkQty(parts.qty);
    setLinkUnit(parts.unit);
    setLinkCategory(String(it.category || "PUJA_SAMAGRI"));
    setLinkProvidedBy(provider === "OPTIONAL" ? "CUSTOMER" : provider);
    setLinkOptional(Boolean(it.optional) || provider === "OPTIONAL");
  }

  async function loadLinked(serviceId: string) {
    try {
      setLinked(await api<any[]>(`/services/${serviceId}/samagri`));
    } catch {
      setLinked([]);
    }
  }

  function toggleCategorySlug(slug: string, checked: boolean) {
    setForm((prev) => ({
      ...prev,
      category_slugs: checked
        ? [...prev.category_slugs, slug]
        : prev.category_slugs.filter((s) => s !== slug),
    }));
  }

  function openAdd() {
    setEditId(null);
    setImagePreviewKey(0);
    setForm({ ...emptyForm, virtual_available: virtualFlagOn });
    setLinked([]);
    setOpen(true);
  }

  function openEdit(s: any) {
    setEditId(s.id);
    setImagePreviewKey(Date.now());
    const categorySlugs =
      Array.isArray(s.categories) && s.categories.length
        ? s.categories.map((c: { slug: string }) => c.slug)
        : [];
    setForm({
      name: s.name || "",
      slug: s.slug || "",
      description: s.description || "",
      short_description: s.short_description || "",
      full_description: s.full_description || "",
      benefits: s.benefits || "",
      local_name: s.local_name || "",
      spiritual_meaning: s.spiritual_meaning || "",
      common_occasions: s.common_occasions || "",
      deity: s.deity || "",
      tradition_notes: s.tradition_notes || "",
      location_notes: s.location_notes || "",
      whats_included: s.whats_included || "",
      admin_notes: s.admin_notes || "",
      process_steps_text: Array.isArray(s.process_steps)
        ? s.process_steps.map((st: { text?: string }) => st.text || "").filter(Boolean).join("\n")
        : "",
      priests_min: s.priests_min || s.pujaris_required || 1,
      priests_max: s.priests_max || s.pujaris_required || 1,
      homa_included: Boolean(s.homa_included),
      prasadam_included: s.prasadam_included !== false,
      sankalpa_required: s.sankalpa_required !== false,
      languages_text: Array.isArray(s.languages) ? s.languages.join(", ") : "en, hi, te",
      online_nri_price_paise: s.online_nri_price_paise != null ? Number(s.online_nri_price_paise) : null,
      virtual_domestic_price_paise:
        s.virtual_domestic_price_paise != null
          ? Number(s.virtual_domestic_price_paise)
          : s.online_nri_price_paise != null
            ? Number(s.online_nri_price_paise)
            : null,
      virtual_international_price_paise:
        s.virtual_international_price_paise != null
          ? Number(s.virtual_international_price_paise)
          : s.online_nri_price_paise != null
            ? Number(s.online_nri_price_paise)
            : null,
      category: s.category || "puja",
      category_slugs: categorySlugs,
      search_aliases_text: Array.isArray(s.search_aliases) ? s.search_aliases.join(", ") : "",
      required_level: s.required_level || 2,
      standard_price_paise: s.standard_price_paise != null ? Number(s.standard_price_paise) : null,
      premium_price_paise: s.premium_price_paise != null ? Number(s.premium_price_paise) : null,
      basic_price_paise: s.basic_price_paise != null ? Number(s.basic_price_paise) : null,
      main_puja_price_paise:
        s.main_puja_price_paise != null
          ? Number(s.main_puja_price_paise)
          : s.standard_price_paise != null
            ? Number(s.standard_price_paise)
            : null,
      samagri_price_paise: Number(s.samagri_price_paise) || 0,
      alankaram_price_paise: Number(s.alankaram_price_paise) || 0,
      food_price_paise: Number(s.food_price_paise) || 0,
      samagri_provider: s.samagri_provider || "included",
      alankaram_provider: s.alankaram_provider || "included",
      food_provider: s.food_provider || "included",
      muhurta_consultation_enabled: Boolean(s.muhurta_consultation_enabled),
      muhurta_fee_paise: Number(s.muhurta_fee_paise) || 0,
      dakshina_share_percent:
        s.dakshina_share_percent != null ? Number(s.dakshina_share_percent) : 85,
      dakshina_amount_paise: Number(s.dakshina_amount_paise) > 0 ? Number(s.dakshina_amount_paise) : null,
      premium_dakshina_amount_paise:
        Number(s.premium_dakshina_amount_paise) > 0 ? Number(s.premium_dakshina_amount_paise) : null,
      premium_dakshina_share_percent:
        s.premium_dakshina_share_percent != null ? Number(s.premium_dakshina_share_percent) : null,
      requires_muhurta: Boolean(s.requires_muhurta),
      duration_minutes: s.duration_minutes || 90,
      pujaris_required: s.pujaris_required || 1,
      basic_pujaris_required: s.basic_pujaris_required != null ? Number(s.basic_pujaris_required) : null,
      standard_pujaris_required:
        s.standard_pujaris_required != null ? Number(s.standard_pujaris_required) : null,
      premium_pujaris_required:
        s.premium_pujaris_required != null ? Number(s.premium_pujaris_required) : null,
      virtual_available: s.virtual_available !== false,
      active: s.active !== false,
      samagri_available: s.samagri_available !== false,
      alankaram_available: Boolean(s.alankaram_available),
      food_available: Boolean(s.food_available),
      image_path: s.image_path || "",
      image_url: s.image_url || "",
      is_popular: Boolean(s.is_popular),
      is_featured_home: Boolean(s.is_featured_home),
      is_seasonal: Boolean(s.is_seasonal),
      display_order: s.display_order ?? 1000,
      homepage_rank: s.homepage_rank != null ? Number(s.homepage_rank) : null,
      pricing_status: s.pricing_status === "priced" ? "priced" : "awaiting_pricing",
      samagri_review_status: (s.samagri_review_status || "UNVERIFIED") as
        | "UNVERIFIED"
        | "VERIFIED"
        | "NEEDS_REVIEW",
    });
    setLinkItemId("");
    setLinkQty("");
    setLinkUnit("");
    setLinkCategory("PUJA_SAMAGRI");
    setLinkProvidedBy("CUSTOMER");
    setLinkOptional(false);
    void loadLinked(s.id);
    setOpen(true);
  }

  function openCategoryAdd() {
    setCategoryEditId(null);
    setCategoryForm(emptyCategoryForm);
  }

  function openCategoryEdit(c: CategoryRow) {
    setCategoryEditId(c.id);
    setCategoryForm({
      slug: c.slug,
      name: c.name,
      description: c.description || "",
      sort_order: c.sort_order ?? 0,
      active: c.active !== false,
    });
  }

  async function handleCategorySave(e: React.FormEvent) {
    e.preventDefault();
    setCategorySaving(true);
    try {
      const slug =
        categoryForm.slug ||
        categoryForm.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/(^-|-$)/g, "");
      const payload = {
        ...categoryForm,
        slug,
        sort_order: Math.round(Number(categoryForm.sort_order) || 0),
      };
      if (categoryEditId) {
        await api(`/admin/service-categories/${categoryEditId}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        toast.success("Category updated");
      } else {
        await api("/admin/service-categories", { method: "POST", body: JSON.stringify(payload) });
        toast.success("Category added");
      }
      setCategoryForm(emptyCategoryForm);
      setCategoryEditId(null);
      await loadCategories();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setCategorySaving(false);
    }
  }

  // A saved puja keeps its slug even if renamed, so links already shared keep working.
  const serviceSlug = editId
    ? form.slug
    : form.name.trim()
      ? uniqueServiceSlug(form.name, rows.map((r) => String(r.slug)))
      : "";
  const serviceLink = serviceSlug ? `${window.location.origin}/services/${serviceSlug}` : "";

  async function copyServiceLink() {
    try {
      await copyTextSafely(serviceLink);
      toast.success("Link copied");
    } catch {
      toast.error("Could not copy the link");
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const activationError = adminServiceActivationError(form);
    if (activationError) {
      toast.error(activationError);
      return;
    }
    setSaving(true);
    try {
      const payload = buildAdminServicePayload({ ...form, slug: serviceSlug } as AdminServiceForm);
      if (editId) {
        await api(`/admin/services/${editId}`, { method: "PUT", body: JSON.stringify(payload) });
        toast.success("Service & pricing updated");
      } else {
        await api("/admin/services", { method: "POST", body: JSON.stringify(payload) });
        toast.success("Service added");
      }
      setForm(emptyForm);
      setEditId(null);
      setOpen(false);
      await load();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <AdminLayout>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div>
          <p className="text-sm text-muted-foreground">
            Edit each puja’s name, catalog details, categories, and Standard / Premium pricing.
            {isSuper ? " As Super Admin you can change all services and costs." : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className="gap-2" onClick={() => setCategoriesOpen(true)}>
            <FolderTree size="1rem" />
            Categories
          </Button>
          <Button variant="outline" onClick={() => setLocation(adminPath("/pricing"))}>
            Location & Surge Pricing
          </Button>
          {canServices && (
            <Button onClick={openAdd} className="gap-2">
              <Plus size="1rem" />
              Add service
            </Button>
          )}
        </div>
      </div>

      <div className="relative mb-4 max-w-md">
        <Search size="1rem" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by name, slug, category or alias"
          aria-label="Search services"
          className="pl-9 pr-9"
        />
        {search ? (
          <button
            type="button"
            onClick={() => setSearch("")}
            aria-label="Clear search"
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
          >
            <X size="1rem" />
          </button>
        ) : null}
      </div>

      {!virtualFlagOn && isSuper && (
        <p className="text-sm text-muted-foreground mb-4 rounded-md border border-dashed px-3 py-2">
          Virtual & Online Puja is currently off. Enable it under{" "}
          <Link href={adminPath("/settings")} className="text-primary underline-offset-2 hover:underline">
            Settings → Virtual & Online Puja
          </Link>
          .
        </p>
      )}

      <Dialog open={categoriesOpen} onOpenChange={setCategoriesOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="">Service Categories</DialogTitle>
          </DialogHeader>
          {canServices && (
          <form id="category-form" onSubmit={handleCategorySave} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="cat-name">Name</Label>
                <Input
                  id="cat-name"
                  value={categoryForm.name}
                  onChange={(e) => setCategoryForm({ ...categoryForm, name: e.target.value })}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="cat-slug">Slug</Label>
                <Input
                  id="cat-slug"
                  placeholder="Auto from name if blank"
                  value={categoryForm.slug}
                  onChange={(e) => setCategoryForm({ ...categoryForm, slug: e.target.value })}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="cat-sort">Sort Order</Label>
                <Input
                  id="cat-sort"
                  type="number"
                  value={categoryForm.sort_order}
                  onChange={(e) =>
                    setCategoryForm({ ...categoryForm, sort_order: Number(e.target.value) || 0 })
                  }
                />
              </div>
              <label className="flex items-center gap-2 text-sm pt-8">
                <Checkbox
                  checked={categoryForm.active}
                  onCheckedChange={(v) => setCategoryForm({ ...categoryForm, active: !!v })}
                />
                Active
              </label>
            </div>
            <div className="space-y-2">
              <Label htmlFor="cat-desc">Description (Optional)</Label>
              <Textarea
                id="cat-desc"
                rows={2}
                value={categoryForm.description}
                onChange={(e) => setCategoryForm({ ...categoryForm, description: e.target.value })}
              />
            </div>
            <div className="flex gap-2">
              <Button type="submit" disabled={categorySaving}>
                {categorySaving ? "Saving…" : categoryEditId ? "Update Category" : "Add Category"}
              </Button>
              {categoryEditId && (
                <Button type="button" variant="outline" onClick={openCategoryAdd}>
                  Cancel Edit
                </Button>
              )}
            </div>
          </form>
          )}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Slug</TableHead>
                <TableHead>Order</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {catalogCategories.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">{c.name}</TableCell>
                  <TableCell className="text-muted-foreground text-sm">{c.slug}</TableCell>
                  <TableCell>{c.sort_order}</TableCell>
                  <TableCell>
                    <Badge variant={c.active ? "default" : "secondary"}>
                      {c.active ? "active" : "inactive"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    {canServices && (
                      <Button size="sm" variant="outline" onClick={() => openCategoryEdit(c)}>
                        Edit
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {catalogCategories.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-muted-foreground py-6">
                    No categories yet.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </DialogContent>
      </Dialog>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader className="sticky -top-6 z-20 -mx-6 -mt-6 bg-background px-6 pt-6 pb-3 border-b border-border/70">
            <p className="text-sm font-semibold text-primary">
              {!editId ? "Add puja service" : canServices ? "Edit Puja Service" : "Puja Samagri"}
            </p>
            <DialogTitle className="text-xl font-bold text-foreground pr-8 leading-snug">
              {form.name.trim() || (editId ? "Untitled Puja" : "New Puja")}
            </DialogTitle>
          </DialogHeader>
          <form id="add-service-form" onSubmit={handleSave} className="space-y-4">
            <Tabs defaultValue={canServices ? "basic" : "samagri"} className="w-full">
              <TabsList className="flex flex-wrap h-auto gap-1 justify-start">
                {canServices && (
                  <>
                    <TabsTrigger value="basic">Basic</TabsTrigger>
                    <TabsTrigger value="content">Content</TabsTrigger>
                    <TabsTrigger value="process">Process</TabsTrigger>
                    <TabsTrigger value="images">Images</TabsTrigger>
                    <TabsTrigger value="pricing">Pricing</TabsTrigger>
                    <TabsTrigger value="featured">Featured</TabsTrigger>
                  </>
                )}
                <TabsTrigger value="samagri">Samagri</TabsTrigger>
                {canServices && <TabsTrigger value="advanced">Advanced</TabsTrigger>}
              </TabsList>

              <TabsContent value="basic" className="space-y-4 mt-4">
            <p className="text-xs font-bold uppercase tracking-wide text-primary">Basic Information</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="service-name">Puja / Service Name</Label>
                <Input
                  id="service-name"
                  placeholder="e.g. Satyanarayan Puja"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="service-local">Local Name (Optional)</Label>
                <Input
                  id="service-local"
                  value={form.local_name}
                  onChange={(e) => setForm({ ...form, local_name: e.target.value })}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Deity</Label>
                <Input value={form.deity} onChange={(e) => setForm({ ...form, deity: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label>Languages (Comma-Separated)</Label>
                <Input
                  value={form.languages_text}
                  onChange={(e) => setForm({ ...form, languages_text: e.target.value })}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="service-slug">Slug (URL)</Label>
              <div className="flex gap-2">
                <Input
                  id="service-slug"
                  readOnly
                  placeholder="Created automatically from the puja name"
                  value={serviceLink}
                  className="bg-muted/40"
                />
                <Button
                  type="button"
                  variant="outline"
                  className="gap-1.5 shrink-0"
                  disabled={!serviceLink}
                  onClick={() => void copyServiceLink()}
                >
                  <Copy size="0.875rem" />
                  Copy
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {editId
                  ? "Stays the same even if the name changes, so shared links keep working."
                  : "Created from the puja name. The link works once this puja is saved."}
              </p>
            </div>
            <div className="space-y-2">
              <Label>Catalog Categories</Label>
              <div className="rounded-lg border p-3 max-h-36 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-2">
                {catalogCategories.map((c) => (
                  <label key={c.id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={form.category_slugs.includes(c.slug)}
                      onCheckedChange={(v) => toggleCategorySlug(c.slug, !!v)}
                      disabled={!c.active && !form.category_slugs.includes(c.slug)}
                    />
                    {c.name}
                  </label>
                ))}
                {catalogCategories.length === 0 && (
                  <p className="text-sm text-muted-foreground col-span-2">
                    No categories yet. Use the Categories button to add some.
                  </p>
                )}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="service-aliases">Search Aliases</Label>
              <Input
                id="service-aliases"
                placeholder="Comma-separated, e.g. Satyanarayana, Satya Narayan"
                value={form.search_aliases_text}
                onChange={(e) => setForm({ ...form, search_aliases_text: e.target.value })}
              />
            </div>
              </TabsContent>

              <TabsContent value="content" className="space-y-4 mt-4">
            <p className="text-xs font-bold uppercase tracking-wide text-primary">Content</p>
            <div className="space-y-2">
              <Label htmlFor="service-short">Short Description</Label>
              <Textarea
                id="service-short"
                placeholder="One-line summary for listings"
                value={form.short_description}
                onChange={(e) => setForm({ ...form, short_description: e.target.value })}
                rows={2}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="service-full">Full Description</Label>
              <Textarea
                id="service-full"
                placeholder="Detailed description for the service page"
                value={form.full_description}
                onChange={(e) => setForm({ ...form, full_description: e.target.value })}
                rows={3}
              />
            </div>
            <div className="space-y-2">
              <Label>Spiritual Meaning / Purpose</Label>
              <textarea
                className="w-full min-h-[4.375rem] rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={form.spiritual_meaning}
                onChange={(e) => setForm({ ...form, spiritual_meaning: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label>Common Occasions</Label>
              <textarea
                className="w-full min-h-[3.75rem] rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={form.common_occasions}
                onChange={(e) => setForm({ ...form, common_occasions: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="service-benefits">Benefits / Purpose</Label>
              <Textarea
                id="service-benefits"
                value={form.benefits}
                onChange={(e) => setForm({ ...form, benefits: e.target.value })}
                rows={2}
              />
            </div>
            <div className="space-y-2">
              <Label>What&apos;s Included</Label>
              <Textarea
                value={form.whats_included}
                onChange={(e) => setForm({ ...form, whats_included: e.target.value })}
                rows={2}
              />
            </div>
            <div className="space-y-2">
              <Label>Location Notes</Label>
              <Input
                value={form.location_notes}
                onChange={(e) => setForm({ ...form, location_notes: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label>Tradition / Regional Notes</Label>
              <Textarea
                value={form.tradition_notes}
                onChange={(e) => setForm({ ...form, tradition_notes: e.target.value })}
                rows={2}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="service-description">Legacy Description (Optional)</Label>
              <Textarea
                id="service-description"
                placeholder="Fallback if short description is empty"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                rows={2}
              />
            </div>
              </TabsContent>

              <TabsContent value="process" className="space-y-4 mt-4">
            <p className="text-xs font-bold uppercase tracking-wide text-primary">Process</p>
            <div className="space-y-2">
              <Label>Process Steps (One per Line)</Label>
              <textarea
                className="w-full min-h-[6.25rem] rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={form.process_steps_text}
                onChange={(e) => setForm({ ...form, process_steps_text: e.target.value })}
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Priests Min</Label>
                <Input
                  type="number"
                  value={form.priests_min}
                  onChange={(e) => setForm({ ...form, priests_min: Number(e.target.value) || 1 })}
                />
              </div>
              <div className="space-y-2">
                <Label>Priests Max</Label>
                <Input
                  type="number"
                  value={form.priests_max}
                  onChange={(e) => setForm({ ...form, priests_max: Number(e.target.value) || 1 })}
                />
              </div>
            </div>
              </TabsContent>

              <TabsContent value="images" className="space-y-4 mt-4">
            <p className="text-xs font-bold uppercase tracking-wide text-primary">Images</p>
            <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-4">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-base">Service Image</Label>
                {(form.image_url || form.image_path) ? (
                  <Badge variant="secondary" className="text-xs">Assigned</Badge>
                ) : (
                  <Badge variant="outline" className="text-xs">Using Placeholder</Badge>
                )}
              </div>
              <div className="flex flex-col sm:flex-row gap-4 items-start">
                <div className="w-full sm:w-56 shrink-0 space-y-2">
                  <p className="text-xs text-muted-foreground">Current image</p>
                  <div className="w-full aspect-[4/3] rounded-md overflow-hidden bg-muted border">
                    <img
                      key={imagePreviewKey}
                      src={serviceImageUrl(form, { cacheBust: imagePreviewKey || undefined })}
                      alt={form.name ? `${form.name} cover` : "Service cover preview"}
                      className="w-full h-full object-cover"
                    />
                  </div>
                </div>
                <div className="flex-1 space-y-3 w-full">
                  <p className="text-sm text-muted-foreground">
                    Upload a new file to replace the catalog image for this puja. JPG, PNG, WebP, or GIF up to 8MB.
                  </p>
                  {!canServices ? null : editId ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="default"
                        size="sm"
                        disabled={imageUploading}
                        onClick={() => document.getElementById("service-image-file")?.click()}
                      >
                        {imageUploading
                          ? "Uploading…"
                          : form.image_url || form.image_path
                            ? "Replace Image"
                            : "Upload Image"}
                      </Button>
                      <input
                        id="service-image-file"
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (!file || !editId) return;
                          setImageUploading(true);
                          try {
                            const headers = new Headers();
                            const token = getToken();
                            if (token) headers.set("Authorization", `Bearer ${token}`);
                            const body = new FormData();
                            body.append("file", file);
                            const res = await fetch(
                              `${apiBase()}/api/v1/admin/services/${editId}/image`,
                              { method: "POST", headers, body }
                            );
                            const data = (await res.json().catch(() => ({}))) as {
                              detail?: string;
                              image_path?: string;
                              image_url?: string;
                              preview_url?: string;
                            };
                            if (!res.ok) throw new Error(data.detail || "Upload failed");
                            setForm((f) => ({
                              ...f,
                              image_path: data.image_path || f.image_path,
                              image_url: data.image_url || f.image_url,
                            }));
                            setImagePreviewKey(Date.now());
                            toast.success("Image replaced");
                            await load();
                          } catch (err: any) {
                            toast.error(err.message || "Upload failed");
                          } finally {
                            setImageUploading(false);
                          }
                        }}
                      />
                      {(form.image_url || form.image_path) && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={imageUploading}
                          onClick={async () => {
                            if (!editId) return;
                            if (!confirm("Remove this service image? The catalog will use the default placeholder.")) {
                              return;
                            }
                            setImageUploading(true);
                            try {
                              await api(`/admin/services/${editId}/image`, { method: "DELETE" });
                              setForm((f) => ({ ...f, image_path: "", image_url: "" }));
                              setImagePreviewKey(Date.now());
                              toast.success("Image removed");
                              await load();
                            } catch (err: any) {
                              toast.error(err.message || "Remove failed");
                            } finally {
                              setImageUploading(false);
                            }
                          }}
                        >
                          Remove Image
                        </Button>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Save the new service first, then reopen Edit to upload or replace its image.
                    </p>
                  )}
                  {(form.image_url || form.image_path) && (
                    <p className="text-xs text-muted-foreground break-all">
                      Stored as: {form.image_url || form.image_path}
                    </p>
                  )}
                </div>
              </div>
              <details className="text-sm">
                <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                  Advanced: set image path / URL manually
                </summary>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-3">
                  <div className="space-y-2">
                    <Label htmlFor="service-image-path">Image Path</Label>
                    <Input
                      id="service-image-path"
                      value={form.image_path}
                      onChange={(e) => {
                        setForm({ ...form, image_path: e.target.value });
                        setImagePreviewKey(Date.now());
                      }}
                      placeholder="/images/services/example.jpg"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="service-image-url">Image URL</Label>
                    <Input
                      id="service-image-url"
                      value={form.image_url}
                      onChange={(e) => {
                        setForm({ ...form, image_url: e.target.value });
                        setImagePreviewKey(Date.now());
                      }}
                      placeholder="/images/services/example.jpg"
                    />
                  </div>
                </div>
              </details>
            </div>
              </TabsContent>

              <TabsContent value="featured" className="space-y-4 mt-4">
            <div className="rounded-lg border bg-muted/30 p-3 space-y-3">
              <p className="text-sm font-medium">Catalog visibility & ordering</p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={form.is_popular}
                    onCheckedChange={(v) => setForm({ ...form, is_popular: !!v })}
                  />
                  Popular
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={form.is_featured_home}
                    onCheckedChange={(v) => setForm({ ...form, is_featured_home: !!v })}
                  />
                  Featured on home
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={form.is_seasonal}
                    onCheckedChange={(v) => setForm({ ...form, is_seasonal: !!v })}
                  />
                  Seasonal
                </label>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="service-display-order">Display Order</Label>
                  <Input
                    id="service-display-order"
                    type="number"
                    value={form.display_order}
                    onChange={(e) => setForm({ ...form, display_order: Number(e.target.value) || 0 })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="service-home-rank">Homepage Rank</Label>
                  <Input
                    id="service-home-rank"
                    type="number"
                    placeholder="Optional"
                    value={form.homepage_rank ?? ""}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        homepage_rank: e.target.value === "" ? null : Number(e.target.value),
                      })
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="service-pricing-status">Pricing Status</Label>
                  <Select
                    value={form.pricing_status}
                    onValueChange={(v: "priced" | "awaiting_pricing") =>
                      setForm({ ...form, pricing_status: v })
                    }
                  >
                    <SelectTrigger id="service-pricing-status">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="awaiting_pricing">Awaiting Pricing</SelectItem>
                      <SelectItem value="priced">Priced</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
              </TabsContent>

              <TabsContent value="pricing" className="space-y-4 mt-4">
            <div className="rounded-lg border bg-muted/30 p-3 space-y-3">
              <p className="text-sm font-medium">Cost & pricing</p>
              <p className="text-xs text-muted-foreground">
                Customer booking uses Standard and Premium only. Set both prices before activating this puja.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="service-dakshina-type">Dakshina (Pujari Share)</Label>
                  <Select
                    value={form.dakshina_amount_paise != null ? "amount" : "percent"}
                    onValueChange={(v) =>
                      setForm({
                        ...form,
                        // Switching to amount starts from today's % value so the admin sees a sensible number.
                        dakshina_amount_paise:
                          v === "amount"
                            ? Math.round(
                                (Number(form.standard_price_paise) || 0) * (Number(form.dakshina_share_percent) || 0) / 100,
                              )
                            : null,
                        premium_dakshina_amount_paise:
                          v === "amount" && Number(form.premium_price_paise) > 0
                            ? Math.round(
                                Number(form.premium_price_paise) *
                                  (Number(form.premium_dakshina_share_percent ?? form.dakshina_share_percent) || 0) /
                                  100,
                              )
                            : null,
                      })
                    }
                  >
                    <SelectTrigger id="service-dakshina-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="percent">Percentage of Puja Price (%)</SelectItem>
                      <SelectItem value="amount">Fixed Amount (₹)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  {form.dakshina_amount_paise != null ? (
                    <>
                      <Label htmlFor="service-dakshina">Standard Dakshina (₹)</Label>
                      <Input
                        id="service-dakshina"
                        type="number"
                        min={0}
                        step={1}
                        value={Number(form.dakshina_amount_paise) / 100}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            dakshina_amount_paise: Math.max(0, Math.round(Number(e.target.value || 0) * 100)),
                          })
                        }
                      />
                    </>
                  ) : (
                    <>
                      <Label htmlFor="service-dakshina">Standard Dakshina %</Label>
                      <Input
                        id="service-dakshina"
                        type="number"
                        min={0}
                        max={100}
                        step={1}
                        value={form.dakshina_share_percent}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            dakshina_share_percent: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                          })
                        }
                      />
                    </>
                  )}
                </div>
                <div className="space-y-2 sm:col-start-2">
                  {form.dakshina_amount_paise != null ? (
                    <>
                      <Label htmlFor="service-dakshina-premium">Premium Dakshina (₹)</Label>
                      <Input
                        id="service-dakshina-premium"
                        type="number"
                        min={0}
                        step={1}
                        placeholder="Same as Standard"
                        value={formatPriceInput(form.premium_dakshina_amount_paise)}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            premium_dakshina_amount_paise:
                              e.target.value === "" ? null : Math.max(0, Math.round(Number(e.target.value) * 100)),
                          })
                        }
                      />
                    </>
                  ) : (
                    <>
                      <Label htmlFor="service-dakshina-premium">Premium Dakshina %</Label>
                      <Input
                        id="service-dakshina-premium"
                        type="number"
                        min={0}
                        max={100}
                        step={1}
                        placeholder="Same as Standard"
                        value={form.premium_dakshina_share_percent ?? ""}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            premium_dakshina_share_percent:
                              e.target.value === "" ? null : Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                          })
                        }
                      />
                    </>
                  )}
                </div>
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  {form.dakshina_amount_paise != null
                    ? "Pujari earns the Standard amount on Standard bookings and the Premium amount on Premium bookings. Leave Premium empty to pay the Standard amount on both."
                    : "Default 85%. Pujari earns the Standard % of the Standard price on Standard bookings and the Premium % of the Premium price on Premium bookings. Leave Premium empty to use the Standard %."}
                  {form.dakshina_amount_paise != null && Number(form.dakshina_amount_paise) <= 0
                    ? " Enter an amount above ₹0, or switch back to %."
                    : ""}
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="service-standard">Standard Price (₹)</Label>
                  <Input
                    id="service-standard"
                    type="number"
                    min={0}
                    step={1}
                    placeholder="Draft — leave blank"
                    value={formatPriceInput(form.standard_price_paise)}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        standard_price_paise:
                          e.target.value === "" ? null : Math.round(Number(e.target.value) * 100),
                      })
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="service-premium">Premium Price (₹)</Label>
                  <Input
                    id="service-premium"
                    type="number"
                    min={0}
                    step={1}
                    placeholder="Draft — leave blank"
                    value={formatPriceInput(form.premium_price_paise)}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        premium_price_paise:
                          e.target.value === "" ? null : Math.round(Number(e.target.value) * 100),
                      })
                    }
                  />
                </div>
              </div>
              <p className="text-sm font-medium pt-2 border-t border-border/60">Pujaris included (team size)</p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="puj-default">Default (Fallback)</Label>
                  <Input
                    id="puj-default"
                    type="number"
                    min={1}
                    max={20}
                    value={form.pujaris_required}
                    onChange={(e) => setForm({ ...form, pujaris_required: Number(e.target.value) || 1 })}
                  />
                  <p className="text-[0.6875rem] text-muted-foreground">Used when Standard or Premium is left blank below.</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="puj-standard">Standard Package</Label>
                  <Input
                    id="puj-standard"
                    type="number"
                    min={1}
                    max={20}
                    placeholder={`Use default (${form.pujaris_required})`}
                    value={form.standard_pujaris_required ?? ""}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        standard_pujaris_required: e.target.value === "" ? null : Number(e.target.value) || 1,
                      })
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="puj-premium">Premium Package</Label>
                  <Input
                    id="puj-premium"
                    type="number"
                    min={1}
                    max={20}
                    placeholder={`Use default (${form.pujaris_required})`}
                    value={form.premium_pujaris_required ?? ""}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        premium_pujaris_required: e.target.value === "" ? null : Number(e.target.value) || 1,
                      })
                    }
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Shown on customer package cards and on the pujari booking before accept. Example: Premium = 3 means
                “3 Pujaris included” for Premium bookings.
              </p>
            </div>

            <div className="rounded-lg border bg-muted/30 p-3 space-y-3">
              <p className="text-sm font-medium">Cost components</p>
              <p className="text-xs text-muted-foreground">
                Break the price down and say who supplies each part. “Reimbursed” means the pujari buys it and
                gets the amount back on top of their earnings.
              </p>
              <div className="space-y-2">
                <Label htmlFor="service-main">Main Puja Charge (₹)</Label>
                <Input
                  id="service-main"
                  type="number"
                  min={0}
                  step={1}
                  value={formatPriceInput(form.main_puja_price_paise)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      main_puja_price_paise:
                        e.target.value === "" ? null : Math.round(Number(e.target.value) * 100),
                    })
                  }
                />
              </div>
              {(
                [
                  { label: "Food / Prasadam", priceKey: "food_price_paise", providerKey: "food_provider" },
                ] as const
              ).map((row) => (
                <div key={row.priceKey} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor={`service-${row.priceKey}`}>{row.label} charge (₹)</Label>
                    <Input
                      id={`service-${row.priceKey}`}
                      type="number"
                      min={0}
                      step={1}
                      value={Number(form[row.priceKey]) / 100}
                      onChange={(e) =>
                        setForm({ ...form, [row.priceKey]: Math.round(Number(e.target.value || 0) * 100) })
                      }
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor={`service-${row.providerKey}`}>{row.label} provided by</Label>
                    <Select
                      value={String(form[row.providerKey])}
                      onValueChange={(v) => setForm({ ...form, [row.providerKey]: v })}
                    >
                      <SelectTrigger id={`service-${row.providerKey}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PROVIDERS.map((p) => (
                          <SelectItem key={p.value} value={p.value}>
                            {p.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              ))}
              <label className="flex items-center gap-2 text-sm pt-1">
                <Checkbox
                  checked={form.food_available}
                  onCheckedChange={(v) => setForm({ ...form, food_available: !!v })}
                />
                Food / prasadam available
              </label>
            </div>

            <div className="rounded-lg border border-orange-200 bg-orange-50/40 p-3 space-y-4">
              <div>
                <p className="text-sm font-medium">Optional booking add-ons (customer checkboxes)</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  For this puja only: turn on Samagri and/or Alankaram and set the reimbursement price.
                  Customers see these as optional ticks on Review / Payment. Leave off (or price ₹0) to hide.
                </p>
              </div>

              <div className="rounded-md border bg-card p-3 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                  <div className="space-y-2">
                    <Label htmlFor="addon-samagri-enabled">Samagri on Booking</Label>
                    <Select
                      value={form.samagri_available ? "yes" : "no"}
                      onValueChange={(v) => {
                        const on = v === "yes";
                        setForm({
                          ...form,
                          samagri_available: on,
                          samagri_provider: on ? "reimbursable" : form.samagri_provider,
                        });
                      }}
                    >
                      <SelectTrigger id="addon-samagri-enabled">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="yes">Yes — customer can add Samagri</SelectItem>
                        <SelectItem value="no">No — hide on booking</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <p className="text-xs text-muted-foreground pb-2">
                    Item list: use the <span className="font-medium">Samagri</span> tab (edit service).
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pl-6">
                  <div className="space-y-2">
                    <Label htmlFor="addon-samagri-price">Samagri Price (₹)</Label>
                    <Input
                      id="addon-samagri-price"
                      type="number"
                      min={0}
                      step={1}
                      value={Number(form.samagri_price_paise) / 100}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          samagri_price_paise: Math.round(Number(e.target.value || 0) * 100),
                        })
                      }
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>How It Works</Label>
                    <p className="text-xs text-muted-foreground pt-2">
                      Pujari brings materials; customer reimburses from booking payment.
                    </p>
                  </div>
                </div>
                {form.samagri_available && Number(form.samagri_price_paise) <= 0 && (
                  <p className="text-xs text-amber-700 pl-6">Set a price above ₹0 so it appears on booking.</p>
                )}
                {!form.samagri_available && (
                  <p className="text-xs text-muted-foreground pl-6">
                    Off for this puja. Choose “Yes” above (and a price above ₹0) to offer Samagri to customers.
                  </p>
                )}
              </div>

              <div className="rounded-md border bg-card p-3 space-y-3">
                <div className="space-y-2">
                  <Label htmlFor="addon-alankaram-enabled">Alankaram on Booking</Label>
                  <Select
                    value={form.alankaram_available ? "yes" : "no"}
                    onValueChange={(v) => {
                      const on = v === "yes";
                      setForm({
                        ...form,
                        alankaram_available: on,
                        alankaram_provider: on ? "reimbursable" : form.alankaram_provider,
                      });
                    }}
                  >
                    <SelectTrigger id="addon-alankaram-enabled">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="yes">Yes — customer can add Alankaram</SelectItem>
                      <SelectItem value="no">No — hide / coming soon on booking</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Death-related pujas never show Alankaram to customers, even if Yes here.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pl-6">
                  <div className="space-y-2">
                    <Label htmlFor="addon-alankaram-price">Alankaram Price (₹)</Label>
                    <Input
                      id="addon-alankaram-price"
                      type="number"
                      min={0}
                      step={1}
                      value={Number(form.alankaram_price_paise) / 100}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          alankaram_price_paise: Math.round(Number(e.target.value || 0) * 100),
                        })
                      }
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>How It Works</Label>
                    <p className="text-xs text-muted-foreground pt-2">
                      Pujari brings flowers / decoration; customer reimburses from booking payment.
                    </p>
                  </div>
                </div>
                {form.alankaram_available && Number(form.alankaram_price_paise) <= 0 && (
                  <p className="text-xs text-amber-700 pl-6">Set a price above ₹0 so it appears on booking.</p>
                )}
                {!form.alankaram_available && (
                  <p className="text-xs text-muted-foreground pl-6">
                    Off for this puja. Choose “Yes” above (and a price above ₹0) to offer Alankaram to customers.
                  </p>
                )}
              </div>
            </div>

            <div className="rounded-lg border bg-muted/30 p-3 space-y-3">
              <p className="text-sm font-medium">Muhurtham consultation</p>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.muhurta_consultation_enabled}
                  onChange={(e) => setForm({ ...form, muhurta_consultation_enabled: e.target.checked })}
                />
                Offer a Muhurtham consultation for this service
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.requires_muhurta}
                  onChange={(e) => setForm({ ...form, requires_muhurta: e.target.checked })}
                />
                Muhurtham is required before booking
              </label>
              <div className="space-y-2 max-w-xs">
                <Label htmlFor="service-muhurta-fee">Consultation Fee (₹)</Label>
                <Input
                  id="service-muhurta-fee"
                  type="number"
                  min={0}
                  step={1}
                  value={form.muhurta_fee_paise / 100}
                  onChange={(e) =>
                    setForm({ ...form, muhurta_fee_paise: Math.round(Number(e.target.value || 0) * 100) })
                  }
                />
                <p className="text-xs text-muted-foreground">
                  Fee for this puja in rupees. Set 0 if the consultation is free. Each puja can have a different fee.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-2">
                <Label htmlFor="service-level">Required Pujari Level</Label>
                <Select
                  value={String(form.required_level)}
                  onValueChange={(v) => setForm({ ...form, required_level: Number(v) })}
                >
                  <SelectTrigger id="service-level">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">Level 1</SelectItem>
                    <SelectItem value="2">Level 2</SelectItem>
                    <SelectItem value="3">Level 3</SelectItem>
                    <SelectItem value="4">Level 4</SelectItem>
                    <SelectItem value="5">Level 5 — Chava Seva</SelectItem>
                    <SelectItem value="6">Level 6 — Pravachana Seva</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="service-duration">Duration (Minutes)</Label>
                <Input
                  id="service-duration"
                  type="number"
                  min={15}
                  value={form.duration_minutes}
                  onChange={(e) => setForm({ ...form, duration_minutes: Number(e.target.value) })}
                  required
                />
              </div>
            </div>

            {editId ? (
              <LeadHoursControl
                serviceId={editId}
                value={rows.find((r) => r.id === editId)?.booking_lead_hours}
                isSuper={isSuper}
                onSaved={load}
              />
            ) : null}

            <div className="grid grid-cols-2 gap-4">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.virtual_available}
                  onChange={(e) => setForm({ ...form, virtual_available: e.target.checked })}
                />
                Virtual available for this puja
                {!virtualFlagOn ? " (platform Virtual & Online Puja is currently off)" : ""}
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={form.active}
                  onCheckedChange={(v) => setForm({ ...form, active: !!v })}
                />
                Active (shown to customers)
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Domestic Virtual & Online Puja Price (₹)</Label>
                <Input
                  type="number"
                  min={0}
                  step={1}
                  value={form.virtual_domestic_price_paise != null ? form.virtual_domestic_price_paise / 100 : ""}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      virtual_domestic_price_paise:
                        e.target.value === "" ? null : Math.round(Number(e.target.value) * 100),
                    })
                  }
                />
                <p className="text-xs text-muted-foreground">Used when the customer’s country is India.</p>
              </div>
              <div className="space-y-2">
                <Label>International Virtual & Online Puja Price (₹)</Label>
                <Input
                  type="number"
                  min={0}
                  step={1}
                  value={
                    form.virtual_international_price_paise != null
                      ? form.virtual_international_price_paise / 100
                      : ""
                  }
                  onChange={(e) =>
                    setForm({
                      ...form,
                      virtual_international_price_paise:
                        e.target.value === "" ? null : Math.round(Number(e.target.value) * 100),
                    })
                  }
                />
                <p className="text-xs text-muted-foreground">Used for customers outside India.</p>
              </div>
            </div>
              </TabsContent>

              <TabsContent value="samagri" className="space-y-4 mt-4">
            <div className="rounded-lg border border-orange-200 bg-orange-50/40 p-3 space-y-3">
              <p className="text-sm font-medium">Customer booking — Samagri kit</p>
              <p className="text-xs text-muted-foreground">
                Controls the optional Samagri checkbox on booking. Leave price at ₹0 to use the platform default
                (Admin → Settings → Default Samagri kit price).
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="samagri-tab-enabled">Offer on Booking</Label>
                  <Select
                    value={form.samagri_available ? "yes" : "no"}
                    onValueChange={(v) => {
                      const on = v === "yes";
                      setForm({
                        ...form,
                        samagri_available: on,
                        samagri_provider: on ? "reimbursable" : form.samagri_provider,
                      });
                    }}
                  >
                    <SelectTrigger id="samagri-tab-enabled">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="yes">Yes</SelectItem>
                      <SelectItem value="no">No</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="samagri-tab-price">Kit Price for This Puja (₹)</Label>
                  <Input
                    id="samagri-tab-price"
                    type="number"
                    min={0}
                    step={1}
                    disabled={!form.samagri_available}
                    value={Number(form.samagri_price_paise) / 100}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        samagri_price_paise: Math.round(Number(e.target.value || 0) * 100),
                      })
                    }
                  />
                </div>
              </div>
              {form.samagri_available && Number(form.samagri_price_paise) <= 0 && (
                <p className="text-xs text-muted-foreground">
                  Using platform default until you enter a price here and save.
                </p>
              )}
            </div>
            {editId ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label>Samagri Items for This Puja</Label>
                  <Select
                    value={form.samagri_review_status}
                    onValueChange={(v) =>
                      setForm({
                        ...form,
                        samagri_review_status: v as "UNVERIFIED" | "VERIFIED" | "NEEDS_REVIEW",
                      })
                    }
                  >
                    <SelectTrigger className="w-[13rem]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="VERIFIED">Ready for Customers</SelectItem>
                      <SelectItem value="UNVERIFIED">Not Ready</SelectItem>
                      <SelectItem value="NEEDS_REVIEW">Needs Review</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <p className="text-xs text-muted-foreground">
                  Customers see this list on their booking receipt only when it is Ready for customers.
                </p>
                {[
                  { title: "Included in Kit", items: linked.filter(isKitItem) },
                  { title: "Customer Arranges", items: linked.filter((it) => !isKitItem(it)) },
                ].map((group) => (
                  <div key={group.title} className="space-y-1">
                    <p className="text-sm font-bold text-foreground">
                      {group.title} ({group.items.length})
                    </p>
                    <ul className="text-sm space-y-1 max-h-36 overflow-y-auto">
                      {group.items.map((it) => (
                        <li key={it.samagri_item_id || it.id} className="flex items-start justify-between gap-2">
                          <span>
                            {it.name}
                            {it.qty_small || it.quantity != null
                              ? ` — ${qtyWithUnit(it.qty_small || it.quantity, it.unit)}`
                              : ""}
                            {it.optional ? " (optional)" : ""}
                          </span>
                          {canSamagri && it.samagri_item_id ? (
                            <span className="flex shrink-0 items-center gap-3">
                              <button
                                type="button"
                                className="text-xs font-medium text-primary hover:underline"
                                onClick={() => editLinkedItem(it)}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="text-xs font-medium text-destructive hover:underline"
                                onClick={async () => {
                                  if (!editId) return;
                                  if (!confirm(`Remove "${it.name}" from this puja's Samagri list?`)) return;
                                  try {
                                    await api(`/admin/services/${editId}/samagri/${it.samagri_item_id}`, { method: "DELETE" });
                                    toast.success("Item removed");
                                    if (String(linkItemId) === String(it.samagri_item_id)) resetLinkForm();
                                    await loadLinked(editId);
                                  } catch (e: any) {
                                    toast.error(e.message || "Remove failed");
                                  }
                                }}
                              >
                                Remove
                              </button>
                            </span>
                          ) : null}
                        </li>
                      ))}
                      {group.items.length === 0 && <li className="text-muted-foreground">None yet</li>}
                    </ul>
                  </div>
                ))}
                {canSamagri && (
                <div className="space-y-3 rounded-lg border p-3">
                  <div className="space-y-1">
                    <Label>Item</Label>
                    <SamagriItemPicker
                      items={samagriItems}
                      addedIds={linked.map((it) => String(it.samagri_item_id))}
                      value={linkItemId}
                      onOpen={loadSamagriItems}
                      onChange={(id) => {
                        const existing = linked.find((it) => String(it.samagri_item_id) === id);
                        if (existing) {
                          editLinkedItem(existing);
                          return;
                        }
                        setLinkItemId(id);
                        setLinkUnit(String(samagriItems.find((it) => it.id === id)?.unit || ""));
                      }}
                    />
                    <p className="text-xs text-muted-foreground">
                      Can't find it here? Add it first in the{" "}
                      <a href={adminPath("/samagri")} target="_blank" rel="noreferrer" className="text-primary underline">
                        Samagri tab
                      </a>
                      , then come back and pick it.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label htmlFor="link-qty">Quantity</Label>
                      <Input
                        id="link-qty"
                        inputMode="decimal"
                        placeholder="e.g. 2"
                        value={linkQty}
                        onChange={(e) => setLinkQty(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="link-unit">Unit</Label>
                      <Input
                        id="link-unit"
                        placeholder="e.g. pcs"
                        value={linkUnit}
                        onChange={(e) => setLinkUnit(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <Label>Who provides this?</Label>
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        { label: "Included in Kit", kit: true },
                        { label: "Customer Arranges", kit: false },
                      ].map((option) => (
                        <Button
                          key={option.label}
                          type="button"
                          variant={isKitItem({ provided_by: linkProvidedBy }) === option.kit ? "default" : "outline"}
                          onClick={() => {
                            if (option.kit && !isKitItem({ provided_by: linkProvidedBy })) setLinkProvidedBy("BSEVA");
                            if (!option.kit) setLinkProvidedBy("CUSTOMER");
                          }}
                        >
                          {option.label}
                        </Button>
                      ))}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      If the customer doesn't buy the kit, kit items move to their "arrange" list.
                    </p>
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={linkOptional} onCheckedChange={(v) => setLinkOptional(!!v)} />
                    Optional item
                  </label>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={!linkItemId}
                    onClick={async () => {
                      if (!editId || !linkItemId) return;
                      const parsedQty = parseFloat(linkQty);
                      try {
                        await api(`/admin/services/${editId}/samagri`, {
                          method: "POST",
                          body: JSON.stringify({
                            samagri_item_id: linkItemId,
                            required: !linkOptional,
                            optional: linkOptional,
                            customer_provided: linkProvidedBy === "CUSTOMER",
                            sort_order: linked.length,
                            quantity: Number.isFinite(parsedQty) ? parsedQty : null,
                            unit: linkUnit || null,
                            category: linkCategory,
                            provided_by: linkProvidedBy,
                            qty_small: linkQty || null,
                          }),
                        });
                        toast.success("Item saved");
                        resetLinkForm();
                        await loadLinked(editId);
                      } catch (e: any) {
                        toast.error(e.message);
                      }
                    }}
                  >
                    {linked.some((it) => String(it.samagri_item_id) === linkItemId) ? "Update Item" : "Add Item"}
                  </Button>
                </div>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Save the service first to manage samagri items.</p>
            )}
              </TabsContent>

              <TabsContent value="advanced" className="space-y-4 mt-4">
            <div className="space-y-2">
              <Label>Admin Internal Notes</Label>
              <Textarea
                value={form.admin_notes}
                onChange={(e) => setForm({ ...form, admin_notes: e.target.value })}
                rows={4}
                placeholder="Internal only — not shown to customers"
              />
            </div>
              </TabsContent>
            </Tabs>
          </form>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </Button>
            {canServices && (
              <Button type="submit" form="add-service-form" disabled={saving}>
                {saving ? "Saving…" : editId ? "Save Changes" : "Add Service"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Table
        className="border-separate border-spacing-0"
        containerClassName="max-h-[calc(100vh-14rem)] overflow-auto rounded-lg border bg-card"
      >
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="sticky top-0 z-20 bg-card border-b w-[4.5rem]">Image</TableHead>
            <TableHead className="sticky top-0 z-20 bg-card border-b">Name</TableHead>
            <TableHead className="sticky top-0 z-20 bg-card border-b">Categories</TableHead>
            <TableHead className="sticky top-0 z-20 bg-card border-b">Standard</TableHead>
            <TableHead className="sticky top-0 z-20 bg-card border-b">Samagri</TableHead>
            <TableHead className="sticky top-0 z-20 bg-card border-b">Samagri Cost (₹)</TableHead>
            <TableHead className="sticky top-0 z-20 bg-card border-b">Alankaram</TableHead>
            <TableHead className="sticky top-0 z-20 bg-card border-b">Status</TableHead>
            <TableHead className="sticky top-0 z-20 bg-card border-b">Featured</TableHead>
            <TableHead className="sticky top-0 z-20 bg-card border-b text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
          <TableBody>
            {(() => {
              // Search matches name, slug, category names, aliases and short description (case-insensitive).
              const needle = search.trim().toLowerCase();
              const shown = needle
                ? rows.filter((s) =>
                    [
                      s.name,
                      s.slug,
                      s.short_description,
                      ...(s.categories || []).map((c: { name?: string; slug?: string }) => `${c.name || ""} ${c.slug || ""}`),
                      ...(Array.isArray(s.search_aliases) ? s.search_aliases : []),
                    ]
                      .filter(Boolean)
                      .some((v) => String(v).toLowerCase().includes(needle)),
                  )
                : rows;
              const available = shown.filter((s) => isAvailable(s));
              const upcoming = shown.filter((s) => !isAvailable(s));
              const renderRow = (s: any) => {
              const avail = isAvailable(s);
              const hasBookings = Number(s.booking_count || 0) > 0;
              return (
                  <TableRow key={s.id}>
                    <TableCell>
                      <button
                        type="button"
                        className="block w-14 h-10 rounded overflow-hidden border bg-muted shrink-0 disabled:cursor-default"
                        onClick={() => openEdit(s)}
                        disabled={!canServices}
                        title={canServices ? "Edit image" : undefined}
                      >
                        <img src={serviceImageUrl(s)} alt="" className="w-full h-full object-cover" />
                      </button>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{s.name}</div>
                      <div className="text-muted-foreground text-xs">{s.slug}</div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1 max-w-[12rem]">
                        {(s.categories || []).map((c: { slug: string; name: string }) => (
                          <Badge key={c.slug} variant="outline" className="text-xs">
                            {c.name}
                          </Badge>
                        ))}
                        {(!s.categories || s.categories.length === 0) && (
                          <span className="text-muted-foreground text-xs">—</span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      {s.standard_price_paise != null ? rupees(s.standard_price_paise) : "—"}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        className={
                          s.samagri_available
                            ? "border-emerald-600 text-emerald-700"
                            : "text-muted-foreground"
                        }
                      >
                        {s.samagri_available ? "Yes" : "No"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap">
                      {!s.samagri_available ? (
                        "—"
                      ) : Number(s.samagri_price_paise) > 0 ? (
                        rupees(Number(s.samagri_price_paise))
                      ) : (
                        <span className="text-muted-foreground" title="Platform Default on Booking">
                          Default
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        className={
                          s.alankaram_available
                            ? "border-emerald-600 text-emerald-700"
                            : "text-muted-foreground"
                        }
                      >
                        {s.alankaram_available ? "Yes" : "No"}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1.5 items-start">
                        <Badge
                          className={
                            avail
                              ? "bg-emerald-600 text-white border-0"
                              : "bg-amber-500 text-white border-0"
                          }
                        >
                          {avail ? "Available" : "Coming Soon"}
                        </Badge>
                        {canServices && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          disabled={false}
                          title={
                            s.is_featured_home && avail
                              ? "Featured pujas can also be Coming Soon on Home"
                              : undefined
                          }
                          onClick={() => void toggleAvailability(s, !avail)}
                        >
                          {avail ? "Set Coming Soon" : "Set Available"}
                        </Button>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      {s.is_featured_home ? (s.homepage_rank != null ? `#${s.homepage_rank}` : "yes") : "—"}
                    </TableCell>
                    <TableCell>
                      <div className="flex gap-2 justify-end">
                        {canServices ? (
                          <Button size="sm" variant="outline" className="gap-1.5" onClick={() => openEdit(s)}>
                            <Pencil size="0.875rem" />
                            Edit
                          </Button>
                        ) : canSamagri ? (
                          <Button size="sm" variant="outline" className="gap-1.5" onClick={() => openEdit(s)}>
                            <Package size="0.875rem" />
                            Samagri
                          </Button>
                        ) : null}
                        {canServices && (
                        <>
                        <Button
                          size="sm"
                          variant="secondary"
                          className="gap-1.5"
                          onClick={() => openEdit(s)}
                          title="Replace Image"
                        >
                          <ImageIcon size="0.875rem" />
                          Image
                        </Button>
                        <span
                          className="inline-flex"
                          title={
                            hasBookings
                              ? "Cannot delete — this puja has bookings. Set Coming Soon to hide it from customers."
                              : "Remove this puja from the catalog (no bookings)"
                          }
                        >
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={hasBookings}
                          onClick={async () => {
                            if (hasBookings) return;
                            if (!confirm(`Permanently remove ${s.name}? Only pujas with no bookings can be deleted.`)) return;
                            try {
                              await api(`/admin/services/${s.id}`, { method: "DELETE" });
                              toast.success("Removed from catalog");
                              await load();
                            } catch (e: any) {
                              toast.error(e.message);
                            }
                          }}
                        >
                          Delete
                        </Button>
                        </span>
                        </>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              };
              if (rows.length === 0 || shown.length === 0) {
                return (
                  <TableRow>
                    <TableCell colSpan={10} className="text-center text-muted-foreground py-8">
                      {rows.length === 0 ? "No services yet. Add your first puja service." : `No services match "${search.trim()}".`}
                    </TableCell>
                  </TableRow>
                );
              }
              return (
                <>
                  {available.length > 0 && (
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableCell colSpan={10} className="font-semibold text-foreground py-2">
                        Available pujas ({available.length})
                      </TableCell>
                    </TableRow>
                  )}
                  {available.map(renderRow)}
                  {upcoming.length > 0 && (
                    <TableRow className="bg-amber-50/80 dark:bg-amber-950/30 hover:bg-amber-50/80 dark:hover:bg-amber-950/30">
                      <TableCell colSpan={10} className="font-semibold text-amber-800 dark:text-amber-300 py-2">
                        Upcoming services — Coming Soon ({upcoming.length})
                      </TableCell>
                    </TableRow>
                  )}
                  {upcoming.map(renderRow)}
                </>
              );
            })()}
          </TableBody>
        </Table>
    </AdminLayout>
  );
}
