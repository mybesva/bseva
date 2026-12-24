"""The samagri list PDF: what each reader is told, and that no item is lost when it runs over pages."""
import pytest

from app import samagri_pdf as sp


def _item(name, **extra):
    return {"name": name, "quantity": 1.0, "unit": "kg", **extra}


def _view(kit):
    return {
        "samagri_purchased": kit,
        "sections": {"included_bseva": [_item("rice")] if kit else [], "customer_arrange": [_item("Kalasham")]},
    }


def test_headings_follow_the_kit_and_the_reader():
    titles = lambda kit, pujari: [s["title"] for s in sp._sections(_view(kit), {}, for_pujari=pujari)]  # noqa: E731
    assert titles(True, False) == ["B-Seva Samagri Kit", "From Your Home"]
    assert titles(False, False) == ["Recommended Samagri List"]
    # The pujari sees only what they bring, never the customer's own list.
    assert titles(True, True) == ["You Need to Bring With You"]
    assert titles(False, True) == []


def test_the_list_is_in_english():
    rows = sp._rows([_item("పసుపు", item_key="turmeric", notes="పొడి")], {"turmeric": "turmeric powder"})
    assert rows == [{"name": "Turmeric powder", "qty": "1 kg", "note": ""}]


@pytest.mark.parametrize("count", [1, 2, 7, 34, 53, 84, 200])
def test_every_item_is_printed_once_and_pages_do_not_overflow(count):
    rows = [{"name": f"Item {i} " + "long name " * (i % 5), "qty": "1", "note": ""} for i in range(count)]
    extra = [{"name": f"Home {i}", "qty": "", "note": "a note"} for i in range(9)]
    pages = sp.paginate([{"title": "A", "subtitle": "", "rows": rows}, {"title": "B", "subtitle": "", "rows": extra}])
    assert [r["name"] for page in pages for b in page for r in b["rows"]] == [r["name"] for r in rows + extra]
    for number, page in enumerate(pages):
        assert page
        assert sum(sp._block_height(b["rows"]) for b in page) <= (sp.BODY_NEXT if number else sp.BODY_FIRST)


def test_names_are_escaped():
    section = {"title": "A", "subtitle": "", "rows": [{"name": "<b>x</b>", "qty": "", "note": ""}]}
    assert "<b>x</b>" not in sp.render_samagri_html(title="T", sections=[section])


def test_every_page_has_the_letterhead_and_watermark():
    rows = [{"name": f"Item {i}", "qty": "1", "note": ""} for i in range(84)]
    company = {"legal_name": "B-SEVA PRIVATE LIMITED", "address": "Hyderabad", "phone": "", "website": "www.b-seva.com"}
    page = sp.render_samagri_html(title="T", sections=[{"title": "A", "subtitle": "", "rows": rows}], company=company)
    assert page.count('class="page"') == page.count("B-SEVA PRIVATE LIMITED") == page.count("Book, Believe, Bless") >= 2
    assert page.count('class="mark"') == page.count('class="page"')


def test_customer_sees_the_kit_as_one_line_and_other_addons_in_full():
    view = _view(True)
    view["sections"]["included_bseva"].append(_item("Garland", category="ALANKARAM"))
    customer = sp._sections(view, {}, for_pujari=False)
    assert [(s["title"], [r["name"] for r in s["rows"]]) for s in customer] == [
        ("B-Seva Samagri Kit", []), ("Included in Your Booking", ["Garland"]), ("From Your Home", ["Kalasham"])
    ]
    assert [r["name"] for r in sp._sections(view, {}, for_pujari=True)[0]["rows"]] == ["Rice", "Garland"]
    page = sp.render_samagri_html(title="T", sections=customer)
    assert "Your pujari will bring the complete kit" in page and "Rice" not in page
