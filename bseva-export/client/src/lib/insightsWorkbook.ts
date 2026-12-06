import * as XLSX from "xlsx";
import {
  formatIstDateTime,
  insightsFileBase,
  sheetNumberFormat,
  sheetValue,
  type ColumnFormat,
  type InsightsMetric,
  type InsightsResponse,
} from "@/lib/insights";

type Cell = string | number | null;

/** Rows plus the number format for each numeric cell, so money/percent show properly in Excel. */
class SheetBuilder {
  rows: Cell[][] = [];
  formats: { r: number; c: number; z: string }[] = [];

  add(row: Cell[], cellFormats?: (ColumnFormat | undefined)[]) {
    const r = this.rows.length;
    this.rows.push(row);
    cellFormats?.forEach((format, c) => {
      const z = sheetNumberFormat(format);
      if (z && typeof row[c] === "number") this.formats.push({ r, c, z });
    });
  }

  blank() {
    this.rows.push([]);
  }

  metrics(metrics: InsightsMetric[]) {
    this.add(["Metric", "Value", "Previous", "Change %"]);
    for (const m of metrics) {
      this.add(
        [m.label, sheetValue(m.value, m.format), sheetValue(m.previous, m.format), m.change_pct ?? null],
        [undefined, m.format, m.format, "percent"],
      );
    }
  }

  toSheet() {
    const ws = XLSX.utils.aoa_to_sheet(this.rows);
    for (const { r, c, z } of this.formats) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell) cell.z = z;
    }
    const widths: number[] = [];
    for (const row of this.rows) {
      row.forEach((v, c) => {
        const len = v == null ? 0 : String(typeof v === "number" ? v.toFixed(2) : v).length;
        widths[c] = Math.max(widths[c] ?? 10, Math.min(48, len + 2));
      });
    }
    // Column A carries long titles; keep it readable but not huge.
    ws["!cols"] = widths.map((w, i) => ({ wch: i === 0 ? Math.max(28, Math.min(w, 40)) : w }));
    return ws;
  }
}

/** Excel sheet names: max 31 chars, no []:*?/\ and unique within the workbook. */
function sheetName(title: string, used: Set<string>) {
  const base = (title || "Sheet").replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31) || "Sheet";
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) {
    const tag = ` (${i})`;
    name = `${base.slice(0, 31 - tag.length)}${tag}`;
  }
  used.add(name.toLowerCase());
  return name;
}

function filterSummary(data: InsightsResponse, serviceName?: (id: string) => string | undefined) {
  const f = data.filters || {};
  const bits: string[] = [];
  for (const [key, label] of [
    ["country", "Country"],
    ["state", "State"],
    ["district", "District"],
    ["city", "City"],
    ["pincode", "Pincode"],
  ] as const) {
    if (f[key]) bits.push(`${label}: ${f[key]}`);
  }
  if (f.service_id) bits.push(`Service: ${serviceName?.(String(f.service_id)) || f.service_id}`);
  return bits.length ? bits.join(" · ") : "All locations, all services";
}

export function insightsWorkbookFilename(data: InsightsResponse) {
  return `${insightsFileBase(data.period)}.xlsx`;
}

export function buildInsightsWorkbook(data: InsightsResponse, serviceName?: (id: string) => string | undefined) {
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();

  const summary = new SheetBuilder();
  summary.add(["B-Seva Business Insights"]);
  summary.add(["Period", `${data.period.label} (${data.period.start} to ${data.period.end})`]);
  summary.add(["Compared with", `${data.period.prev_start} to ${data.period.prev_end}`]);
  summary.add(["Filters", filterSummary(data, serviceName)]);
  summary.add(["Generated at", `${formatIstDateTime(data.generated_at)} IST`]);
  summary.blank();
  summary.metrics(data.summary || []);
  XLSX.utils.book_append_sheet(wb, summary.toSheet(), sheetName("Summary", used));

  for (const section of data.sections || []) {
    const sb = new SheetBuilder();
    sb.add([section.title]);
    if (section.description) sb.add([section.description]);
    if (section.source === "sample") sb.add(["Sample data"]);
    if (section.note) sb.add([`Note: ${section.note}`]);
    if (section.metrics?.length) {
      sb.blank();
      sb.metrics(section.metrics);
    }
    for (const table of section.tables || []) {
      sb.blank();
      sb.add([table.title]);
      sb.add(table.columns.map((c) => c.label));
      const formats = table.columns.map((c) => c.format);
      for (const row of table.rows) {
        sb.add(
          table.columns.map((c) => sheetValue(row[c.key], c.format)),
          formats,
        );
      }
      if (!table.rows.length) sb.add(["No data"]);
    }
    for (const chart of section.charts || []) {
      sb.blank();
      sb.add([chart.title]);
      sb.add([chart.x_key === "label" ? "Label" : chart.x_key, ...chart.series.map((s) => s.label)]);
      const formats: (ColumnFormat | undefined)[] = ["text", ...chart.series.map((s) => s.format)];
      for (const point of chart.data) {
        sb.add(
          [
            point[chart.x_key] == null ? null : String(point[chart.x_key]),
            ...chart.series.map((s) => sheetValue(point[s.key], s.format)),
          ],
          formats,
        );
      }
      if (!chart.data.length) sb.add(["No data"]);
    }
    XLSX.utils.book_append_sheet(wb, sb.toSheet(), sheetName(section.title, used));
  }
  return wb;
}

export function downloadInsightsWorkbook(data: InsightsResponse, serviceName?: (id: string) => string | undefined) {
  XLSX.writeFile(buildInsightsWorkbook(data, serviceName), insightsWorkbookFilename(data));
}
