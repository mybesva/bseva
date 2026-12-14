import { useEffect, useState } from "react";
import AdminLayout from "@/components/AdminLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, rupees } from "@/lib/api";
import { toast } from "sonner";
import { useAdminCan } from "@/hooks/useAdminPermissions";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { formatDisplayDate } from "@/lib/formatDate";

export default function AdminPricingRules() {
  const { can } = useAdminCan();
  const canManage = can("manage_pricing");
  const [locations, setLocations] = useState<any[]>([]);
  const [surges, setSurges] = useState<any[]>([]);
  const [city, setCity] = useState("");
  const [adj, setAdj] = useState("0");
  const [surgeLabel, setSurgeLabel] = useState("Surge");
  const [surgePct, setSurgePct] = useState("0");
  const [surgeFixed, setSurgeFixed] = useState("0");
  // "all" = applies to every puja; otherwise the service id the surge applies to.
  const [surgeServiceId, setSurgeServiceId] = useState("all");
  const [services, setServices] = useState<{ id: string; name: string }[]>([]);

  async function load() {
    try {
      setLocations(await api<any[]>("/admin/location-prices"));
      setSurges(await api<any[]>("/admin/surge-rules"));
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  useEffect(() => {
    void load();
    // Admin list includes inactive / coming-soon pujas; fall back to the public list without that permission.
    api<any[]>("/admin/services")
      .catch(() => api<any[]>("/services"))
      .then((rows) =>
        setServices(
          (Array.isArray(rows) ? rows : [])
            .filter((s) => s?.id && s?.name)
            .map((s) => ({ id: String(s.id), name: String(s.name) }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        ),
      )
      .catch(() => setServices([]));
  }, []);

  async function setActive(rule: any, active: boolean) {
    try {
      await api(`/admin/surge-rules/${rule.id}`, { method: "PATCH", body: JSON.stringify({ active }) });
      toast.success(active ? "Surge rule switched on" : "Surge rule switched off. New bookings no longer include it.");
      await load();
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  async function removeRule(rule: any) {
    if (!window.confirm(`Delete the surge rule "${rule.label || "Surge"}"? Bookings already made keep what they were charged.`)) return;
    try {
      await api(`/admin/surge-rules/${rule.id}`, { method: "DELETE" });
      toast.success("Surge rule deleted");
      await load();
    } catch (e: any) {
      toast.error(e.message);
    }
  }

  const activeSurges = surges.filter((r) => r.active);

  const serviceName = (id?: string | null) =>
    id ? services.find((s) => s.id === String(id))?.name || "Selected puja" : "All Pujas";

  return (
    <AdminLayout>
      <div className="grid lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">City / Location Adjustments</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {canManage && (
            <div className="flex gap-2 flex-wrap">
              <div className="space-y-1 flex-1 min-w-[8rem]">
                <Label>City</Label>
                <Input value={city} onChange={(e) => setCity(e.target.value)} placeholder="Hyderabad" />
              </div>
              <div className="space-y-1 w-36">
                <Label>Adjustment ₹</Label>
                <Input type="number" value={adj} onChange={(e) => setAdj(e.target.value)} />
              </div>
              <Button
                className="self-end"
                onClick={async () => {
                  try {
                    await api("/admin/location-prices", {
                      method: "POST",
                      body: JSON.stringify({
                        city: city.trim(),
                        adjustment_paise: Math.round(Number(adj) * 100),
                        active: true,
                      }),
                    });
                    toast.success("Location price added");
                    setCity("");
                    await load();
                  } catch (e: any) {
                    toast.error(e.message);
                  }
                }}
              >
                Add
              </Button>
            </div>
            )}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>City</TableHead>
                  <TableHead>Adjustment</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {locations.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>{r.city}</TableCell>
                    <TableCell>{rupees(r.adjustment_paise)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base">Surge Rules</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground" data-testid="surge-summary">
              {activeSurges.length
                ? `${activeSurges.length} rule${activeSurges.length === 1 ? " is" : "s are"} on. When several apply to a booking, only the largest surge is added (they don't add up).`
                : "No surge is added to bookings right now."}
            </p>
            {canManage && (
            <>
            <div className="space-y-1">
              <Label>Puja</Label>
              <Select value={surgeServiceId} onValueChange={setSurgeServiceId}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Pujas</SelectItem>
                  {services.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Pick one puja to add a surge for that puja only, or keep All pujas.
              </p>
            </div>
            <div className="grid sm:grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label>Label</Label>
                <Input value={surgeLabel} onChange={(e) => setSurgeLabel(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>%</Label>
                <Input type="number" value={surgePct} onChange={(e) => setSurgePct(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>Fixed ₹</Label>
                <Input type="number" value={surgeFixed} onChange={(e) => setSurgeFixed(e.target.value)} />
              </div>
            </div>
            <Button
              onClick={async () => {
                try {
                  await api("/admin/surge-rules", {
                    method: "POST",
                    body: JSON.stringify({
                      label: surgeLabel,
                      service_id: surgeServiceId === "all" ? null : surgeServiceId,
                      percent_increase: Number(surgePct),
                      fixed_paise: Math.round(Number(surgeFixed) * 100),
                      active: true,
                      priority: 1,
                    }),
                  });
                  toast.success("Surge rule added");
                  await load();
                } catch (e: any) {
                  toast.error(e.message);
                }
              }}
            >
              Add Surge Rule
            </Button>
            </>
            )}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Label</TableHead>
                  <TableHead>Puja</TableHead>
                  <TableHead>%</TableHead>
                  <TableHead>Fixed</TableHead>
                  <TableHead>Applies</TableHead>
                  <TableHead>Status</TableHead>
                  {canManage ? <TableHead /> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {surges.map((r) => (
                  <TableRow key={r.id} className={r.active ? "" : "opacity-60"}>
                    <TableCell>{r.label}</TableCell>
                    <TableCell>{serviceName(r.service_id)}</TableCell>
                    <TableCell>{r.percent_increase}</TableCell>
                    <TableCell>{rupees(r.fixed_paise)}</TableCell>
                    <TableCell className="text-xs">
                      {r.valid_from || r.valid_to
                        ? `${r.valid_from ? formatDisplayDate(r.valid_from) : "…"} – ${r.valid_to ? formatDisplayDate(r.valid_to) : "…"}`
                        : "Every day"}
                      {r.city ? ` · ${r.city}` : ""}
                      <span className="block text-muted-foreground">Added {formatDisplayDate(r.created_at)}</span>
                    </TableCell>
                    <TableCell>
                      {canManage ? (
                        <div className="flex items-center gap-2">
                          <Switch
                            checked={!!r.active}
                            onCheckedChange={(v) => void setActive(r, v)}
                            aria-label={r.active ? "Switch surge rule off" : "Switch surge rule on"}
                            data-testid={`surge-active-${r.id}`}
                          />
                          <span className="text-xs">{r.active ? "On" : "Off"}</span>
                        </div>
                      ) : (
                        <Badge variant={r.active ? "default" : "secondary"}>{r.active ? "On" : "Off"}</Badge>
                      )}
                    </TableCell>
                    {canManage ? (
                      <TableCell>
                        <Button size="sm" variant="outline" onClick={() => void removeRule(r)}>
                          Delete
                        </Button>
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </AdminLayout>
  );
}
