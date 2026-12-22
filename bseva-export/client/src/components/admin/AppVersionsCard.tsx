import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import AppVersionUsers from "@/components/admin/AppVersionUsers";
import { api } from "@/lib/api";

type Row = {
  key: string;
  label: string;
  platform: "ios" | "android";
  source: string;
  live_version: string | null;
  live_build: string | null;
  checked_at: string | null;
  status: string | null;
  detail: string | null;
  min_version: string | null;
  enabled: boolean;
  message: string;
};
type Draft = { min_version: string; enabled: boolean; message: string };

function when(iso: string | null) {
  return iso ? new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "never";
}

function statusText(r: Row) {
  if (r.status === "ok") return null;
  if (r.status === "not_configured") return "Store key not set on this server";
  return r.detail || (r.status ? `Check: ${r.status}` : "Not checked yet");
}

/**
 * App update prompt. Latest version = what is live in each store, found automatically every hour. Older apps see
 * an "Update available" banner. Minimum version is set here: older apps must update before they continue. It can't
 * be above the live version, so users are never sent to a store that doesn't have the update yet.
 */
export default function AppVersionsCard() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState<string | null>(null);

  function take(list: Row[]) {
    setRows(list);
    setDrafts(Object.fromEntries(list.map((r) => [r.key, { min_version: r.min_version || "", enabled: r.enabled, message: r.message || "" }])));
  }

  useEffect(() => {
    api<{ rows: Row[] }>("/admin/app-versions")
      .then((d) => take(d.rows))
      .catch((e) => toast.error(e.message));
  }, []);

  async function refresh() {
    setBusy("refresh");
    try {
      const d = await api<{ rows: Row[] }>("/admin/app-versions/refresh", { method: "POST" });
      take(d.rows);
      toast.success("Store versions checked");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function save(r: Row) {
    const d = drafts[r.key];
    setBusy(r.key);
    try {
      await api(`/admin/app-versions/${encodeURIComponent(r.key)}`, {
        method: "PUT",
        body: JSON.stringify({ min_version: d.min_version.trim() || null, enabled: d.enabled, message: d.message.trim() || null }),
      });
      setRows((prev) => (prev || []).map((x) => (x.key === r.key ? { ...x, ...d, min_version: d.min_version.trim() || null } : x)));
      toast.success(`${r.label} (${r.platform === "ios" ? "iPhone" : "Android"}) saved`);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card id="settings-app-versions" className="scroll-mt-24">
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1">
          <CardTitle>App Versions</CardTitle>
          <p className="text-sm text-muted-foreground">
            <strong>Live version</strong> is checked in the stores automatically every hour. Phones on an older version see an
            "Update available" banner. Set a <strong>Minimum</strong> only when older versions must stop: phones below it must
            update before they can continue. It can't be higher than the live version.
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={busy === "refresh"}>
          <RefreshCw className={busy === "refresh" ? "mr-1 h-4 w-4 animate-spin" : "mr-1 h-4 w-4"} />
          Check now
        </Button>
      </CardHeader>
      <CardContent>
        {!rows ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm" data-testid="app-versions-table">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">App</th>
                  <th className="py-2 pr-3 font-medium">Live version (auto)</th>
                  <th className="py-2 pr-3 font-medium">Minimum</th>
                  <th className="py-2 pr-3 font-medium">Message (optional)</th>
                  <th className="py-2 pr-3 font-medium">Prompt</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const d = drafts[r.key];
                  const note = statusText(r);
                  return (
                    <tr key={r.key} className="border-b align-top last:border-0" data-testid={`app-version-${r.key}`}>
                      <td className="py-3 pr-3">
                        <div className="font-medium">{r.label}</div>
                        <div className="text-xs text-muted-foreground">
                          {r.platform === "ios" ? "iPhone" : "Android"} · {r.source}
                        </div>
                      </td>
                      <td className="py-3 pr-3">
                        <div className="font-semibold">{r.live_version || "—"}</div>
                        <div className="text-xs text-muted-foreground">checked {when(r.checked_at)}</div>
                        {note ? <div className="text-xs text-amber-700 dark:text-amber-400">{note}</div> : null}
                        {r.status === "ok" && r.detail ? <div className="text-xs text-amber-700 dark:text-amber-400">{r.detail}</div> : null}
                      </td>
                      <td className="py-3 pr-3">
                        <Input
                          className="h-8 w-24"
                          placeholder="none"
                          value={d.min_version}
                          onChange={(e) => setDrafts((p) => ({ ...p, [r.key]: { ...d, min_version: e.target.value } }))}
                          aria-label={`Minimum version for ${r.label} ${r.platform}`}
                        />
                      </td>
                      <td className="py-3 pr-3">
                        <Input
                          className="h-8"
                          maxLength={200}
                          placeholder="Default message"
                          value={d.message}
                          onChange={(e) => setDrafts((p) => ({ ...p, [r.key]: { ...d, message: e.target.value } }))}
                          aria-label={`Message for ${r.label} ${r.platform}`}
                        />
                      </td>
                      <td className="py-3 pr-3">
                        <Switch
                          checked={d.enabled}
                          onCheckedChange={(v) => setDrafts((p) => ({ ...p, [r.key]: { ...d, enabled: v } }))}
                          aria-label={`Update prompt on for ${r.label} ${r.platform}`}
                        />
                      </td>
                      <td className="py-3">
                        <Button type="button" size="sm" onClick={() => void save(r)} disabled={busy === r.key}>
                          Save
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <AppVersionUsers />
      </CardContent>
    </Card>
  );
}
