/**
 * Super Admin "Insights" dashboard: response types for GET /admin/insights and the value
 * formatters shared by the page and the Excel export. The page renders sections generically,
 * so new sections / metrics / charts / tables added by the backend show up with no web change.
 */

export type InsightsRange = "today" | "last_7_days" | "last_30_days" | "last_90_days" | "this_year" | "custom";

export type MetricFormat = "number" | "currency_paise" | "percent" | "rating";
export type ColumnFormat = MetricFormat | "text";

export type InsightsMetric = {
  key: string;
  label: string;
  value: number;
  previous: number | null;
  change_pct: number | null;
  format: MetricFormat;
};

export type InsightsChart = {
  key: string;
  title: string;
  type: "line" | "bar" | "pie";
  x_key: string;
  series: { key: string; label: string; format: MetricFormat }[];
  data: Record<string, string | number>[];
};

export type InsightsTable = {
  key: string;
  title: string;
  columns: { key: string; label: string; format: ColumnFormat }[];
  rows: Record<string, any>[];
};

export type InsightsSection = {
  key: string;
  title: string;
  description: string | null;
  note: string | null;
  source?: "sample" | "live";
  metrics: InsightsMetric[];
  charts: InsightsChart[];
  tables: InsightsTable[];
};

export type InsightsFilterValues = {
  country: string;
  state: string;
  district: string;
  city: string;
  pincode: string;
  service_id: string;
};

export type InsightsResponse = {
  generated_at: string;
  cached: boolean;
  cache_ttl_seconds: number;
  period: { range: string; start: string; end: string; prev_start: string; prev_end: string; label: string };
  filters: Partial<Record<keyof InsightsFilterValues, string | null>>;
  summary: InsightsMetric[];
  sections: InsightsSection[];
};

export type InsightsFilterOptions = {
  countries: string[];
  states: string[];
  districts: string[];
  cities: string[];
  pincodes: string[];
  services: { id: string; name: string }[];
};

export const EMPTY_FILTERS: InsightsFilterValues = {
  country: "",
  state: "",
  district: "",
  city: "",
  pincode: "",
  service_id: "",
};

/** Location filters in cascade order: changing one clears everything after it. */
export const LOCATION_LEVELS = ["country", "state", "district", "city", "pincode"] as const;
export type LocationLevel = (typeof LOCATION_LEVELS)[number];

export const NULL_DISPLAY = "—";

function toNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Indian digit grouping (1,23,456). */
export function groupIN(value: number, maxFractionDigits = 0, minFractionDigits = 0) {
  return value.toLocaleString("en-IN", {
    minimumFractionDigits: minFractionDigits,
    maximumFractionDigits: Math.max(minFractionDigits, maxFractionDigits),
  });
}

/** Paise → rupee display: ₹1,23,456; 2 decimals only for small non-integer amounts (₹12.50). */
export function formatRupeesFromPaise(paise: number) {
  const rupees = paise / 100;
  if (!Number.isInteger(rupees) && Math.abs(rupees) < 1000) return `₹${groupIN(rupees, 2, 2)}`;
  return `₹${groupIN(Math.round(rupees))}`;
}

/** Format any metric / column value for display. null / blank → "—". */
export function formatValue(value: unknown, format: ColumnFormat | undefined): string {
  if (value == null || value === "") return NULL_DISPLAY;
  if (!format || format === "text") return String(value);
  const n = toNumber(value);
  if (n == null) return String(value);
  switch (format) {
    case "currency_paise":
      return formatRupeesFromPaise(n);
    case "percent":
      return `${groupIN(n, 1)}%`;
    case "rating":
      return `${n.toFixed(1)} ★`;
    case "number":
    default:
      return groupIN(n, 2);
  }
}

/** Short axis label: ₹1.2L / ₹3.4Cr / 12.5K. */
export function formatCompact(value: unknown, format: ColumnFormat | undefined): string {
  const n = toNumber(value);
  if (n == null) return "";
  const base = format === "currency_paise" ? n / 100 : n;
  const abs = Math.abs(base);
  const prefix = format === "currency_paise" ? "₹" : "";
  const suffix = format === "percent" ? "%" : "";
  let text: string;
  if (abs >= 1e7) text = `${groupIN(base / 1e7, 1)}Cr`;
  else if (abs >= 1e5) text = `${groupIN(base / 1e5, 1)}L`;
  else if (abs >= 1e3) text = `${groupIN(base / 1e3, 1)}K`;
  else text = groupIN(base, format === "rating" ? 1 : 2);
  return `${prefix}${text}${suffix}`;
}

/** Numbers right-align in tables. */
export function isNumericFormat(format: ColumnFormat | undefined) {
  return !!format && format !== "text";
}

/** Value as it should go into a spreadsheet cell: rupees (not paise) for money, raw numbers otherwise. */
export function sheetValue(value: unknown, format: ColumnFormat | undefined): string | number | null {
  if (value == null || value === "") return null;
  if (!format || format === "text") return typeof value === "number" ? value : String(value);
  const n = toNumber(value);
  if (n == null) return String(value);
  return format === "currency_paise" ? n / 100 : n;
}

/** Excel number format per value format. Percent values arrive as 12.5 (not 0.125). */
export function sheetNumberFormat(format: ColumnFormat | undefined): string | undefined {
  switch (format) {
    case "currency_paise":
      return "₹#,##0.00";
    case "percent":
      return '0.0"%"';
    case "rating":
      return "0.0";
    case "number":
      return "#,##0.##";
    default:
      return undefined;
  }
}

/** Metric keys where a rise is bad news; their change chip stays neutral instead of green/red. */
export function isInverseMetric(key: string) {
  return /cancel|refund|complaint|churn|reject|dispute|bounce|fail|late|no_show/i.test(key);
}

/** "6 Dec 2026, 5:42 PM" in IST. */
export function formatIstDateTime(iso: string | null | undefined): string {
  if (!iso) return NULL_DISPLAY;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return NULL_DISPLAY;
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(d);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("day")} ${get("month")} ${get("year")}, ${get("hour")}:${get("minute")} ${get("dayPeriod").toUpperCase()}`;
}

/** Query string shared by the JSON endpoint, the PDF endpoint and the filter-options endpoint. */
export function insightsQuery(
  range: InsightsRange,
  from: string,
  to: string,
  filters: InsightsFilterValues,
  extra?: Record<string, string>,
) {
  const qs = new URLSearchParams({ range });
  if (range === "custom") {
    if (from) qs.set("from", from);
    if (to) qs.set("to", to);
  }
  for (const [k, v] of Object.entries(filters)) if (v) qs.set(k, v);
  if (extra) for (const [k, v] of Object.entries(extra)) qs.set(k, v);
  return qs.toString();
}

export function insightsFileBase(period: { start: string; end: string } | undefined) {
  const start = (period?.start || "").slice(0, 10) || "start";
  const end = (period?.end || "").slice(0, 10) || "end";
  return `B-Seva-Insights-${start}-to-${end}`;
}
