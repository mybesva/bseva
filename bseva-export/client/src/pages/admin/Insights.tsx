import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Download, FileText, Loader2, RefreshCw, TrendingUp } from "lucide-react";
import { toast } from "sonner";
import AdminLayout from "@/components/AdminLayout";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BODY, MetricGrid, PANEL, SectionView } from "@/components/insights/InsightsBlocks";
import { api, apiErrorInfo, downloadAuthorizedPdf } from "@/lib/api";
import { formatDisplayDate } from "@/lib/formatDate";
import {
  EMPTY_FILTERS,
  LOCATION_LEVELS,
  formatIstDateTime,
  insightsFileBase,
  insightsQuery,
  type InsightsFilterOptions,
  type InsightsFilterValues,
  type InsightsRange,
  type InsightsResponse,
  type LocationLevel,
} from "@/lib/insights";
import { downloadInsightsWorkbook } from "@/lib/insightsWorkbook";

const ALL = "__all__";

const EMPTY_OPTIONS: InsightsFilterOptions = {
  countries: [],
  states: [],
  districts: [],
  cities: [],
  pincodes: [],
  services: [],
};

const LOCATION_META: Record<LocationLevel, { label: string; options: keyof Omit<InsightsFilterOptions, "services"> }> = {
  country: { label: "Country", options: "countries" },
  state: { label: "State", options: "states" },
  district: { label: "District", options: "districts" },
  city: { label: "City", options: "cities" },
  pincode: { label: "Pincode", options: "pincodes" },
};

const RANGE_OPTIONS: { value: InsightsRange; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "last_7_days", label: "Last 7 Days" },
  { value: "last_30_days", label: "Last 30 Days" },
  { value: "last_90_days", label: "Last 90 Days" },
  { value: "this_year", label: "This Year" },
  { value: "custom", label: "Custom Dates" },
];

function isoDate(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function FilterSelect({
  label,
  value,
  options,
  onChange,
  allLabel = "All",
  widthClass = "sm:w-[8.5rem]",
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  allLabel?: string;
  widthClass?: string;
}) {
  // Keep the current selection listed even while its option list is reloading.
  const list = value && !options.some((o) => o.value === value) ? [{ value, label: value }, ...options] : options;
  return (
    <div className="min-w-0 space-y-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)}>
        <SelectTrigger className={`w-full ${widthClass}`} aria-label={label}>
          <SelectValue placeholder={allLabel} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>{allLabel}</SelectItem>
          {list.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function LoadingState() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <Card key={i} className={PANEL}>
            <CardContent className={`${BODY} space-y-2`}>
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-6 w-20" />
              <Skeleton className="h-3 w-28" />
            </CardContent>
          </Card>
        ))}
      </div>
      <Skeleton className="h-9 w-full" />
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Skeleton className="h-72 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    </div>
  );
}

export default function Insights() {
  const [range, setRange] = useState<InsightsRange>("last_30_days");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [filters, setFilters] = useState<InsightsFilterValues>(EMPTY_FILTERS);
  const [options, setOptions] = useState<InsightsFilterOptions>(EMPTY_OPTIONS);
  const [data, setData] = useState<InsightsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const lastQueryRef = useRef<string | null>(null);
  const hasDataRef = useRef(false);
  hasDataRef.current = data != null;

  const customInvalid = range === "custom" && !!customFrom && !!customTo && customFrom > customTo;
  const query = useMemo(() => {
    if (range === "custom" && (!customFrom || !customTo || customFrom > customTo)) return null;
    return insightsQuery(range, customFrom, customTo, filters);
  }, [range, customFrom, customTo, filters]);

  const load = useCallback(async (q: string, refresh = false) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    lastQueryRef.current = q;
    setLoading(true);
    setError(null);
    try {
      const res = await api<InsightsResponse>(`/admin/insights?${q}${refresh ? "&refresh=1" : ""}`, {
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      setData(res);
      if (refresh) toast.success("Insights refreshed");
    } catch (e) {
      if (ctrl.signal.aborted) return;
      lastQueryRef.current = null; // let the same filters be retried
      const { message } = apiErrorInfo(e, "Could not load insights");
      setError(message);
      if (refresh || hasDataRef.current) toast.error(message);
    } finally {
      if (abortRef.current === ctrl) {
        abortRef.current = null;
        setLoading(false);
      }
    }
  }, []);

  // Filter changes fetch without refresh (server cache absorbs load); short debounce collapses
  // rapid changes (typing dates, cascading clears) into one request.
  useEffect(() => {
    if (!query || query === lastQueryRef.current) return;
    const t = window.setTimeout(() => void load(query), range === "custom" ? 400 : 150);
    return () => window.clearTimeout(t);
  }, [query, range, load]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Cascading filter options: parent selections narrow the child lists.
  useEffect(() => {
    const qs = new URLSearchParams();
    for (const level of ["country", "state", "district", "city"] as const) {
      if (filters[level]) qs.set(level, filters[level]);
    }
    let cancelled = false;
    api<Partial<InsightsFilterOptions>>(`/admin/insights/filters${qs.toString() ? `?${qs}` : ""}`)
      .then((o) => {
        if (cancelled) return;
        const list = <T,>(v: T[] | null | undefined): T[] => (Array.isArray(v) ? v : []);
        setOptions({
          countries: list(o.countries),
          states: list(o.states),
          districts: list(o.districts),
          cities: list(o.cities),
          pincodes: list(o.pincodes),
          services: list(o.services),
        });
      })
      .catch(() => {
        /* Options are a convenience; the dashboard still works unfiltered. */
      });
    return () => {
      cancelled = true;
    };
  }, [filters.country, filters.state, filters.district, filters.city]);

  function setLocation(level: LocationLevel, value: string) {
    setFilters((prev) => {
      const next = { ...prev, [level]: value };
      for (const child of LOCATION_LEVELS.slice(LOCATION_LEVELS.indexOf(level) + 1)) next[child] = "";
      return next;
    });
  }

  function changeRange(next: InsightsRange) {
    if (next === "custom" && (!customFrom || !customTo)) {
      const to = new Date();
      const from = new Date();
      from.setDate(from.getDate() - 29);
      setCustomFrom(isoDate(from));
      setCustomTo(isoDate(to));
    }
    setRange(next);
  }

  const anyFilter = Object.values(filters).some(Boolean);
  const serviceName = useCallback(
    (id: string) => options.services.find((s) => String(s.id) === id)?.name,
    [options.services],
  );

  function refresh() {
    if (!query) {
      toast.error(customInvalid ? "From date must be on or before To date" : "Choose a from and to date");
      return;
    }
    void load(query, true);
  }

  async function downloadPdf() {
    if (!query || !data) return;
    setPdfBusy(true);
    try {
      await downloadAuthorizedPdf(`/admin/insights/report.pdf?${query}`, `${insightsFileBase(data.period)}.pdf`);
      toast.success("PDF report downloaded");
    } catch (e) {
      toast.error(apiErrorInfo(e, "Could not download PDF").message);
    } finally {
      setPdfBusy(false);
    }
  }

  function exportExcel() {
    if (!data) return;
    try {
      downloadInsightsWorkbook(data, serviceName);
      toast.success("Excel report downloaded");
    } catch (e) {
      toast.error(apiErrorInfo(e, "Could not export Excel").message);
    }
  }

  const sections = data?.sections ?? [];
  const currentTab = sections.some((s) => s.key === activeTab) ? activeTab : sections[0]?.key ?? "";
  const isEmpty = !!data && !data.summary?.length && !sections.length;

  return (
    <AdminLayout>
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-xl font-bold text-foreground">
              <TrendingUp className="h-5 w-5 shrink-0 text-primary" />
              Insights
            </h1>
            <p className="text-sm text-muted-foreground">Business overview — visible to Super Admins only</p>
            {data ? (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {data.period.label} ({formatDisplayDate(data.period.start)} – {formatDisplayDate(data.period.end)})
              </p>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-col gap-2 lg:items-end">
            <p className="text-xs text-muted-foreground" aria-live="polite">
              Last refreshed: <span className="font-medium text-foreground">{data ? formatIstDateTime(data.generated_at) : "—"}</span>
              {data?.cached ? <span className="ml-1 text-muted-foreground">(cached)</span> : null}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={refresh} disabled={loading}>
                <RefreshCw className={`mr-1.5 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
                Refresh
              </Button>
              <Button variant="outline" size="sm" onClick={() => void downloadPdf()} disabled={!data || loading || pdfBusy}>
                {pdfBusy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <FileText className="mr-1.5 h-4 w-4" />}
                Download PDF
              </Button>
              <Button variant="outline" size="sm" onClick={exportExcel} disabled={!data || loading}>
                <Download className="mr-1.5 h-4 w-4" />
                Export Excel
              </Button>
            </div>
          </div>
        </div>

        <Card className={PANEL}>
          <CardContent className={BODY}>
            <div className="grid grid-cols-2 items-end gap-3 sm:flex sm:flex-wrap">
              <div className="col-span-2 min-w-0 space-y-1 sm:col-span-1">
                <Label className="text-xs text-muted-foreground">Period</Label>
                <Select value={range} onValueChange={(v) => changeRange(v as InsightsRange)}>
                  <SelectTrigger className="w-full sm:w-[11.25rem]" aria-label="Period">
                    <SelectValue placeholder="Select period" />
                  </SelectTrigger>
                  <SelectContent>
                    {RANGE_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {range === "custom" ? (
                <>
                  <div className="min-w-0 space-y-1">
                    <Label className="text-xs text-muted-foreground">From</Label>
                    <Input
                      type="date"
                      value={customFrom}
                      max={customTo || undefined}
                      onChange={(e) => setCustomFrom(e.target.value)}
                      className="w-full sm:w-40"
                    />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <Label className="text-xs text-muted-foreground">To</Label>
                    <Input
                      type="date"
                      value={customTo}
                      min={customFrom || undefined}
                      onChange={(e) => setCustomTo(e.target.value)}
                      className="w-full sm:w-40"
                    />
                  </div>
                </>
              ) : null}
              {LOCATION_LEVELS.map((level) => (
                <FilterSelect
                  key={level}
                  label={LOCATION_META[level].label}
                  value={filters[level]}
                  options={options[LOCATION_META[level].options].map((v) => ({ value: v, label: v }))}
                  onChange={(v) => setLocation(level, v)}
                />
              ))}
              <FilterSelect
                label="Service"
                value={filters.service_id}
                allLabel="All services"
                widthClass="sm:w-[10rem]"
                options={options.services.map((s) => ({ value: String(s.id), label: s.name }))}
                onChange={(v) => setFilters((prev) => ({ ...prev, service_id: v }))}
              />
              {anyFilter ? (
                <button
                  type="button"
                  className="col-span-2 h-9 justify-self-start text-sm font-medium text-primary hover:underline sm:col-span-1"
                  onClick={() => setFilters(EMPTY_FILTERS)}
                >
                  Clear filters
                </button>
              ) : null}
            </div>
            {customInvalid ? <p className="mt-2 text-xs text-red-600">From date must be on or before To date.</p> : null}
          </CardContent>
        </Card>

        {!data && loading ? (
          <LoadingState />
        ) : !data && error ? (
          <Card className={PANEL}>
            <CardContent className={`${BODY} flex flex-col items-center gap-3 py-10 text-center`}>
              <AlertCircle className="h-8 w-8 text-red-500" />
              <div>
                <p className="font-semibold">Could not load insights</p>
                <p className="text-sm text-muted-foreground">{error}</p>
              </div>
              <Button size="sm" onClick={() => query && void load(query)} disabled={!query}>
                <RefreshCw className="mr-1.5 h-4 w-4" />
                Try again
              </Button>
            </CardContent>
          </Card>
        ) : !data ? (
          range === "custom" && !query ? (
            <Card className={PANEL}>
              <CardContent className={`${BODY} py-10 text-center text-sm text-muted-foreground`}>
                Choose a valid from and to date to see insights.
              </CardContent>
            </Card>
          ) : (
            <LoadingState />
          )
        ) : isEmpty ? (
          <Card className={PANEL}>
            <CardContent className={`${BODY} py-10 text-center`}>
              <p className="font-semibold">No insights for this selection</p>
              <p className="text-sm text-muted-foreground">Try a longer period or clear the filters.</p>
            </CardContent>
          </Card>
        ) : (
          <div className={`flex min-w-0 flex-col gap-3 transition-opacity ${loading ? "opacity-60" : ""}`}>
            <MetricGrid metrics={data.summary || []} />
            {sections.length ? (
              <Tabs value={currentTab} onValueChange={setActiveTab} className="min-w-0 gap-3">
                <div className="-mx-1 overflow-x-auto px-1 pb-1">
                  <TabsList className="w-max min-w-full">
                    {sections.map((s) => (
                      <TabsTrigger key={s.key} value={s.key} className="px-3">
                        {s.title}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </div>
                {sections.map((s) => (
                  <TabsContent key={s.key} value={s.key} className="min-w-0">
                    <SectionView section={s} />
                  </TabsContent>
                ))}
              </Tabs>
            ) : null}
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
