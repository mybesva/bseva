"""Rules every B-Seva PDF depends on: letterhead on later pages, and item columns that fit the page."""
import re

from app.document_brand import document_body_css, wrap_html_document


def test_every_document_carries_the_letterhead_for_later_pages_and_the_watermark():
    page = wrap_html_document(document_title="T", body_html="x", company={"legal_name": "A & B"})
    assert page.count('class="bseva-letterhead"') == 1 and "<b>A &amp; B</b>" in page
    assert 'class="bseva-doc-watermark"' in page


def test_item_table_columns_add_up_to_the_page_width():
    css = document_body_css()
    width = lambda table, col: int(re.search(rf"\.{table} \.{col} {{[^}}]*width: (\d+)%", css).group(1))  # noqa: E731
    plain, gst = "bseva-doc-table", "bseva-doc-table-gst"
    assert sum(width(plain, c) for c in ("num", "desc", "code", "qty", "r", "r")) == 100
    assert sum(width(gst, c) for c in ("num", "desc", "code", "r", "r", "r")) + width(plain, "qty") <= 100
