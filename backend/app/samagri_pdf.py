"""The samagri list as a designed A4 PDF: before booking (the puja's complete list) and for a booking.

Always in English, whatever language the reader uses. Pages are laid out here (fixed A4 blocks) rather than by the
PDF engine, so every page gets the letterhead, the border and "Page 1 of 2", and Chromium and WeasyPrint give the same result.
"""
from __future__ import annotations

import base64
import html
import math
import re
from functools import lru_cache
from typing import Any

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.document_brand import (
    DEFAULT_WEBSITE,
    WATERMARK_OPACITY,
    letterhead_css,
    letterhead_html,
    resolve_document_logo_src,
)
from app.html_pdf import html_document_to_pdf
from app.invoice_docs import company_snapshot
from app.preparation import (
    _SAMAGRI_CATEGORIES_EXCLUDED,
    SECTION_CUSTOMER,
    SECTION_INCLUDED,
    SECTION_OPTIONAL,
    SECTION_PRASADAM,
    SECTION_VENUE,
    build_preparation_view,
    get_booking_preparation,
    load_service_preparation_master,
)

NAVY = "#1A2B4A"
ORANGE = "#D96500"
GOLD = "#C9A050"

# Heights in mm. Each page is filled up to BODY_* before a new one starts.
BODY_FIRST = 178.0
BODY_NEXT = 230.0
SECTION_HEAD = 35.0
NOTE_CARD = 30.0
ROW = 7.6
EXTRA_LINE = 4.4
NAME_CHARS = 30
NOTE_CHARS = 44
QTY_CHARS = 12
MIN_ROWS = 3

# Without the kit the customer arranges the samagri: a recommendation, not a demand.
RECOMMENDED = "Recommended Samagri List"


def samagri_pdf_filename(name: str) -> str:
    safe = re.sub(r"[^A-Za-z0-9.-]+", "-", str(name or "")).strip("-")
    return f"BSeva-Samagri-{safe or 'list'}.pdf"


# ---- what goes in the list ---------------------------------------------------------------------------------------


def _latin(value: Any) -> str:
    """Notes saved in the customer's language are left out of the English list."""
    s = str(value or "").strip()
    return s if s and not re.search(r"[^\u0000-\u024F\u2000-\u20CF]", s) else ""


def _english_names(db: Session, items: list[dict[str, Any]]) -> dict[str, str]:
    """A booking keeps its list in the language it was booked in; the English names come from the catalogue."""
    keys = sorted({str(i["item_key"]) for i in items if i.get("item_key")})
    if not keys:
        return {}
    rows = db.execute(
        text(
            """
            SELECT si.item_key, COALESCE(NULLIF(t.item_name, ''), si.name) AS name
            FROM samagri_items si
            LEFT JOIN samagri_item_translations t ON t.samagri_item_id = si.id AND t.language_code = 'en'
            WHERE si.item_key = ANY(:keys)
            """
        ),
        {"keys": keys},
    ).mappings().all()
    return {str(r["item_key"]): str(r["name"]) for r in rows}


def _quantity(item: dict[str, Any]) -> str:
    if item.get("quantity_text"):
        return str(item["quantity_text"])
    qty = item.get("quantity")
    if qty is None:
        return ""
    q = float(qty)
    return f"{int(q) if q == int(q) else q} {item.get('unit') or ''}".strip()


def _capital(name: str) -> str:
    return name[:1].upper() + name[1:]


def _rows(items: list[dict[str, Any]], names: dict[str, str]) -> list[dict[str, str]]:
    return [
        {
            "name": _capital(names.get(str(i.get("item_key"))) or str(i.get("name") or "Item")),
            "qty": _quantity(i),
            "note": _latin(i.get("notes")),
        }
        for i in items
    ]


def _sections(view: dict[str, Any], names: dict[str, str], *, for_pujari: bool) -> list[dict[str, Any]]:
    secs = view.get("sections") or {}
    kit = bool(view.get("samagri_purchased"))
    if for_pujari:
        # Only what the pujari brings: the customer's own list is not theirs to arrange.
        rows = _rows(secs.get(SECTION_INCLUDED) or [], names)
        subtitle = "The customer chose the B-Seva Samagri Kit" if kit else "Included in this booking"
        return [{"title": "You Need to Bring With You", "subtitle": subtitle, "rows": rows}] if rows else []
    included = ("Included in Your Booking", "Your pujari brings these for the puja")
    own = ("From Your Home", "Keep these ready before the pujari arrives") if kit else (
        RECOMMENDED, "We recommend keeping these ready before the pujari arrives")
    layout = (
        (SECTION_INCLUDED, included),
        (SECTION_CUSTOMER, own),
        (SECTION_PRASADAM, ("Prasadam", "Prepare these for the offering")),
        (SECTION_VENUE, ("Puja Place", "Arrange these where the puja will be done")),
        (SECTION_OPTIONAL, ("Optional Items", "Good to have, not compulsory")),
    )
    out: list[dict[str, Any]] = []
    if kit:
        # The customer has nothing to do for the kit, so it is one line, as on the booking page. Other add-ons stay listed.
        out.append({"title": "B-Seva Samagri Kit", "subtitle": "Your pujari will bring the complete kit", "rows": []})
        secs = {**secs, SECTION_INCLUDED: [
            i for i in secs.get(SECTION_INCLUDED) or []
            if str(i.get("category") or "PUJA_SAMAGRI").upper() in _SAMAGRI_CATEGORIES_EXCLUDED
        ]}
    return out + [
        {"title": title, "subtitle": subtitle, "rows": _rows(secs[key], names)}
        for key, (title, subtitle) in layout
        if secs.get(key)
    ]


# ---- pages -------------------------------------------------------------------------------------------------------


def _row_height(row: dict[str, str]) -> float:
    lines = math.ceil(len(row["name"]) / NAME_CHARS) + (math.ceil(len(row["note"]) / NOTE_CHARS) if row["note"] else 0)
    lines = max(lines, math.ceil(len(row["qty"]) / QTY_CHARS))
    return ROW + EXTRA_LINE * max(0, lines - 1)


def _block_height(rows: list[dict[str, str]]) -> float:
    half = math.ceil(len(rows) / 2)
    pairs = (rows[i: i + 1] + rows[i + half: i + half + 1] for i in range(half))
    return SECTION_HEAD + sum(max(_row_height(r) for r in pair) for pair in pairs)


def paginate(sections: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """Pages of section blocks. A section that does not fit goes on under a "(continued)" heading."""
    pages: list[list[dict[str, Any]]] = [[]]
    left = BODY_FIRST
    for section in sections:
        rows, start = section["rows"], 0
        if not rows:
            pages[-1].append(section)
            left -= NOTE_CARD
        while start < len(rows):
            rest = rows[start:]
            count = len(rest)
            while count and _block_height(rest[:count]) > left:
                count -= 1
            if pages[-1] and count < min(len(rest), MIN_ROWS * 2):
                pages.append([])
                left = BODY_NEXT
                continue
            count = max(count, 1)
            pages[-1].append({**section, "rows": rest[:count], "first": start + 1, "total": len(rows)})
            left -= _block_height(rest[:count])
            start += count
    return pages


# ---- HTML --------------------------------------------------------------------------------------------------------


def _esc(value: Any) -> str:
    return html.escape(str(value or ""))


def _ribbon() -> str:
    """A ribbon with folded ends, drawn as a picture so both PDF engines show it the same."""
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 116 14" width="116mm" height="14mm">'
        '<path d="M0 3H12V14H0L4 8.5Z" fill="#0F1B31"/><path d="M116 3H104V14H116L112 8.5Z" fill="#0F1B31"/>'
        f'<rect x="8.2" y="0.2" width="99.6" height="11.2" fill="{NAVY}" stroke="{GOLD}" stroke-width="0.35"/>'
        f'<rect x="9.3" y="1.3" width="97.4" height="9" fill="none" stroke="{GOLD}" stroke-width="0.15"/></svg>'
    )
    return "data:image/svg+xml;base64," + base64.b64encode(svg.encode()).decode("ascii")


def _css() -> str:
    serif = "'Noto Serif', Georgia, 'Times New Roman', serif"
    sans = "'Noto Sans', 'Helvetica Neue', Arial, sans-serif"
    return f"""
@page {{ size: 210mm 297mm; margin: 0; }}
* {{ box-sizing: border-box; }}
html, body {{ margin: 0; padding: 0; }}
body {{ font-family: {sans}; color: #2B2420; -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
.page {{ position: relative; width: 210mm; height: 297mm; overflow: hidden; background: #FEF9EE; page-break-after: always; }}
.page:last-child {{ page-break-after: auto; }}
.b1 {{ position: absolute; top: 4mm; left: 4mm; width: 202mm; height: 289mm; border: 0.5mm solid {GOLD}; border-radius: 2.5mm; }}
.b2 {{ position: absolute; top: 5.6mm; left: 5.6mm; width: 198.8mm; height: 285.8mm; border: 0.2mm solid {GOLD}; border-radius: 1.6mm; }}
.dot {{ position: absolute; width: 2mm; height: 2mm; background: {GOLD}; transform: rotate(45deg); }}
.mark {{ position: absolute; top: 100mm; left: 50mm; width: 110mm; text-align: center; opacity: {WATERMARK_OPACITY}; }}
.mark img {{ width: 110mm; }}
.bseva-letterhead {{ position: absolute; top: 10mm; left: 13mm; }}
.body {{ position: absolute; top: 37mm; left: 11mm; width: 188mm; }}
.head {{ text-align: center; }}
.title {{ font-family: {serif}; font-weight: 700; color: {NAVY}; line-height: 1.15; margin: 0 0 3.5mm; }}
.ribbon {{ position: relative; width: 116mm; height: 14mm; margin: 0 auto; }}
.ribbon img {{ position: absolute; top: 0; left: 0; width: 116mm; height: 14mm; }}
.ribbon div {{ position: absolute; top: 0; left: 0; width: 116mm; line-height: 11.4mm; color: #FFF6E3; font-family: {serif};
  font-size: 13pt; font-weight: 700; letter-spacing: 0.8mm; text-align: center; }}
.tag {{ font-family: {serif}; font-style: italic; font-size: 10.5pt; color: {ORANGE}; margin-top: 1.5mm; }}
.meta {{ font-size: 9pt; color: #5C5048; margin-top: 1.5mm; }}
.rule {{ width: 110mm; margin: 3mm auto 4mm; border-top: 0.3mm solid {GOLD}; }}
.card {{ border: 0.3mm solid #EAD7AE; border-radius: 3mm; background: #FFFCF4; padding: 2.6mm; margin-bottom: 5mm; }}
.bar {{ display: table; width: 100%; background: {NAVY}; border-radius: 2mm; color: #FFF6E3; padding: 2.6mm 4mm; border-bottom: 0.8mm solid #FF7A00; }}
.bar > div {{ display: table-cell; vertical-align: middle; }}
.bar .t {{ font-family: {serif}; font-size: 14pt; font-weight: 700; }}
.bar .t small {{ font-size: 9.5pt; font-weight: 400; }}
.bar .n {{ text-align: right; }}
.bar .n span {{ border: 0.3mm solid #E9CF97; border-radius: 4mm; padding: 1mm 3.6mm; font-size: 9pt; font-weight: 700; white-space: nowrap; }}
.sub {{ font-family: {serif}; font-style: italic; font-size: 9pt; color: {ORANGE}; margin: 2mm 1mm 2mm; }}
.kit {{ font-size: 11pt; margin: 2.5mm 1mm 1mm; }}
table.items {{ width: 100%; border-collapse: collapse; table-layout: fixed; }}
table.items th {{ background: #F5E6C8; color: #7A5A1E; font-size: 7.5pt; letter-spacing: 0.4mm; text-transform: uppercase; padding: 1.6mm 2mm; text-align: left; }}
table.items td {{ font-size: 9.5pt; line-height: 4.4mm; padding: 1.5mm 2mm; vertical-align: top; border-bottom: 0.2mm solid #F0E2C4; }}
table.items tr.alt td {{ background: #FBF3E3; }}
table.items .no {{ width: 9mm; text-align: right; color: #B07A1E; font-weight: 700; padding-right: 0; }}
table.items .q {{ width: 25mm; text-align: right; font-weight: 700; }}
table.items .gap, table.items tr.alt .gap {{ width: 4mm; background: #FFFCF4; border: 0; padding: 0; }}
table.items .note {{ display: block; font-size: 8pt; color: #7A6A5C; }}
.foot {{ position: absolute; bottom: 9mm; left: 11mm; width: 188mm; text-align: center; font-size: 8pt; color: #7A6A5C; }}
.foot .rule {{ margin: 0 auto 2mm; width: 85mm; }}
.foot b {{ font-family: {serif}; color: {NAVY}; font-size: 9.5pt; }}
.foot .p {{ position: absolute; right: 2mm; bottom: 0; }}
"""


def _item_cells(rows: list[dict[str, str]], index: int, first: int) -> str:
    if index >= len(rows):
        return '<td class="no"></td><td></td><td class="q"></td>'
    row = rows[index]
    note = f'<span class="note">{_esc(row["note"])}</span>' if row["note"] else ""
    return f'<td class="no">{first + index}.</td><td>{_esc(row["name"])}{note}</td><td class="q">{_esc(row["qty"])}</td>'


def _block_html(block: dict[str, Any]) -> str:
    if not block["rows"]:
        return f"""<div class="card">
<div class="bar"><div class="t">{_esc(block["title"])}</div><div class="n"><span>Included</span></div></div>
<div class="sub kit">{_esc(block["subtitle"])}</div>
</div>"""
    rows, first, total = block["rows"], block["first"], block["total"]
    half = math.ceil(len(rows) / 2)
    head = '<th class="no"></th><th>Item</th><th class="q">Quantity</th>'
    body = "".join(
        f'<tr class="{"alt" if i % 2 else ""}">{_item_cells(rows, i, first)}<td class="gap"></td>'
        f"{_item_cells(rows, i + half, first)}</tr>"
        for i in range(half)
    )
    more = " <small>(continued)</small>" if first > 1 else ""
    return f"""<div class="card">
<div class="bar"><div class="t">{_esc(block["title"])}{more}</div><div class="n"><span>{total} {"Item" if total == 1 else "Items"}</span></div></div>
<div class="sub">{_esc(block["subtitle"])}</div>
<table class="items"><thead><tr>{head}<th class="gap"></th>{head}</tr></thead><tbody>{body}</tbody></table>
</div>"""


def render_samagri_html(
    *, title: str, sections: list[dict[str, Any]], meta: str = "", company: dict[str, str] | None = None
) -> str:
    pages = paginate(sections)
    dots = "".join(
        f'<div class="dot" style="{v}:8mm;{h}:8mm"></div>' for v in ("top", "bottom") for h in ("left", "right")
    )
    size = 27 if len(title) <= 28 else 21 if len(title) <= 44 else 16
    header = f"""<div class="head">
<div class="title" style="font-size:{size}pt">{_esc(title)}</div>
<div class="ribbon"><img src="{_ribbon()}" alt=""><div>PUJA SAMAGRI LIST</div></div>
<div class="tag">For a Blessed Puja</div>
{f'<div class="meta">{_esc(meta)}</div>' if meta else ""}<div class="rule"></div></div>"""
    letterhead = letterhead_html(company)
    # Drawn over the list, very faint: the rows have their own background and would hide it from behind.
    watermark = f'<div class="mark"><img src="{resolve_document_logo_src(company)}" alt=""></div>'
    website = (company or {}).get("website") or DEFAULT_WEBSITE
    out = []
    for number, blocks in enumerate(pages, 1):
        out.append(
            f'<div class="page"><div class="b1"></div><div class="b2"></div>{dots}{letterhead}'
            f'<div class="body">{header if number == 1 else ""}{"".join(_block_html(b) for b in blocks)}</div>'
            f'<div class="foot"><div class="rule"></div><b>Book your puja at {_esc(website)}</b>'
            f'<div class="p">Page {number} of {len(pages)}</div></div>{watermark}</div>'
        )
    return (
        f'<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>{_esc(title)} - Samagri List</title>'
        f"<style>{letterhead_css()}{_css()}</style></head><body>{''.join(out)}</body></html>"
    )


@lru_cache(maxsize=64)
def _pdf(document: str) -> bytes:
    """The same list is asked for again and again (one per puja), and drawing it is slow."""
    return html_document_to_pdf(document)


# ---- entry points ------------------------------------------------------------------------------------------------


def service_samagri_pdf(db: Session, service_id: str) -> tuple[str, bytes] | None:
    """Before booking: everything the puja needs. None when the puja has no checked list to give out."""
    master = load_service_preparation_master(db, service_id, "en")
    if not master.get("ok") or not master.get("verified") or not master.get("items"):
        return None
    view = build_preparation_view(master, samagri_purchased=False, lang="en")
    sections = _sections(view, {}, for_pujari=False)
    service = master["service"]
    document = render_samagri_html(title=str(service["name"]), sections=sections, company=company_snapshot(db))
    return samagri_pdf_filename(service["slug"]), _pdf(document)


def booking_samagri_pdf(db: Session, booking: dict[str, Any], *, for_pujari: bool) -> tuple[str, bytes] | None:
    """For a booking: what the pujari brings and, for the customer, what they keep ready, as fixed when booked."""
    view = get_booking_preparation(db, str(booking["id"]))
    if not view.get("verified"):
        return None
    items = [i for group in (view.get("sections") or {}).values() for i in group or []]
    sections = _sections(view, _english_names(db, items), for_pujari=for_pujari)
    if not sections:
        return None
    name = db.execute(
        text("SELECT name FROM services WHERE id = CAST(:id AS uuid)"), {"id": str(booking["service_id"])}
    ).scalar()
    number = str(booking.get("booking_number") or "")
    day = booking.get("booking_date")
    meta = " · ".join(p for p in (f"Booking {number}" if number else "", day.strftime("%d-%m-%Y") if day else "") if p)
    document = render_samagri_html(title=str(name or "Puja"), sections=sections, meta=meta, company=company_snapshot(db))
    return samagri_pdf_filename(number or str(booking["id"])), _pdf(document)
