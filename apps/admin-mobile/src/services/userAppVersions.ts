export type UserAppVersion = {
  app: string;
  platform: "ios" | "android";
  version: string;
  build?: string | null;
  last_seen_at?: string | null;
  outdated?: boolean;
};

/** A phone on an app too old to send its version. */
export type OldAppPhone = { platform: "ios" | "android"; last_opened_at?: string | null };

/** The app version a customer or pujari has on each phone, as label/value rows. Empty when they have no app. */
export function appVersionRows(versions: UserAppVersion[] | undefined, oldPhones: OldAppPhone[] | undefined) {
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
  for (const p of oldPhones || []) {
    const opened = p.last_opened_at
      ? `, last opened ${new Date(p.last_opened_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`
      : "";
    rows.push({ key: `old-${p.platform}`, label: p.platform === "ios" ? "iPhone" : "Android", value: `Old app${opened}` });
  }
  return rows;
}
