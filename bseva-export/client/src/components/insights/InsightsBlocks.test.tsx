import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as XLSX from "xlsx";
import { MetricGrid, SectionView } from "./InsightsBlocks";
import { formatIstDateTime, formatValue, type InsightsResponse, type InsightsSection } from "@/lib/insights";
import { buildInsightsWorkbook, insightsWorkbookFilename } from "@/lib/insightsWorkbook";

const section: InsightsSection = {
  key: "website",
  title: "Website",
  description: "Visitors and conversions",
  note: "Analytics is not connected yet; showing sample figures.",
  source: "sample",
  metrics: [
    { key: "visitors", label: "Unique Visitors", value: 123456, previous: 100000, change_pct: 23.5, format: "number" },
    { key: "cancellation_rate", label: "Cancellation Rate", value: 4.2, previous: 3.1, change_pct: 35.5, format: "percent" },
  ],
  charts: [
    {
      key: "traffic",
      title: "Traffic",
      type: "line",
      x_key: "label",
      series: [{ key: "visits", label: "Visits", format: "number" }],
      data: [{ label: "1 Dec", visits: 10 }],
    },
  ],
  tables: [
    {
      key: "top_cities",
      title: "Top Cities",
      columns: [
        { key: "city", label: "City", format: "text" },
        { key: "revenue", label: "Revenue", format: "currency_paise" },
        { key: "rating", label: "Avg Rating", format: "rating" },
      ],
      rows: [{ city: "Hyderabad", revenue: 12345600, rating: 4.62 }],
    },
  ],
};

const response: InsightsResponse = {
  generated_at: "2026-12-06T12:12:00Z",
  cached: true,
  cache_ttl_seconds: 900,
  period: {
    range: "last_30_days",
    start: "2026-11-07",
    end: "2026-12-06",
    prev_start: "2026-10-08",
    prev_end: "2026-11-06",
    label: "Last 30 Days",
  },
  filters: { country: "India", state: null, district: null, city: null, pincode: null, service_id: null },
  summary: [{ key: "revenue", label: "Revenue", value: 12345600, previous: null, change_pct: null, format: "currency_paise" }],
  sections: [section],
};

describe("insights formatting", () => {
  it("formats values per format", () => {
    expect(formatValue(12345600, "currency_paise")).toBe("₹1,23,456");
    expect(formatValue(1250, "currency_paise")).toBe("₹12.50");
    expect(formatValue(123456789, "currency_paise")).toBe("₹12,34,568");
    expect(formatValue(1234567, "number")).toBe("12,34,567");
    expect(formatValue(12.5, "percent")).toBe("12.5%");
    expect(formatValue(4.62, "rating")).toBe("4.6 ★");
    expect(formatValue(null, "number")).toBe("—");
  });

  it("shows last refreshed time in IST", () => {
    expect(formatIstDateTime("2026-12-06T12:12:00Z")).toBe("6 Dec 2026, 5:42 PM");
  });
});

describe("generic insights renderer", () => {
  it("renders section metrics, table headers, note and the sample badge", () => {
    const html = renderToStaticMarkup(<SectionView section={section} />);
    expect(html).toContain("Unique Visitors");
    expect(html).toContain("1,23,456");
    expect(html).toContain("+23.5%");
    expect(html).toContain("Top Cities");
    expect(html).toContain("Avg Rating");
    expect(html).toContain("₹1,23,456");
    expect(html).toContain("4.6 ★");
    expect(html).toContain("Sample data");
    expect(html).toContain("Analytics is not connected yet");
  });

  it("renders summary cards without a change chip when there is no comparison", () => {
    const html = renderToStaticMarkup(<MetricGrid metrics={response.summary} />);
    expect(html).toContain("Revenue");
    expect(html).not.toContain("vs previous period");
  });
});

describe("insights workbook", () => {
  it("builds a Summary sheet plus one sheet per section with rupee values", () => {
    const wb = buildInsightsWorkbook(response);
    expect(wb.SheetNames).toEqual(["Summary", "Website"]);
    expect(insightsWorkbookFilename(response)).toBe("B-Seva-Insights-2026-11-07-to-2026-12-06.xlsx");
    const summary = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets.Summary, { header: 1 });
    expect(summary[0]).toEqual(["B-Seva Business Insights"]);
    expect(summary).toContainEqual(["Revenue", 123456]);
    const website = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets.Website, { header: 1 });
    expect(website).toContainEqual(["City", "Revenue", "Avg Rating"]);
    expect(website).toContainEqual(["Hyderabad", 123456, 4.62]);
    expect(website).toContainEqual(["1 Dec", 10]);
  });
});
