export type UserAppVersion = {
  app: string;
  platform: "ios" | "android";
  version: string;
  build?: string | null;
  last_seen_at?: string | null;
  outdated?: boolean;
};

/** The app version a customer or pujari has on each phone, as label/value rows. Empty when they have no app. */
export function appVersionRows(versions: UserAppVersion[] | undefined, unknown: boolean | undefined) {
  const rows = (versions || []).map((v) => ({
    key: `${v.app}-${v.platform}`,
    label: v.platform === "ios" ? "iPhone" : "Android",
    value: [
      `${v.version}${v.outdated ? " (old)" : ""}`,
      v.last_seen_at
        ? `last opened ${new Date(v.last_seen_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}`
        : "",
    ]
      .filter(Boolean)
      .join(", "),
  }));
  if (unknown) rows.push({ key: "unknown", label: rows.length ? "Another phone" : "App", value: "Not known (older app)" });
  return rows;
}
