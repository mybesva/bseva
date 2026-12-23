import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Alert, RefreshControl, ScrollView, View } from "react-native";
import * as XLSX from "xlsx";
import { ScreenHeader } from "@/components/ScreenHeader";
import { AppText, Card, ChoiceChips, EmptyState, ErrorBanner, LoadingBlock, PrimaryButton, Screen } from "@/components/ui";
import { useAuth } from "@/providers/AuthProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { cacheAuthorizedPdf, downloadAuthorizedPdf, shareCachedPdf } from "@/utils/documentPdf";
import { shareBase64File } from "@/utils/files";

/** Rendered generically from the server payload, so new sections or metrics need no app update. */
type Fmt = "number" | "currency_paise" | "percent" | "rating" | "text";
type Metric = { key: string; label: string; value: number | null; previous: number | null; change_pct: number | null; format: Fmt };
type Chart = { key: string; title: string; type: string; x_key: string; series: { key: string; label: string; format?: Fmt }[]; data: Record<string, string | number>[] };
type Table = { key: string; title: string; columns: { key: string; label: string; format: Fmt }[]; rows: Record<string, unknown>[] };
type Section = { key: string; title: string; description?: string | null; note?: string | null; source?: string; metrics: Metric[]; charts: Chart[]; tables: Table[] };
type Insights = {
  generated_at: string;
  cached: boolean;
  period: { start: string; end: string; label: string };
  summary: Metric[];
  sections: Section[];
};
type Filters = { states: string[]; cities: string[] };

const NAVY = "#1A2B4A";
const SAFFRON = "#FF7A00";

function fmt(v: unknown, f: Fmt = "number"): string {
  if (v === null || v === undefined || v === "") return "—";
  if (f === "text" || typeof v !== "number") return String(v);
  if (f === "currency_paise") {
    const r = v / 100;
    const frac = Math.abs(r) < 1000 && !Number.isInteger(r) ? 2 : 0;
    return `₹${r.toLocaleString("en-IN", { minimumFractionDigits: frac, maximumFractionDigits: frac })}`;
  }
  if (f === "percent") return `${Number(v.toFixed(1))}%`;
  if (f === "rating") return `${v.toFixed(1)} ★`;
  return v.toLocaleString("en-IN");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "7 Dec 2026, 1:55 AM" in IST. Done by hand: Hermes ignores the timeZone option of toLocaleString. */
function istTime(iso: string) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const d = new Date(t + 330 * 60 * 1000);
  const h = d.getUTCHours();
  const m = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${h % 12 || 12}:${m} ${h < 12 ? "AM" : "PM"}`;
}

function MetricCard({ m }: { m: Metric }) {
  const { colors } = useAppTheme();
  const up = (m.change_pct ?? 0) >= 0;
  return (
    <View style={{ width: "48%", flexGrow: 1 }}>
      <Card compact>
        <AppText variant="small" style={{ opacity: 0.75 }}>{m.label}</AppText>
        <AppText variant="h2">{fmt(m.value, m.format)}</AppText>
        {m.change_pct !== null && m.change_pct !== undefined ? (
          <AppText variant="small" color={up ? colors.success : colors.destructive}>
            {up ? "▲" : "▼"} {Math.abs(m.change_pct).toFixed(1)}% vs previous
          </AppText>
        ) : m.previous !== null && m.previous !== undefined ? (
          <AppText variant="small" style={{ opacity: 0.6 }}>Previous {fmt(m.previous, m.format)}</AppText>
        ) : null}
      </Card>
    </View>
  );
}

function MetricGrid({ metrics }: { metrics: Metric[] }) {
  if (!metrics?.length) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {metrics.map((m) => <MetricCard key={m.key} m={m} />)}
    </View>
  );
}

/** Charts as simple bars: one row per data point, scaled to the largest value of the first series. */
function ChartBars({ c }: { c: Chart }) {
  const { colors } = useAppTheme();
  const s = c.series?.[0];
  if (!s || !c.data?.length) return null;
  const rows = c.type === "line" && c.data.length > 14 ? c.data.slice(-14) : c.data;
  const max = Math.max(1, ...rows.map((d) => Number(d[s.key]) || 0));
  return (
    <Card>
      <AppText variant="h3">{c.title}</AppText>
      {c.type === "line" && c.data.length > 14 ? <AppText variant="small" style={{ opacity: 0.6 }}>Last 14 points</AppText> : null}
      <View style={{ gap: 6, marginTop: 8 }}>
        {rows.map((d, i) => {
          const v = Number(d[s.key]) || 0;
          return (
            <View key={`${c.key}-${i}`}>
              <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                <AppText variant="small" style={{ flex: 1 }} numberOfLines={1}>{String(d[c.x_key] ?? "")}</AppText>
                <AppText variant="small">{fmt(v, s.format)}</AppText>
              </View>
              <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.border, overflow: "hidden" }}>
                <View style={{ width: `${(v / max) * 100}%`, height: 6, backgroundColor: i % 2 ? NAVY : SAFFRON }} />
              </View>
            </View>
          );
        })}
      </View>
    </Card>
  );
}

function TableCard({ t }: { t: Table }) {
  const { colors } = useAppTheme();
  if (!t.rows?.length) return null;
  const [first, ...rest] = t.columns;
  return (
    <Card>
      <AppText variant="h3">{t.title}</AppText>
      {t.rows.slice(0, 15).map((r, i) => (
        <View key={`${t.key}-${i}`} style={{ paddingVertical: 8, borderTopWidth: i ? 1 : 0, borderTopColor: colors.border }}>
          <AppText variant="body" style={{ fontWeight: "700" }}>{fmt(r[first.key], first.format)}</AppText>
          <AppText variant="small" style={{ opacity: 0.8 }}>
            {rest.map((col) => `${col.label}: ${fmt(r[col.key], col.format)}`).join(" · ")}
          </AppText>
        </View>
      ))}
    </Card>
  );
}

function buildWorkbookBase64(d: Insights): string {
  const wb = XLSX.utils.book_new();
  const cell = (v: unknown, f: Fmt) => (typeof v === "number" && f === "currency_paise" ? v / 100 : v ?? "");
  const summary: unknown[][] = [
    ["B-Seva Business Insights"],
    ["Period", d.period.label],
    ["Generated", istTime(d.generated_at)],
    [],
    ["Metric", "Value", "Previous", "Change %"],
    ...d.summary.map((m) => [m.label, cell(m.value, m.format), cell(m.previous, m.format), m.change_pct ?? ""]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), "Summary");
  const used = new Set(["Summary"]);
  for (const s of d.sections) {
    const rows: unknown[][] = [[s.title]];
    if (s.note) rows.push([s.note]);
    if (s.metrics?.length) rows.push([], ["Metric", "Value", "Previous", "Change %"], ...s.metrics.map((m) => [m.label, cell(m.value, m.format), cell(m.previous, m.format), m.change_pct ?? ""]));
    for (const t of s.tables || []) rows.push([], [t.title], t.columns.map((c) => c.label), ...t.rows.map((r) => t.columns.map((c) => cell(r[c.key], c.format))));
    for (const c of s.charts || []) rows.push([], [c.title], [c.x_key, ...c.series.map((x) => x.label)], ...c.data.map((r) => [r[c.x_key], ...c.series.map((x) => cell(r[x.key], x.format || "number"))]));
    let name = s.title.replace(/[\\/?*[\]:]/g, " ").slice(0, 28) || s.key;
    while (used.has(name)) name = `${name.slice(0, 26)}_`;
    used.add(name);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  }
  return XLSX.write(wb, { type: "base64", bookType: "xlsx" }) as string;
}

export default function AdminInsights() {
  const { user } = useAuth();
  const [range, setRange] = useState("last_30_days");
  const [state, setState] = useState("");
  const [city, setCity] = useState("");
  const [tab, setTab] = useState("");
  const [busy, setBusy] = useState<"" | "pdf" | "share" | "xlsx" | "refresh">("");
  const isSuper = user?.role === "super_admin";

  const query = useMemo(() => {
    const qs = new URLSearchParams({ range });
    if (state) qs.set("state", state);
    if (city) qs.set("city", city);
    return qs.toString();
  }, [range, state, city]);

  const filters = useQuery({
    queryKey: ["admin-insights-filters", state],
    queryFn: () => apiClient.api<Filters>(`/admin/insights/filters${state ? `?state=${encodeURIComponent(state)}` : ""}`),
    enabled: isSuper,
  });
  const q = useQuery({
    queryKey: ["admin-insights", query],
    queryFn: () => apiClient.api<Insights>(`/admin/insights?${query}`),
    enabled: isSuper,
    staleTime: 5 * 60 * 1000,
  });
  const data = q.data;
  const section = data?.sections.find((s) => s.key === tab) || data?.sections[0];

  async function refresh() {
    setBusy("refresh");
    try {
      await apiClient.api<Insights>(`/admin/insights?${query}&refresh=1`);
      await q.refetch();
    } catch (e: unknown) {
      Alert.alert("Insights", e instanceof Error ? e.message : "Refresh failed");
    } finally {
      setBusy("");
    }
  }

  /** Download saves the report on the phone; Share opens the phone's share sheet. */
  async function pdf(action: "pdf" | "share") {
    if (!data) return;
    setBusy(action);
    const path = `/api/v1/admin/insights/report.pdf?${query}`;
    const fileName = `B-Seva-Insights-${data.period.start}-to-${data.period.end}.pdf`;
    try {
      if (action === "share") {
        await shareCachedPdf(await cacheAuthorizedPdf(path, fileName));
      } else {
        const saved = await downloadAuthorizedPdf(path, fileName);
        // "shared": no folder was picked, so the share sheet opened instead (nothing to confirm).
        if (saved.method === "saved") Alert.alert("Insights", "Report saved on this device");
      }
    } catch (e: unknown) {
      Alert.alert("Insights", e instanceof Error ? e.message : action === "share" ? "Share failed" : "Download failed");
    } finally {
      setBusy("");
    }
  }

  async function excel() {
    if (!data) return;
    setBusy("xlsx");
    try {
      await shareBase64File(buildWorkbookBase64(data), `B-Seva-Insights-${data.period.start}-to-${data.period.end}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    } catch (e: unknown) {
      Alert.alert("Insights", e instanceof Error ? e.message : "Share failed");
    } finally {
      setBusy("");
    }
  }

  if (!isSuper) {
    return (
      <Screen>
        <ScreenHeader title="Insights" back />
        <EmptyState title="Super Admins only" subtitle="Ask a Super Admin for access." />
      </Screen>
    );
  }

  return (
    <Screen>
      <ScreenHeader title="Insights" back />
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 40 }}
        refreshControl={<RefreshControl refreshing={busy === "refresh"} onRefresh={() => void refresh()} />}
      >
        <ChoiceChips
          options={[
            { id: "today", label: "Today" },
            { id: "last_7_days", label: "7 days" },
            { id: "last_30_days", label: "30 days" },
            { id: "last_90_days", label: "90 days" },
            { id: "this_year", label: "Year" },
          ]}
          value={range}
          onChange={(v) => setRange(String(v))}
        />
        {filters.data?.states?.length ? (
          <ChoiceChips
            options={[{ id: "", label: "All states" }, ...filters.data.states.map((s) => ({ id: s, label: s }))]}
            value={state}
            onChange={(v) => {
              setState(String(v));
              setCity("");
            }}
          />
        ) : null}
        {filters.data?.cities?.length ? (
          <ChoiceChips
            options={[{ id: "", label: "All cities" }, ...filters.data.cities.map((c) => ({ id: c, label: c }))]}
            value={city}
            onChange={(v) => setCity(String(v))}
          />
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <AppText variant="small" style={{ flex: 1, opacity: 0.75 }}>
            {data ? `Last refreshed: ${istTime(data.generated_at)}${data.cached ? " (cached)" : ""}` : " "}
          </AppText>
          <PrimaryButton title={busy === "refresh" ? "Refreshing…" : "Refresh"} variant="outline" onPress={() => void refresh()} disabled={!!busy} />
        </View>
        <PrimaryButton title={busy === "pdf" ? "Preparing…" : "Download PDF"} onPress={() => void pdf("pdf")} disabled={!data || !!busy} />
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <PrimaryButton title={busy === "share" ? "Preparing…" : "Share PDF"} variant="outline" onPress={() => void pdf("share")} disabled={!data || !!busy} />
          </View>
          <View style={{ flex: 1 }}>
            <PrimaryButton title={busy === "xlsx" ? "Preparing…" : "Share Excel"} variant="navy" onPress={() => void excel()} disabled={!data || !!busy} />
          </View>
        </View>
        {data ? <AppText variant="small" style={{ opacity: 0.75 }}>{data.period.label}</AppText> : null}
        {q.isLoading ? <LoadingBlock /> : null}
        {q.error ? <ErrorBanner message={q.error instanceof Error ? q.error.message : "Could not load insights"} /> : null}
        {data ? (
          <>
            <MetricGrid metrics={data.summary} />
            <ChoiceChips options={data.sections.map((s) => ({ id: s.key, label: s.title }))} value={section?.key || ""} onChange={(v) => setTab(String(v))} />
            {section ? (
              <View style={{ gap: 10 }}>
                {section.note ? (
                  <Card compact style={{ backgroundColor: "rgba(196,122,0,0.12)" }}>
                    <AppText variant="small">{section.source === "sample" ? "Sample data · " : ""}{section.note}</AppText>
                  </Card>
                ) : null}
                {section.description ? <AppText variant="small" style={{ opacity: 0.75 }}>{section.description}</AppText> : null}
                <MetricGrid metrics={section.metrics} />
                {section.charts?.map((c) => <ChartBars key={c.key} c={c} />)}
                {section.tables?.map((t) => <TableCard key={t.key} t={t} />)}
              </View>
            ) : null}
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
