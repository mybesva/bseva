import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type UserAppVersion = {
  app: string;
  label: string;
  platform: "ios" | "android";
  version: string;
  build: string | null;
  os_version: string | null;
  last_seen_at: string | null;
  latest_version: string | null;
  outdated: boolean;
};

/** A phone on an app released before version tracking: it never tells us its version, only when it was opened. */
export type OldAppPhone = { platform: "ios" | "android"; last_opened_at: string | null };

export const APP_VERSION_FILTERS = [
  { value: "all", label: "All" },
  { value: "latest", label: "Latest version" },
  { value: "old", label: "Old version" },
  { value: "unknown", label: "Old app (no version)" },
];

const phoneName = (platform: string) => (platform === "ios" ? "iPhone" : "Android");

function lastOpened(iso: string | null) {
  return iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
}

/** "Old app, last opened 4 Dec". Only the last 30 days are listed, so the year is not needed. */
export function oldAppText(iso?: string | null) {
  return iso ? `Old app, last opened ${new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}` : "Old app";
}

/** The app version a customer or pujari has on each phone, from what their app last reported. */
export function AppVersionInfo({ versions, oldPhones }: { versions?: UserAppVersion[]; oldPhones?: OldAppPhone[] }) {
  if (!versions?.length && !oldPhones?.length) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="space-y-1.5 whitespace-nowrap text-sm">
      {(versions || []).map((v) => (
        <div key={`${v.app}-${v.platform}`}>
          <div className="flex items-center gap-1.5">
            <span className="font-medium">{v.version}</span>
            <span className="text-muted-foreground">{phoneName(v.platform)}</span>
            {v.outdated ? (
              <Badge variant="outline" className="border-amber-500 font-normal text-amber-700 dark:text-amber-400">
                Old
              </Badge>
            ) : null}
          </div>
          <div className="text-xs text-muted-foreground" title={`Last opened. Build ${v.build || "not known"}`}>
            Opened {lastOpened(v.last_seen_at)}
          </div>
        </div>
      ))}
      {(oldPhones || []).map((p) => (
        <div key={p.platform} className="text-xs text-muted-foreground" title="This app is too old to send its version">
          {phoneName(p.platform)}: {oldAppText(p.last_opened_at)}
        </div>
      ))}
    </div>
  );
}

export function AppVersionFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">App Version</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="w-[10rem]" aria-label="App Version">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {APP_VERSION_FILTERS.map((f) => (
            <SelectItem key={f.value} value={f.value}>
              {f.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
