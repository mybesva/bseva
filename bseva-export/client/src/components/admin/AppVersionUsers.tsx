import { useEffect, useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { oldAppText } from "@/components/admin/AppVersionInfo";
import { adminPath } from "@/const";
import { api } from "@/lib/api";

type Row = {
  key: string;
  app: string;
  label: string;
  platform: "ios" | "android";
  latest_version: string | null;
  total: number;
  updated: number;
  unknown: number;
  unknown_last_opened_at?: string | null;
  versions: { version: string; users: number; outdated: boolean }[];
};

const share = (n: number, total: number) => (total ? `${Math.round((n / total) * 100)}%` : "—");

/** The people behind a number: Customers or Pujaris, filtered. Admin app users have no such list. */
function peopleLink(app: string, filter: "latest" | "old" | "unknown") {
  const page = app.startsWith("customer") ? "/customers" : app.startsWith("pujari") ? "/pujaris" : null;
  return page ? adminPath(`${page}?app=${filter}`) : null;
}

/** How many users are on each app version, for every app and phone type. */
export default function AppVersionUsers() {
  const [data, setData] = useState<{ days: number; rows: Row[] } | null>(null);

  useEffect(() => {
    api<{ days: number; rows: Row[] }>("/admin/app-versions/users")
      .then(setData)
      .catch((e) => toast.error(e.message));
  }, []);

  const rows = (data?.rows || []).filter((r) => r.total > 0);
  return (
    <div className="mt-6 border-t pt-4" data-testid="app-version-users">
      <h3 className="font-semibold">Users On Each Version</h3>
      <p className="mb-3 text-sm text-muted-foreground">
        Signed-in users who opened the app in the last {data?.days ?? 30} days. <strong>Old app</strong> means the user has not
        updated yet: that app is too old to send its version. The date is when any of those users last opened it. It is counted
        only when the phone receives our notifications.
      </p>
      {!data ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No app has reported its version yet.</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {rows.map((r) => {
            const lines = [
              ...r.versions.map((v) => ({ name: v.version, users: v.users, old: v.outdated, filter: v.outdated ? "old" : "latest" }) as const),
              ...(r.unknown ? [{ name: oldAppText(r.unknown_last_opened_at), users: r.unknown, old: false, filter: "unknown" } as const] : []),
            ];
            return (
              <div key={r.key} className="rounded-lg border p-3" data-testid={`app-version-users-${r.key}`}>
                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                  <div className="font-medium">
                    {r.label} · {r.platform === "ios" ? "iPhone" : "Android"}
                  </div>
                  <div className="text-sm text-muted-foreground">
                    {r.updated} of {r.total} updated ({share(r.updated, r.total)})
                  </div>
                </div>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-muted-foreground">
                      <th className="py-1 font-medium">Version</th>
                      <th className="py-1 text-right font-medium">Users</th>
                      <th className="py-1 text-right font-medium">Share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => {
                      const href = peopleLink(r.app, line.filter);
                      return (
                        <tr key={line.name} className="border-b last:border-0">
                          <td className="py-1.5">
                            {line.name}{" "}
                            {line.filter === "latest" ? <Badge variant="secondary">Latest</Badge> : null}
                            {line.old ? (
                              <Badge variant="outline" className="border-amber-500 font-normal text-amber-700 dark:text-amber-400">
                                Old
                              </Badge>
                            ) : null}
                          </td>
                          <td className="py-1.5 text-right">
                            {href ? (
                              <Link href={href} className="text-primary underline-offset-2 hover:underline">
                                {line.users}
                              </Link>
                            ) : (
                              line.users
                            )}
                          </td>
                          <td className="py-1.5 text-right">{share(line.users, r.total)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
