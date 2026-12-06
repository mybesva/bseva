"""Super Admin Insights report — official BSeva letterhead HTML, rendered to PDF by app.html_pdf."""
from __future__ import annotations

import html
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

from app.document_brand import NAVY_HEX, ORANGE_HEX, render_document_footer, render_document_header, wrap_html_document
from app.timezones import IST_ZONE

SERIES_COLORS = (NAVY_HEX, ORANGE_HEX, "#0F766E", "#7C3AED", "#B45309", "#475569")
FILTER_LABELS = (("country", "Country"), ("state", "State"), ("district", "District"), ("city", "City"), ("pincode", "Pincode"))


def report_filename(payload: dict[str, Any]) -> str:
    period = payload.get("period") or {}
    return f"B-Seva-Insights-{period.get('start', 'start')}-to-{period.get('end', 'end')}.pdf"


# --------------------------------------------------------------------------------------------
# Number formatting (Indian grouping)
# --------------------------------------------------------------------------------------------
def indian_group(n: int) -> str:
    sign = "-" if n < 0 else ""
    s = str(abs(int(n)))
    if len(s) <= 3:
        return sign + s
    head, tail = s[:-3], s[-3:]
    groups: list[str] = []
    while len(head) > 2:
        groups.insert(0, head[-2:])
        head = head[:-2]
    if head:
        groups.insert(0, head)
    return sign + ",".join(groups) + "," + tail


def format_inr_paise(paise: Any) -> str:
    try:
        p = int(round(float(paise or 0)))
    except (TypeError, ValueError):
        return "—"
    rupees, rem = divmod(abs(p), 100)
    sign = "-" if p < 0 else ""
    out = f"{sign}₹{indian_group(rupees)}"
    return out + (f".{rem:02d}" if rem else "")


def format_value(value: Any, fmt: str) -> str:
    if value is None or value == "":
        return "—"
    if fmt in ("text",):
        return str(value)
    if fmt == "currency_paise":
        return format_inr_paise(value)
    try:
        num = float(value)
    except (TypeError, ValueError):
        return str(value)
    if fmt == "percent":
        return f"{num:.1f}%"
    if fmt == "rating":
        return f"{num:.1f} / 5"
    if num == int(num):
        return indian_group(int(num))
    whole = int(num)
    return f"{indian_group(whole)}.{abs(round((num - whole) * 10)) % 10}"


def _change_html(metric: dict[str, Any]) -> str:
    change = metric.get("change_pct")
    if metric.get("previous") is None:
        return ""
    if change is None:
        return '<div class="ins-change ins-flat">New vs previous period</div>'
    if change > 0:
        cls, arrow = "ins-up", "▲"
    elif change < 0:
        cls, arrow = "ins-down", "▼"
    else:
        cls, arrow = "ins-flat", "■"
    return f'<div class="ins-change {cls}">{arrow} {abs(change):.1f}% vs previous</div>'


def _metric_card(metric: dict[str, Any], *, compact: bool = False) -> str:
    cls = "ins-card ins-card-compact" if compact else "ins-card"
    return (
        f'<div class="{cls}"><div class="ins-card-label">{html.escape(str(metric.get("label") or ""))}</div>'
        f'<div class="ins-card-value">{html.escape(format_value(metric.get("value"), metric.get("format") or "number"))}</div>'
        f"{_change_html(metric)}</div>"
    )


# --------------------------------------------------------------------------------------------
# Charts as inline SVG
# --------------------------------------------------------------------------------------------
def _bar_chart(chart: dict[str, Any]) -> str:
    data = chart.get("data") or []
    series = chart.get("series") or []
    if not data or not series:
        return '<p class="ins-empty">No data for this period.</p>'
    s = series[0]
    key, fmt = s["key"], s.get("format") or "number"
    values = [float(d.get(key) or 0) for d in data]
    top = max(values) or 1.0
    total = sum(values) or 1.0
    is_pie = chart.get("type") == "pie"
    row_h, label_w, bar_w, val_w = 18, 150, 330, 150
    width = label_w + bar_w + val_w
    height = row_h * len(data) + 4
    parts = [f'<svg class="ins-svg" viewBox="0 0 {width} {height}" width="100%" xmlns="http://www.w3.org/2000/svg">']
    for i, (d, v) in enumerate(zip(data, values)):
        y = i * row_h + 2
        w = max(0.0, v / top * bar_w)
        color = SERIES_COLORS[i % len(SERIES_COLORS)] if is_pie else NAVY_HEX
        label = html.escape(str(d.get("label") or ""))[:28]
        value = format_value(v, fmt)
        if is_pie:
            value += f"  ({v * 100 / total:.1f}%)"
        parts.append(
            f'<text x="{label_w - 8}" y="{y + 12}" text-anchor="end" class="ins-svg-label">{label}</text>'
            f'<rect x="{label_w}" y="{y + 3}" width="{bar_w}" height="11" rx="2" fill="#EEF2F7"/>'
            f'<rect x="{label_w}" y="{y + 3}" width="{w:.1f}" height="11" rx="2" fill="{color}"/>'
            f'<text x="{label_w + bar_w + 8}" y="{y + 12}" class="ins-svg-value">{html.escape(value)}</text>'
        )
    parts.append("</svg>")
    return "".join(parts)


def _line_chart(chart: dict[str, Any]) -> str:
    data = chart.get("data") or []
    series = chart.get("series") or []
    if not data or not series:
        return '<p class="ins-empty">No data for this period.</p>'
    width, height = 640, 190
    left, right, top_pad, bottom = 44, 12, 10, 30
    plot_w, plot_h = width - left - right, height - top_pad - bottom
    peak = max((float(d.get(s["key"]) or 0) for d in data for s in series), default=0) or 1.0
    n = len(data)

    def x(i: int) -> float:
        return left + (plot_w * i / (n - 1) if n > 1 else plot_w / 2)

    def y(v: float) -> float:
        return top_pad + plot_h - (v / peak) * plot_h

    parts = [f'<svg class="ins-svg" viewBox="0 0 {width} {height}" width="100%" xmlns="http://www.w3.org/2000/svg">']
    for frac in (0, 0.5, 1):
        gy = top_pad + plot_h - frac * plot_h
        parts.append(
            f'<line x1="{left}" y1="{gy:.1f}" x2="{width - right}" y2="{gy:.1f}" stroke="#E2E8F0" stroke-width="1"/>'
            f'<text x="{left - 6}" y="{gy + 3:.1f}" text-anchor="end" class="ins-svg-axis">'
            f'{html.escape(format_value(round(peak * frac) if peak >= 4 else round(peak * frac, 1), "number"))}</text>'
        )
    ticks = sorted({0, n // 2, n - 1}) if n > 2 else list(range(n))
    for i in ticks:
        parts.append(
            f'<text x="{x(i):.1f}" y="{height - 12}" text-anchor="middle" class="ins-svg-axis">'
            f'{html.escape(str(data[i].get("label") or ""))}</text>'
        )
    for si, s in enumerate(series):
        color = SERIES_COLORS[si % len(SERIES_COLORS)]
        pts = " ".join(f"{x(i):.1f},{y(float(d.get(s['key']) or 0)):.1f}" for i, d in enumerate(data))
        parts.append(f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="2" stroke-linejoin="round"/>')
        if n <= 31:
            for i, d in enumerate(data):
                parts.append(f'<circle cx="{x(i):.1f}" cy="{y(float(d.get(s["key"]) or 0)):.1f}" r="2" fill="{color}"/>')
    parts.append("</svg>")
    legend = "".join(
        f'<span class="ins-legend-item"><span class="ins-swatch" style="background:{SERIES_COLORS[i % len(SERIES_COLORS)]}"></span>'
        f'{html.escape(s.get("label") or s["key"])} '
        f'<strong>{html.escape(format_value(sum(float(d.get(s["key"]) or 0) for d in data), s.get("format") or "number"))}</strong></span>'
        for i, s in enumerate(series)
    )
    return "".join(parts) + f'<div class="ins-legend">{legend} <span class="ins-legend-note">(totals)</span></div>'


def _chart_html(chart: dict[str, Any]) -> str:
    body = _line_chart(chart) if chart.get("type") == "line" else _bar_chart(chart)
    return f'<div class="ins-chart"><div class="ins-block-title">{html.escape(chart.get("title") or "")}</div>{body}</div>'


# --------------------------------------------------------------------------------------------
# Tables
# --------------------------------------------------------------------------------------------
def _table_html(table: dict[str, Any]) -> str:
    cols = table.get("columns") or []
    rows = table.get("rows") or []
    title = f'<div class="ins-block-title">{html.escape(table.get("title") or "")}</div>'
    if not rows:
        return f'<div class="ins-table-wrap">{title}<p class="ins-empty">No data for this period.</p></div>'
    head = "".join(
        f'<th class="{"" if c.get("format") == "text" else "r"}">{html.escape(c.get("label") or c["key"])}</th>' for c in cols
    )
    body_rows = []
    for r in rows:
        cells = "".join(
            f'<td class="{"" if c.get("format") == "text" else "r"}">'
            f'{html.escape(format_value(r.get(c["key"]), c.get("format") or "text"))}</td>'
            for c in cols
        )
        body_rows.append(f"<tr>{cells}</tr>")
    return (
        f'<div class="ins-table-wrap">{title}<table class="ins-table"><thead><tr>{head}</tr></thead>'
        f'<tbody>{"".join(body_rows)}</tbody></table></div>'
    )


# --------------------------------------------------------------------------------------------
# Document
# --------------------------------------------------------------------------------------------
INSIGHTS_CSS = f"""
.ins-title {{ margin: 4px 0 2px; font-size: 20px; font-weight: 700; color: {NAVY_HEX}; letter-spacing: .02em; }}
.ins-subtitle {{ margin: 0 0 4px; font-size: 11px; color: #334155; }}
.ins-filters {{ margin: 0 0 12px; font-size: 9.5px; color: #475569; }}
.ins-filters strong {{ color: {NAVY_HEX}; }}
.ins-grid {{ display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0 4px; }}
.ins-card {{
  box-sizing: border-box; width: calc(25% - 6px); border: 1px solid #d7dde8; border-top: 3px solid {ORANGE_HEX};
  border-radius: 4px; background: #f8fafc; padding: 8px 10px; break-inside: avoid; page-break-inside: avoid;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}}
.ins-card-compact {{ border-top: 1px solid #d7dde8; border-left: 3px solid {NAVY_HEX}; padding: 6px 8px; }}
.ins-card-label {{ font-size: 8.5px; text-transform: uppercase; letter-spacing: .06em; color: #475569; min-height: 11px; }}
.ins-card-value {{ margin-top: 3px; font-size: 15px; font-weight: 700; color: {NAVY_HEX}; white-space: nowrap; }}
.ins-card-compact .ins-card-value {{ font-size: 12.5px; }}
.ins-change {{ margin-top: 2px; font-size: 8px; }}
.ins-up {{ color: #15803d; }} .ins-down {{ color: #b91c1c; }} .ins-flat {{ color: #64748b; }}
.ins-section {{ margin-top: 16px; }}
.ins-section-head {{ border-bottom: 2px solid {ORANGE_HEX}; padding-bottom: 3px; margin-bottom: 4px;
  break-after: avoid; page-break-after: avoid; break-inside: avoid; page-break-inside: avoid; }}
.ins-section-head h2 {{ margin: 0; font-size: 13px; letter-spacing: .1em; text-transform: uppercase; color: {NAVY_HEX}; }}
.ins-desc {{ margin: 2px 0 0; font-size: 9px; color: #475569; }}
.ins-note {{ margin: 6px 0 2px; padding: 5px 8px; font-size: 9px; color: #92400e; background: #fff7ed;
  border: 1px solid #fed7aa; border-radius: 3px; break-inside: avoid; page-break-inside: avoid;
  -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
.ins-block-title {{ font-size: 9.5px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: {ORANGE_HEX}; margin: 0 0 4px;
  break-after: avoid; page-break-after: avoid; }}
.ins-chart {{ margin: 10px 0 4px; break-inside: avoid; page-break-inside: avoid; }}
.ins-svg {{ display: block; max-width: 100%; height: auto; }}
.ins-svg-label {{ font: 9px 'Segoe UI', Helvetica, Arial, sans-serif; fill: #1e293b; }}
.ins-svg-value {{ font: 600 9px 'Segoe UI', Helvetica, Arial, sans-serif; fill: {NAVY_HEX}; }}
.ins-svg-axis {{ font: 8px 'Segoe UI', Helvetica, Arial, sans-serif; fill: #64748b; }}
.ins-legend {{ font-size: 8.5px; color: #334155; margin-top: 2px; }}
.ins-legend-item {{ margin-right: 12px; white-space: nowrap; }}
.ins-legend-note {{ color: #94a3b8; }}
.ins-swatch {{ display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 4px; vertical-align: -1px;
  -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
.ins-table-wrap {{ margin: 10px 0 4px; break-inside: avoid; page-break-inside: avoid; }}
.ins-table {{ width: 100%; border-collapse: collapse; }}
.ins-table th, .ins-table td {{ padding: 4px 6px; font-size: 9px; border-bottom: 1px solid #e2e8f0; text-align: left; vertical-align: top; }}
.ins-table th {{ background: {NAVY_HEX}; color: #fff; font-weight: 600; -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
.ins-table tbody tr:nth-child(even) td {{ background: #f8fafc; -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
.ins-table .r {{ text-align: right; white-space: nowrap; }}
.ins-table thead {{ display: table-header-group; }}
.ins-table tr {{ break-inside: avoid; page-break-inside: avoid; }}
.ins-empty {{ font-size: 9px; color: #94a3b8; margin: 2px 0; }}
"""


def _generated_at_ist(payload: dict[str, Any]) -> str:
    raw = str(payload.get("generated_at") or "")
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        dt = datetime.now(timezone.utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(ZoneInfo(IST_ZONE)).strftime("%d %b %Y, %I:%M %p IST")


def _filters_text(payload: dict[str, Any], service_name: str | None) -> str:
    f = payload.get("filters") or {}
    parts = [f"<strong>{label}:</strong> {html.escape(str(f[k]))}" for k, label in FILTER_LABELS if f.get(k)]
    if f.get("service_id"):
        parts.append(f"<strong>Service:</strong> {html.escape(service_name or str(f['service_id']))}")
    return " · ".join(parts) if parts else "None — all locations and services"


def render_insights_html(
    payload: dict[str, Any],
    *,
    company: dict[str, Any] | None,
    generated_by: str,
    service_name: str | None = None,
) -> str:
    period = payload.get("period") or {}
    generated = _generated_at_ist(payload)
    header = render_document_header(
        company=company,
        document_title="Business Insights",
        meta_rows=[
            ("Period", f"{period.get('start', '')} to {period.get('end', '')}"),
            ("Generated", generated),
            ("Generated by", generated_by),
        ],
    )
    summary = "".join(_metric_card(m) for m in payload.get("summary") or [])
    blocks: list[str] = []
    for s in payload.get("sections") or []:
        metrics = "".join(_metric_card(m, compact=True) for m in s.get("metrics") or [])
        charts = "".join(_chart_html(c) for c in s.get("charts") or [])
        tables = "".join(_table_html(t) for t in s.get("tables") or [])
        desc = f'<p class="ins-desc">{html.escape(s["description"])}</p>' if s.get("description") else ""
        note = f'<div class="ins-note">{html.escape(s["note"])}</div>' if s.get("note") else ""
        blocks.append(
            f'<div class="ins-section"><div class="ins-section-head"><h2>{html.escape(s.get("title") or "")}</h2>{desc}</div>'
            f'{note}<div class="ins-grid">{metrics}</div>{charts}{tables}</div>'
        )
    body = f"""
  {header}
  <h1 class="ins-title">B-Seva Business Insights</h1>
  <p class="ins-subtitle">{html.escape(str(period.get("label") or ""))} · compared with {html.escape(str(period.get("prev_start", "")))} to {html.escape(str(period.get("prev_end", "")))}</p>
  <p class="ins-filters"><strong>Filters:</strong> {_filters_text(payload, service_name)} · <strong>Generated:</strong> {html.escape(generated)} by {html.escape(generated_by)}</p>
  <div class="ins-section-head"><h2>Executive summary</h2></div>
  <div class="ins-grid">{summary}</div>
  {"".join(blocks)}
  {render_document_footer(company, disclaimer="Confidential — prepared for B-Seva Super Admins. Computer-generated report; figures are in Indian Rupees.")}
"""
    return wrap_html_document(
        document_title="Business Insights",
        body_html=body,
        page_title=report_filename(payload).removesuffix(".pdf"),
        company=company,
        extra_css=INSIGHTS_CSS,
    )
