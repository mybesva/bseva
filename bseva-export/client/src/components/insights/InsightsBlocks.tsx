/**
 * Generic renderers for the Super Admin Insights dashboard. Everything is driven by the
 * GET /admin/insights payload (metrics, charts, tables per section) so new backend sections
 * appear without web changes.
 */
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ArrowDownRight, ArrowUpRight, Info, Minus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  formatCompact,
  formatValue,
  groupIN,
  isInverseMetric,
  isNumericFormat,
  type InsightsChart,
  type InsightsMetric,
  type InsightsSection,
  type InsightsTable,
  type MetricFormat,
} from "@/lib/insights";

export const PANEL = "gap-2 py-3.5";
export const HEADER = "px-4";
export const BODY = "px-4";

/** Brand navy + saffron first, then muted complements. */
export const CHART_COLORS = ["#1A2B4A", "#FF7A00", "#5B7DB1", "#F5B971", "#2E8B7A", "#9AA5B8", "#B5523B", "#7A5BA6"];

const TOOLTIP_STYLE = {
  backgroundColor: "var(--popover)",
  color: "var(--popover-foreground)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  fontSize: 12,
};
const TICK = { fill: "currentColor", fontSize: 11 };

export function EmptyText({ text }: { text: string }) {
  return <p className="py-4 text-center text-sm text-muted-foreground">{text}</p>;
}

function ChangeChip({ metric }: { metric: InsightsMetric }) {
  const pct = metric.change_pct;
  if (pct == null || Number.isNaN(pct)) {
    if (metric.previous == null) return null;
    return (
      <p className="mt-1 truncate text-xs text-muted-foreground">
        Previous {formatValue(metric.previous, metric.format)}
      </p>
    );
  }
  const flat = pct === 0;
  const up = pct > 0;
  const neutral = flat || isInverseMetric(metric.key);
  const tone = neutral
    ? "bg-muted text-muted-foreground"
    : up
      ? "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300"
      : "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300";
  const Icon = flat ? Minus : up ? ArrowUpRight : ArrowDownRight;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
      <span className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-medium tabular-nums ${tone}`}>
        <Icon className="h-3 w-3 shrink-0" />
        {up ? "+" : ""}
        {groupIN(pct, 1)}%
      </span>
      <span className="text-muted-foreground">vs previous period</span>
    </div>
  );
}

export function MetricCard({ metric }: { metric: InsightsMetric }) {
  return (
    <Card className={PANEL} data-testid={`metric-${metric.key}`}>
      <CardContent className={BODY}>
        <p className="truncate text-xs text-muted-foreground" title={metric.label}>
          {metric.label}
        </p>
        <p className="truncate text-xl font-bold leading-tight tabular-nums">{formatValue(metric.value, metric.format)}</p>
        <ChangeChip metric={metric} />
      </CardContent>
    </Card>
  );
}

export function MetricGrid({ metrics }: { metrics: InsightsMetric[] }) {
  if (!metrics.length) return null;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {metrics.map((m) => (
        <MetricCard key={m.key} metric={m} />
      ))}
    </div>
  );
}

function seriesFormat(chart: InsightsChart, key: string | number | undefined): MetricFormat {
  return chart.series.find((s) => s.key === key)?.format ?? chart.series[0]?.format ?? "number";
}

function ChartBody({ chart }: { chart: InsightsChart }) {
  if (!chart.data.length || !chart.series.length) return <EmptyText text="No data for this period." />;
  const tooltipFormatter = (value: unknown, _name: unknown, item: { dataKey?: string | number }) =>
    formatValue(value, seriesFormat(chart, item?.dataKey));
  const axisFormat = chart.series[0].format;

  if (chart.type === "pie") {
    const s = chart.series[0];
    return (
      <ResponsiveContainer width="100%" height={260}>
        <PieChart>
          <Pie
            data={chart.data}
            dataKey={s.key}
            nameKey={chart.x_key}
            innerRadius="45%"
            outerRadius="75%"
            paddingAngle={1}
            isAnimationActive={false}
          >
            {chart.data.map((_, i) => (
              <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
            ))}
          </Pie>
          <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v: unknown) => formatValue(v, s.format)} />
          <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
        </PieChart>
      </ResponsiveContainer>
    );
  }

  // Recharts finds axes/grid/tooltip by direct child type, so these go in as an array (not a Fragment).
  const common = [
    <CartesianGrid key="grid" strokeDasharray="3 3" stroke="var(--border)" vertical={false} />,
    <XAxis key="x" dataKey={chart.x_key} tick={TICK} tickLine={false} axisLine={false} minTickGap={12} />,
    <YAxis
      key="y"
      tick={TICK}
      tickLine={false}
      axisLine={false}
      width={56}
      tickFormatter={(v: number) => formatCompact(v, axisFormat)}
    />,
    <Tooltip key="tip" contentStyle={TOOLTIP_STYLE} formatter={tooltipFormatter as any} />,
    chart.series.length > 1 ? <Legend key="legend" iconType="circle" wrapperStyle={{ fontSize: 12 }} /> : null,
  ];

  return (
    <ResponsiveContainer width="100%" height={260}>
      {chart.type === "bar" ? (
        <BarChart data={chart.data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          {common}
          {chart.series.map((s, i) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              fill={CHART_COLORS[i % CHART_COLORS.length]}
              radius={[4, 4, 0, 0]}
              maxBarSize={40}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      ) : (
        <LineChart data={chart.data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          {common}
          {chart.series.map((s, i) => (
            <Line
              key={s.key}
              type="monotone"
              dataKey={s.key}
              name={s.label}
              stroke={CHART_COLORS[i % CHART_COLORS.length]}
              strokeWidth={2}
              dot={chart.data.length <= 31 ? { r: 2.5 } : false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      )}
    </ResponsiveContainer>
  );
}

export function ChartCard({ chart }: { chart: InsightsChart }) {
  return (
    <Card className={`${PANEL} min-w-0`}>
      <CardHeader className={HEADER}>
        <CardTitle className="text-sm font-semibold">{chart.title}</CardTitle>
      </CardHeader>
      <CardContent className={`${BODY} min-w-0 text-muted-foreground`}>
        <ChartBody chart={chart} />
      </CardContent>
    </Card>
  );
}

export function DataTableCard({ table }: { table: InsightsTable }) {
  return (
    <Card className={`${PANEL} min-w-0`}>
      <CardHeader className={HEADER}>
        <CardTitle className="text-sm font-semibold">{table.title}</CardTitle>
      </CardHeader>
      <CardContent className={`${BODY} min-w-0`}>
        {!table.rows.length ? (
          <EmptyText text="No data for this period." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                {table.columns.map((c) => (
                  <TableHead key={c.key} className={isNumericFormat(c.format) ? "text-right" : undefined}>
                    {c.label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {table.rows.map((row, i) => (
                <TableRow key={i}>
                  {table.columns.map((c, ci) => (
                    <TableCell
                      key={c.key}
                      className={
                        isNumericFormat(c.format)
                          ? "text-right tabular-nums whitespace-nowrap"
                          : ci === 0
                            ? "font-medium"
                            : undefined
                      }
                    >
                      {formatValue(row[c.key], c.format)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

export function SectionView({ section }: { section: InsightsSection }) {
  const metrics = section.metrics || [];
  const charts = section.charts || [];
  const tables = section.tables || [];
  const nothing = !metrics.length && !charts.length && !tables.length;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid={`section-${section.key}`}>
      {section.description || section.source === "sample" ? (
        <div className="flex flex-wrap items-center gap-2">
          {section.source === "sample" ? (
            <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
              Sample data
            </Badge>
          ) : null}
          {section.description ? <p className="text-sm text-muted-foreground">{section.description}</p> : null}
        </div>
      ) : null}
      {section.note ? (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          <p className="min-w-0">{section.note}</p>
        </div>
      ) : null}
      <MetricGrid metrics={metrics} />
      {charts.length ? (
        <div className={`grid min-w-0 grid-cols-1 gap-3 ${charts.length > 1 ? "lg:grid-cols-2" : ""}`}>
          {charts.map((c) => (
            <ChartCard key={c.key} chart={c} />
          ))}
        </div>
      ) : null}
      {tables.map((t) => (
        <DataTableCard key={t.key} table={t} />
      ))}
      {nothing ? <EmptyText text="Nothing to show in this section for the selected filters." /> : null}
    </div>
  );
}
