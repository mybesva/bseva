import { displayTokenLabel, pujariMissingLabelKeys } from "@bseva/config";
import { translate } from "@bseva/locales";
import { useEffect, useState } from "react";
import { Link, useLocation, useParams, useSearch } from "wouter";
import AdminLayout from "@/components/AdminLayout";
import { PujariPortal } from "@/components/RolePortals";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, openAdminPujariDocument, uploadAdminPujariDocument } from "@/lib/api";
import { adminPath } from "@/const";
import { usePujariLevels } from "@/hooks/usePujariLevels";
import { toast } from "sonner";
import { ArrowLeft } from "lucide-react";

import { PUJARI_SPECIALIZATIONS } from "@/lib/pujariSpecializations";
import { formatDisplayDateTime } from "@/lib/formatDate";
import { notifyBadgesChanged } from "@/components/NotificationBell";
import { useAdminCan } from "@/hooks/useAdminPermissions";
import PayoutDetailsVerification from "@/components/admin/PayoutDetailsVerification";
import { AppVersionInfo, type OldAppPhone, type UserAppVersion } from "@/components/admin/AppVersionInfo";
import { ReferralsPanel, type ReferralDetails } from "@/components/admin/Referrals";
import PujariPhoto from "@/components/admin/PujariPhoto";

const DOC_LABELS: Record<string, string> = {
  identity: "Aadhaar (Required)",
  driving_licence: "Driving Licence",
  certificate: "Professional (optional)",
  supporting: "Additional (optional)",
};

const QUAL_OPTS = [
  { id: "panchadasha", label: "Panchadasha Samskara" },
  { id: "kriya_kovida", label: "Kriya Kovida" },
  { id: "vidya_visharada", label: "Vidya Visharada" },
];

const LANG_OPTS = ["Sanskrit", "Hindi", "English", "Telugu", "Kannada", "Tamil", "Marathi"];
const SPEC_OPTS = [...PUJARI_SPECIALIZATIONS];
const LICENCE_TYPES = [
  { id: "", label: "Not Required / N/A" },
  { id: "driving_licence", label: "Driving Licence" },
  { id: "cab_commercial", label: "Cab / Commercial Licence" },
  { id: "other", label: "Other Licence" },
];

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-muted-foreground">{label}</Label>
      <div className="text-sm">{children ||"—"}</div>
    </div>
  );
}

function listDisplay(v: unknown) {
  if (Array.isArray(v) && v.length) return v.join(", ");
  return "—";
}

function fmtDate(v: unknown) {
  if (!v) return "—";
  return formatDisplayDateTime(String(v));
}

type ServiceRow = { id: string; name?: string; dakshina_paise?: number };

function ServiceBucket({
  title,
  subtitle,
  accent,
  empty,
  items,
  verifiedDraft,
  onToggleVerify,
  readOnly = false,
}: {
  title: string;
  subtitle: string;
  accent: string;
  empty: string;
  items: ServiceRow[];
  verifiedDraft: Set<string>;
  onToggleVerify: (serviceId: string, verified: boolean) => void;
  readOnly?: boolean;
}) {
  return (
    <div className={`rounded-lg border p-3 flex flex-col min-h-[12.5rem] ${accent}`}>
      <div className="mb-2">
        <p className="text-sm font-semibold text-foreground">
          {title} ({items.length})
        </p>
        <p className="text-xs text-muted-foreground">{subtitle}</p>
      </div>
      <ul className="flex-1 max-h-52 overflow-y-auto rounded-md border bg-background/80 divide-y text-sm">
        {items.length === 0 ? (
          <li className="px-3 py-4 text-muted-foreground italic text-center">{empty}</li>
        ) : (
          items.map((s) => (
            <li key={s.id} className="px-2 py-2 flex items-start gap-2">
              <Checkbox
                className="mt-0.5 shrink-0"
                checked={verifiedDraft.has(s.id)}
                disabled={readOnly}
                onCheckedChange={(v) => onToggleVerify(s.id, Boolean(v))}
                aria-label={`Verify ${s.name}`}
              />
              <span className="min-w-0 flex-1">
                <span className="font-medium block truncate">{s.name}</span>
                <span className="text-xs text-muted-foreground">
                  Dakshina ₹{((s.dakshina_paise || 0) / 100).toLocaleString("en-IN")}
                </span>
              </span>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

/** Read-only for Head Pujaris: same page, their GET-only API, and every action hidden. */
export function HeadPujariDetailPage() {
  return <PujariDetailPage headView />;
}

export default function PujariDetailPage({ headView = false }: { headView?: boolean }) {
  const params = useParams<{ id: string }>();
  const id = params.id || "";
  const search = useSearch();
  const [, setLocation] = useLocation();
  const { levels } = usePujariLevels();
  const { can, isSuper } = useAdminCan();
  const canEdit = !headView && can("edit_pujaris");
  const canVerify = !headView && can("verify_pujaris");
  const canHead = !headView && can("approve_pujaris");
  const canBlock = !headView && can("block_pujaris");
  const apiBase = headView ? "/head/pujari-directory" : "/admin/pujaris";
  const listPath = headView ? "/pujari/head/pujaris" : adminPath("/pujaris");
  const Frame = headView ? PujariPortal : AdminLayout;

  const [loading, setLoading] = useState(true);
  const [editingRaw, setEditing] = useState(() => new URLSearchParams(search).get("edit") === "1");
  const [profile, setProfile] = useState<any>(null);
  const [draft, setDraft] = useState<any>(null);
  const [documents, setDocuments] = useState<any[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [referralCode, setReferralCode] = useState<string | null>(null);
  const [referrals, setReferrals] = useState<ReferralDetails | null>(null);
  const [highlightReferrals, setHighlightReferrals] = useState(false);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyLevel, setVerifyLevel] = useState(2);
  const [rejectionReason, setRejectionReason] = useState("");
  const [uploading, setUploading] = useState<string | null>(null);
  const [serviceOffers, setServiceOffers] = useState<any>(null);
  const [appVersions, setAppVersions] = useState<{ versions: UserAppVersion[]; oldPhones?: OldAppPhone[] } | null>(null);
  const [offersBusy, setOffersBusy] = useState(false);
  const [verifiedDraft, setVerifiedDraft] = useState<Set<string>>(new Set());
  const [serviceQ, setServiceQ] = useState("");
  const editing = editingRaw && canEdit;

  async function load() {
    if (!id) return;
    setLoading(true);
    try {
      const data = await api<{
        profile: any;
        documents: any[];
        verification_history: any[];
        referral_code: string | null;
        referrals?: ReferralDetails;
        app_versions?: UserAppVersion[];
        app_version_unknown_phones?: OldAppPhone[];
      }>(`${apiBase}/${id}`);
      setProfile(data.profile);
      setDraft({ ...data.profile });
      setDocuments(data.documents || []);
      setHistory(data.verification_history || []);
      setReferralCode(data.referral_code);
      setReferrals(data.referrals ?? null);
      setAppVersions(data.app_versions ? { versions: data.app_versions, oldPhones: data.app_version_unknown_phones } : null);
      setVerifyLevel(Number(data.profile?.approved_level || data.profile?.requested_level || 2));
      setRejectionReason(data.profile?.rejection_reason || "");
      try {
        const offers = await api<any>(`${apiBase}/${id}/service-offers`);
        setServiceOffers(offers);
        setVerifiedDraft(new Set(offers.verified_service_ids || []));
      } catch {
        setServiceOffers(null);
        setVerifiedDraft(new Set());
      }
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [id]);

  useEffect(() => {
    if (new URLSearchParams(search).get("edit") === "1") setEditing(true);
  }, [search]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.location.hash === "#services") {
      document.getElementById("pujari-services")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [serviceOffers, loading]);

  // Opened from a "N referred" chip: bring the Referrals section into view and flash it once.
  useEffect(() => {
    if (typeof window === "undefined" || loading || !referrals) return;
    if (window.location.hash !== "#referrals") return;
    document.getElementById("pujari-referrals")?.scrollIntoView({ behavior: "smooth", block: "start" });
    setHighlightReferrals(true);
    const timer = window.setTimeout(() => setHighlightReferrals(false), 2000);
    return () => window.clearTimeout(timer);
  }, [loading, referrals]);

  function setField(key: string, value: unknown) {
    setDraft((prev: any) => ({ ...prev, [key]: value }));
  }

  function toggleList(key: "languages" | "specializations" | "qualifications", item: string, on: boolean) {
    const cur: string[] = draft?.[key] || [];
    setField(key, on ? Array.from(new Set([...cur, item])) : cur.filter((x) => x !== item));
  }

  function cancelEdit() {
    setDraft({ ...profile });
    setEditing(false);
    if (new URLSearchParams(search).get("edit") === "1") {
      setLocation(adminPath(`/pujaris/${id}`));
    }
  }

  async function saveProfile() {
    if (!draft) return;
    setSaving(true);
    try {
      const body = {
        full_name: draft.full_name || null,
        father_name: draft.father_name || null,
        gotra: draft.gotra || null,
        pravara: draft.pravara || null,
        date_of_birth: draft.date_of_birth ? String(draft.date_of_birth).slice(0, 10) : null,
        native_place: draft.native_place || null,
        permanent_address: draft.permanent_address || null,
        present_address: draft.present_address || null,
        mobile_number: draft.mobile_number || null,
        whatsapp_number: draft.whatsapp_number || null,
        qualifications: draft.qualifications || [],
        qualification_year: draft.qualification_year ? Number(draft.qualification_year) : null,
        sampradaya: draft.sampradaya || null,
        website_publication_consent: !!draft.website_publication_consent,
        address_line1: draft.address_line1 || null,
        address_line2: draft.address_line2 || null,
        city: draft.city || null,
        district: draft.district || null,
        state: draft.state || null,
        pincode: draft.pincode || null,
        country: draft.country || null,
        location_label: draft.location_label || null,
        latitude: draft.latitude != null && draft.latitude !== "" ? Number(draft.latitude) : null,
        longitude: draft.longitude != null && draft.longitude !== "" ? Number(draft.longitude) : null,
        languages: draft.languages || [],
        specializations: draft.specializations || [],
        experience_years: draft.experience_years != null && draft.experience_years !== "" ? Number(draft.experience_years) : null,
        available: !!draft.available,
        service_radius_km: draft.service_radius_km != null && draft.service_radius_km !== "" ? Number(draft.service_radius_km) : null,
        bank_account_last4: draft.bank_account_last4 || null,
        bank_ifsc: draft.bank_ifsc || null,
        bank_holder_name: draft.bank_holder_name || null,
      };
      const updated = await api<{ auto_verified?: boolean } & Record<string, unknown>>(`/admin/pujaris/${id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      if (updated?.auto_verified) {
        toast.success("Profile saved and automatically verified (admin completed)");
      } else {
        toast.success("Profile saved");
      }
      setEditing(false);
      await load();
      if (new URLSearchParams(search).get("edit") === "1") {
        setLocation(adminPath(`/pujaris/${id}`));
      }
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function verify(status: string) {
    setVerifying(true);
    try {
      await api(`/admin/pujaris/${id}/verify`, {
        method: "POST",
        body: JSON.stringify({
          verification_status: status,
          approved_level: verifyLevel,
          rejection_reason: rejectionReason || null,
        }),
      });
      toast.success(`Marked ${displayTokenLabel(status)}`);
      notifyBadgesChanged();
      await load();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setVerifying(false);
    }
  }

  async function uploadDoc(documentType: string, file: File | undefined) {
    if (!file) return;
    setUploading(documentType);
    try {
      await uploadAdminPujariDocument(id, file, documentType);
      toast.success("Document uploaded");
      await load();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setUploading(null);
    }
  }

  if (loading || !profile) {
    return (
      <Frame>
        <p className="text-muted-foreground">Loading…</p>
      </Frame>
    );
  }

  const p = editing ? draft : profile;
  const incomplete = !!(profile.profile_incomplete || !profile.profile_complete);
  const avg =
    profile.avg_stars ?? profile.average_rating ?? profile.rating_avg ?? null;
  const ratingCount = profile.rating_count ?? profile.ratings_count ?? null;

  return (
    <Frame>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-4">
        {id ? (
          <div className="pt-6">
            <PujariPhoto
              pujariId={id}
              base={apiBase}
              name={String(profile.full_name || profile.name || "Pujari")}
              hasPhoto={Boolean(profile.profile_photo_path)}
            />
          </div>
        ) : null}
        <div className="space-y-1">
          <Link href={listPath} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft size="0.875rem" />
            Back to pujaris
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-h1">{profile.full_name || profile.name}</h1>
            {profile.public_id ? (
              <Badge variant="outline" className="font-mono">{profile.public_id}</Badge>
            ) : null}
            {incomplete && <Badge variant="destructive">Profile Incomplete</Badge>}
            <Badge>{profile.verification_status}</Badge>
            <Badge variant={profile.blocked ? "destructive" : "secondary"}>
              {profile.blocked ? "Blocked" : "Active"}
            </Badge>
            {(profile.is_head_pujari || profile.role === "head_pujari") && (
              <Badge variant="outline">Head Pujari</Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            Completion {profile.profile_completion_percentage ?? 0}%
            {" · "}
            {editing ? (
              <span className="font-semibold text-primary">Editing — save to update. Completing the profile auto-verifies.</span>
            ) : (
              <span>
                {headView
                  ? "Read-only view. Only Admin can verify or change a pujari. Contact Admin for any action."
                  : "Read-only view. Click Edit to change details or upload documents."}
              </span>
            )}
          </p>
          {pujariMissingLabelKeys(profile.missing_fields).length ? (
            <div className="mt-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/50 dark:bg-red-500/10 dark:text-red-200">
              <span className="font-semibold">Still needed for verification: </span>
              {pujariMissingLabelKeys(profile.missing_fields)
                .map((key) => translate("en", key).replace(/\s*\*$/, ""))
                .join(", ")}
            </div>
          ) : null}
        </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {!canEdit ? null : !editing ? (
            <Button onClick={() => setEditing(true)}>Edit Profile</Button>
          ) : (
            <>
              <Button variant="outline" onClick={cancelEdit} disabled={saving}>
                Cancel
              </Button>
              <Button onClick={() => void saveProfile()} disabled={saving}>
                {saving ? "Saving…" : "Save Profile"}
              </Button>
            </>
          )}
          {!canHead ? null : profile.is_head_pujari || profile.role === "head_pujari" ? (
            <Button
              variant="outline"
              onClick={async () => {
                await api(`/admin/pujaris/${id}/head`, {
                  method: "POST",
                  body: JSON.stringify({ is_head_pujari: false, scope_cities: [] }),
                });
                toast.success("Removed Head Pujari");
                await load();
              }}
            >
              Unhead
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={async () => {
                await api(`/admin/pujaris/${id}/head`, {
                  method: "POST",
                  body: JSON.stringify({ is_head_pujari: true, scope_cities: [] }),
                });
                toast.success("Marked Head Pujari");
                await load();
              }}
            >
              Make Head
            </Button>
          )}
          {canBlock && (
          <Button
            variant="outline"
            onClick={async () => {
              await api(`/admin/users/${id}/block`, {
                method: "POST",
                body: JSON.stringify({ blocked: !profile.blocked, reason: "Admin action" }),
              });
              toast.success(profile.blocked ? "Unblocked" : "Blocked");
              await load();
            }}
          >
            {profile.blocked ? "Unblock" : "Block"}
          </Button>
          )}
        </div>
      </div>

      <div className="space-y-6">
        {!headView && referrals ? (
          <ReferralsPanel
            id="pujari-referrals"
            data={referrals}
            kind="pujari"
            profilePath={(pid) => `${listPath}/${pid}`}
            highlight={highlightReferrals}
          />
        ) : null}
        <Card id="pujari-services">
          <CardHeader>
            <CardTitle className="text-base">{headView ? "Services" : "Admin Verified Services"}</CardTitle>
            <p className="text-sm text-muted-foreground">
              {headView
                    ? "Only services in the Verified column are used for bookings."
                    : "Only services in the Verified column (first) are used for bookings. Review in the three columns, then save."}
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            {!serviceOffers ? (
              <p className="text-sm text-muted-foreground">No service data yet.</p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-muted-foreground">
                    <span className="font-semibold text-foreground">{verifiedDraft.size}</span> verified for bookings
                    {(serviceOffers.pending_review_services || []).length > 0 ? (
                      <>
                        {" · "}
                        <span className="text-amber-800">{serviceOffers.pending_review_services.length} pending review</span>
                      </>
                    ) : null}
                  </p>
                  {canEdit && (
                  <Button
                    size="sm"
                    disabled={offersBusy}
                    onClick={async () => {
                        setOffersBusy(true);
                        try {
                          const out = await api(`/admin/pujaris/${id}/verified-services`, {
                            method: "PUT",
                            body: JSON.stringify({ service_ids: Array.from(verifiedDraft) }),
                          });
                          setServiceOffers(out);
                          setVerifiedDraft(new Set(out.verified_service_ids || []));
                          toast.success("Verified services saved");
                          notifyBadgesChanged();
                          await load();
                        } catch (e: any) {
                          toast.error(e.message);
                        } finally {
                          setOffersBusy(false);
                        }
                    }}
                  >
                    {offersBusy ? "Saving…" : "Save"}
                  </Button>
                  )}
                </div>

                <div className="grid gap-4 lg:grid-cols-3">
                  <ServiceBucket
                    title="Verified"
                    subtitle="Used for booking assignment"
                    accent="border-emerald-500/40 bg-emerald-50/30"
                    empty={headView ? "None verified yet" : "None verified yet — check items in Pending or All applied"}
                    items={(serviceOffers.services || []).filter((s: any) => verifiedDraft.has(s.id))}
                    verifiedDraft={verifiedDraft}
                    readOnly={!canEdit}
                    onToggleVerify={(sid, on) => {
                      setVerifiedDraft((prev) => {
                        const next = new Set(prev);
                        if (on) next.add(sid);
                        else next.delete(sid);
                        return next;
                      });
                    }}
                  />
                  <ServiceBucket
                    title="Pending Review"
                    subtitle="Pujari applied — not verified yet"
                    accent="border-amber-400/60 bg-amber-50/40"
                    empty="No new applications"
                    items={serviceOffers.pending_review_services || []}
                    verifiedDraft={verifiedDraft}
                    readOnly={!canEdit}
                    onToggleVerify={(sid, on) => {
                      setVerifiedDraft((prev) => {
                        const next = new Set(prev);
                        if (on) next.add(sid);
                        else next.delete(sid);
                        return next;
                      });
                    }}
                  />
                  <ServiceBucket
                    title="All Applied"
                    subtitle="Everything the pujari requested"
                    accent="border-border bg-secondary/20"
                    empty="No applications"
                    items={serviceOffers.applied_services || []}
                    verifiedDraft={verifiedDraft}
                    readOnly={!canEdit}
                    onToggleVerify={(sid, on) => {
                      setVerifiedDraft((prev) => {
                        const next = new Set(prev);
                        if (on) next.add(sid);
                        else next.delete(sid);
                        return next;
                      });
                    }}
                  />
                </div>

                {canEdit && (
                <div className="border-t pt-4 space-y-2">
                  <p className="text-xs text-muted-foreground">
                    Optional: verify a catalog service the pujari did not apply for (search, then add).
                  </p>
                  <Input
                    value={serviceQ}
                    onChange={(e) => setServiceQ(e.target.value)}
                    placeholder="Search catalog…"
                    className="max-w-md"
                  />
                  {serviceQ.trim().length >= 2 ? (
                    <ul className="max-h-40 overflow-y-auto rounded-md border divide-y text-sm">
                      {(serviceOffers.services || [])
                        .filter((s: any) => {
                          if (verifiedDraft.has(s.id)) return false;
                          const needle = serviceQ.trim().toLowerCase();
                          return String(s.name || "").toLowerCase().includes(needle);
                        })
                        .slice(0, 12)
                        .map((s: any) => (
                          <li key={s.id} className="px-3 py-2 flex items-center justify-between gap-2">
                            <span className="min-w-0 truncate">
                              <span className="font-medium">{s.name}</span>
                              <span className="text-xs text-muted-foreground ml-2">
                                ₹{((s.dakshina_paise || 0) / 100).toLocaleString("en-IN")}
                              </span>
                            </span>
                            <Button
                              size="sm"
                              variant="secondary"
                              type="button"
                              onClick={() => {
                                setVerifiedDraft((prev) => new Set(prev).add(s.id));
                                toast.message(`Added to verified — click Save when done`);
                              }}
                            >
                              Add to Verified
                            </Button>
                          </li>
                        ))}
                      {(serviceOffers.services || []).filter((s: any) => {
                        if (verifiedDraft.has(s.id)) return false;
                        const needle = serviceQ.trim().toLowerCase();
                        return String(s.name || "").toLowerCase().includes(needle);
                      }).length === 0 ? (
                        <li className="px-3 py-3 text-muted-foreground italic">No matching catalog services</li>
                      ) : null}
                    </ul>
                  ) : null}
                </div>
                )}
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Basic</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            {editing ? (
              <>
                <div className="space-y-2">
                  <Label>Full Name</Label>
                  <Input value={p.full_name || ""} onChange={(e) => setField("full_name", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Father Name</Label>
                  <Input value={p.father_name || ""} onChange={(e) => setField("father_name", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Gotra</Label>
                  <Input value={p.gotra || ""} onChange={(e) => setField("gotra", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Pravara</Label>
                  <Input value={p.pravara || ""} onChange={(e) => setField("pravara", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Date of Birth</Label>
                  <Input
                    type="date"
                    value={(p.date_of_birth || "").toString().slice(0, 10)}
                    onChange={(e) => setField("date_of_birth", e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Native Place</Label>
                  <Input value={p.native_place || ""} onChange={(e) => setField("native_place", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Sampradaya</Label>
                  <Select value={p.sampradaya || ""} onValueChange={(v) => setField("sampradaya", v || null)}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="smartha">Smartha</SelectItem>
                      <SelectItem value="madhwa">Madhwa</SelectItem>
                      <SelectItem value="vaishnava">Vaishnava</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="md:col-span-2 flex items-center gap-2">
                  <Checkbox
                    checked={!!p.website_publication_consent}
                    onCheckedChange={(v) => setField("website_publication_consent", !!v)}
                  />
                  <Label>Website Publication Consent</Label>
                </div>
              </>
            ) : (
              <>
                <Field label="Full Name">{p.full_name || p.name}</Field>
                <Field label="Father Name">{p.father_name}</Field>
                <Field label="Gotra">{p.gotra}</Field>
                <Field label="Pravara">{p.pravara}</Field>
                <Field label="Date of Birth">{p.date_of_birth ? String(p.date_of_birth).slice(0, 10) : null}</Field>
                <Field label="Native Place">{p.native_place}</Field>
                <Field label="Sampradaya">{p.sampradaya}</Field>
                <Field label="Website Consent">{p.website_publication_consent ? "Yes" : "No"}</Field>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Contact</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            {editing ? (
              <>
                <div className="space-y-2">
                  <Label>Mobile</Label>
                  <Input value={p.mobile_number || ""} onChange={(e) => setField("mobile_number", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>WhatsApp</Label>
                  <Input value={p.whatsapp_number || ""} onChange={(e) => setField("whatsapp_number", e.target.value)} />
                </div>
                <Field label="Email">{profile.email}</Field>
                <Field label="Account Phone">{profile.phone}</Field>
              </>
            ) : (
              <>
                <Field label="Mobile">{p.mobile_number}</Field>
                <Field label="WhatsApp">{p.whatsapp_number}</Field>
                <Field label="Email">{profile.email}</Field>
                <Field label="Account Phone">{profile.phone}</Field>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Address / District / Location</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            {editing ? (
              <>
                <div className="md:col-span-2 space-y-2">
                  <Label>Permanent Address</Label>
                  <Textarea value={p.permanent_address || ""} onChange={(e) => setField("permanent_address", e.target.value)} />
                </div>
                <div className="md:col-span-2 space-y-2">
                  <Label>Present Address</Label>
                  <Textarea value={p.present_address || ""} onChange={(e) => setField("present_address", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Address Line 1</Label>
                  <Input value={p.address_line1 || ""} onChange={(e) => setField("address_line1", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Address Line 2</Label>
                  <Input value={p.address_line2 || ""} onChange={(e) => setField("address_line2", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>City</Label>
                  <Input value={p.city || ""} onChange={(e) => setField("city", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>District</Label>
                  <Input value={p.district || ""} onChange={(e) => setField("district", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>State</Label>
                  <Input value={p.state || ""} onChange={(e) => setField("state", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Pincode</Label>
                  <Input value={p.pincode || ""} onChange={(e) => setField("pincode", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Country</Label>
                  <Input value={p.country || ""} onChange={(e) => setField("country", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Location Label</Label>
                  <Input value={p.location_label || ""} onChange={(e) => setField("location_label", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Latitude</Label>
                  <Input value={p.latitude ?? ""} onChange={(e) => setField("latitude", e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Longitude</Label>
                  <Input value={p.longitude ?? ""} onChange={(e) => setField("longitude", e.target.value)} />
                </div>
              </>
            ) : (
              <>
                <Field label="Permanent Address">{p.permanent_address}</Field>
                <Field label="Present Address">{p.present_address}</Field>
                <Field label="Address Line 1">{p.address_line1}</Field>
                <Field label="Address Line 2">{p.address_line2}</Field>
                <Field label="City">{p.city}</Field>
                <Field label="District">{p.district}</Field>
                <Field label="State">{p.state}</Field>
                <Field label="Pincode">{p.pincode}</Field>
                <Field label="Country">{p.country}</Field>
                <Field label="Location Label">{p.location_label}</Field>
                <Field label="Coordinates">
                  {p.latitude != null && p.longitude != null ? `${p.latitude}, ${p.longitude}` : null}
                </Field>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Languages / Experience / Qualifications</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {editing ? (
              <>
                <div className="max-w-xs space-y-2">
                  <Label>Years of Experience</Label>
                  <Input
                    type="number"
                    min={0}
                    max={80}
                    value={p.experience_years ?? ""}
                    onChange={(e) => setField("experience_years", e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Qualifications</Label>
                  <div className="flex flex-wrap gap-3">
                    {QUAL_OPTS.map((q) => (
                      <label key={q.id} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={(p.qualifications || []).includes(q.id)}
                          onCheckedChange={(v) => toggleList("qualifications", q.id, !!v)}
                        />
                        {q.label}
                      </label>
                    ))}
                  </div>
                </div>
                <div className="max-w-xs space-y-2">
                  <Label>Qualification Year</Label>
                  <Input
                    type="number"
                    value={p.qualification_year ?? ""}
                    onChange={(e) => setField("qualification_year", e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Languages</Label>
                  <div className="flex flex-wrap gap-3">
                    {LANG_OPTS.map((l) => (
                      <label key={l} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={(p.languages || []).includes(l)}
                          onCheckedChange={(v) => toggleList("languages", l, !!v)}
                        />
                        {l}
                      </label>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>Specializations (Legacy Labels)</Label>
                  <div className="flex flex-wrap gap-3">
                    {SPEC_OPTS.map((s) => (
                      <label key={s} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={(p.specializations || []).includes(s)}
                          onCheckedChange={(v) => toggleList("specializations", s, !!v)}
                        />
                        {s}
                      </label>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Prefer Services &amp; Dakshina below — approvals sync specializations automatically.
                  </p>
                </div>
              </>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Experience (Years)">{p.experience_years}</Field>
                <Field label="Qualification Year">{p.qualification_year}</Field>
                <Field label="Qualifications">{listDisplay(p.qualifications)}</Field>
                <Field label="Languages">{listDisplay(p.languages)}</Field>
                <Field label="Specializations">{listDisplay(p.specializations)}</Field>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Availability</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            {editing ? (
              <>
                <div className="flex items-center gap-2">
                  <Checkbox checked={!!p.available} onCheckedChange={(v) => setField("available", !!v)} />
                  <Label>Available for Bookings</Label>
                </div>
                <div className="space-y-2">
                  <Label>Service Radius (Km)</Label>
                  <Input
                    type="number"
                    min={1}
                    max={100}
                    value={p.service_radius_km ?? ""}
                    onChange={(e) => setField("service_radius_km", e.target.value)}
                  />
                </div>
              </>
            ) : (
              <>
                <Field label="Available">{p.available ? "Yes" : "No"}</Field>
                <Field label="Service Radius (Km)">{p.service_radius_km}</Field>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Account Status</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            <Field label="Role">{profile.role}</Field>
            <Field label="Blocked">{profile.blocked ? "Yes" : "No"}</Field>
            <Field label="Requested Level">{profile.requested_level}</Field>
            <Field label="Approved Level">{profile.approved_level}</Field>
            <Field label="Verification">{profile.verification_status}</Field>
            <Field label="Onboarding Step">{profile.onboarding_step}</Field>
            {appVersions ? (
              <Field label="App Version">
                <AppVersionInfo versions={appVersions.versions} oldPhones={appVersions.oldPhones} />
              </Field>
            ) : null}
            {(p.upi_id || p.bank_holder_name || p.bank_ifsc || p.bank_account_last4) && (
              <>
                {p.upi_id ? <Field label="UPI ID">{p.upi_id}</Field> : null}
                <Field label="Bank Holder">{p.bank_holder_name}</Field>
                <Field label="Bank Name">{p.bank_name}</Field>
                <Field label="IFSC">{p.bank_ifsc}</Field>
                <Field label="Account Number">
                  {p.bank_account_number
                    ? String(p.bank_account_number)
                    : p.bank_account_last4
                      ? `****${p.bank_account_last4}`
                      : "—"}
                </Field>
                {isSuper && id ? (
                  <div className="sm:col-span-2">
                    <p className="mb-1 text-xs font-medium text-muted-foreground">Payout details verification</p>
                    <PayoutDetailsVerification pujariId={id} />
                  </div>
                ) : null}
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Referral</CardTitle>
          </CardHeader>
          <CardContent>
            <Field label="Referral Code">{referralCode}</Field>
          </CardContent>
        </Card>

        {(avg != null || ratingCount != null) && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Ratings</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 md:grid-cols-2">
              <Field label="Average">{avg != null ? Number(avg).toFixed(1) : null}</Field>
              <Field label="Count">{ratingCount}</Field>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Documents</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {documents.length === 0 && <p className="text-sm text-muted-foreground">No documents uploaded yet.</p>}
            <ul className="space-y-3">
              {documents.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 border rounded-md p-3">
                  <div>
                    <div className="font-medium text-sm">{DOC_LABELS[d.document_type] || displayTokenLabel(d.document_type)}</div>
                    <div className="text-xs text-muted-foreground">
                      {d.uploaded_by_name || "—"} · {fmtDate(d.uploaded_at)}
                      {d.status ? ` · ${displayTokenLabel(d.status)}` : ""}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      void openAdminPujariDocument(id, d.id, apiBase).catch((e: any) => toast.error(e.message))
                    }
                  >
                    View
                  </Button>
                </li>
              ))}
            </ul>
            <div className="grid gap-4 md:grid-cols-3 pt-2 border-t">
              {editing ? (
                (["identity", "certificate", "supporting"] as const).map((typ) => (
                  <div key={typ} className="space-y-2">
                    <Label>Upload {DOC_LABELS[typ]}</Label>
                    <Input
                      type="file"
                      accept=".pdf,.png,.jpg,.jpeg,.webp"
                      disabled={!!uploading}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        void uploadDoc(typ, f);
                      }}
                    />
                    {uploading === typ && <p className="text-xs text-muted-foreground">Uploading…</p>}
                  </div>
                ))
              ) : (
                <p className="text-sm text-muted-foreground md:col-span-3">
                  Documents are view-only. Click <strong>Edit profile</strong> to upload or replace files.
                </p>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Final Verification</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted-foreground">Status</span>
              <Badge>{profile.verification_status}</Badge>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label>Approved Level</Label>
                <Select value={String(verifyLevel)} onValueChange={(v) => setVerifyLevel(Number(v))} disabled={!canVerify}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {levels.map((l) => (
                      <SelectItem key={l.level} value={String(l.level)}>
                        Level {l.level} — {l.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2 md:col-span-2">
                <Label>Rejection / Correction Reason</Label>
                <Textarea
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  disabled={!canVerify}
                  rows={3}
                  placeholder="Required when rejecting or requesting correction"
                />
              </div>
            </div>
            {canVerify && (
            <div className="flex flex-wrap gap-2">
              <Button disabled={verifying} onClick={() => void verify("approved")}>
                Approve
              </Button>
              <Button disabled={verifying} variant="destructive" onClick={() => void verify("rejected")}>
                Reject
              </Button>
              <Button disabled={verifying} variant="secondary" onClick={() => void verify("correction_required")}>
                Request Correction
              </Button>
              <Button disabled={verifying} variant="outline" onClick={() => void verify("under_review")}>
                Mark Under Review
              </Button>
            </div>
            )}
            <div className="pt-4 border-t space-y-2">
              <h3 className="text-sm font-semibold">Verification History</h3>
              {history.length === 0 && <p className="text-sm text-muted-foreground">No history yet.</p>}
              <ul className="space-y-2">
                {history.map((h, i) => (
                  <li key={`${h.created_at}-${i}`} className="text-sm border rounded-md p-2">
                    <div className="font-medium">{h.action}</div>
                    <div className="text-xs text-muted-foreground">
                      {h.actor_name || "System"} · {fmtDate(h.created_at)}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </CardContent>
        </Card>
      </div>
    </Frame>
  );
}
