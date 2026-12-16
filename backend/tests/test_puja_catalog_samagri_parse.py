"""The catalogue import's samagri line parser keeps bracketed quantities whole and keeps their units."""
from app.puja_catalog_import import _parse_samagri_blocks, _split_samagri_line


def test_comma_inside_brackets_does_not_split_an_item():
    line = "Coconuts (2 pcs), Flowers (500g), Fruits (5 varieties, 2 each). Havan Samagri (500g), Pure Cow Ghee (500ml)"
    assert _split_samagri_line(line) == [
        "Coconuts (2 pcs)",
        "Flowers (500g)",
        "Fruits (5 varieties, 2 each)",
        "Havan Samagri (500g)",
        "Pure Cow Ghee (500ml)",
    ]


def test_full_stop_inside_a_name_is_kept():
    assert _split_samagri_line("Dry Woods/Samidha (1 kg), St. Basil leaves (10 pcs)") == [
        "Dry Woods/Samidha (1 kg)",
        "St. Basil leaves (10 pcs)",
    ]


def test_quantity_units_are_kept():
    text = (
        "1. Ganapathi Puja\n"
        "Recommended Base Quantity: Turmeric Powder (50g), Rice/Akshata (500g), Pure Cow Ghee (500 ml), "
        "Dry Woods/Samidha (1 kg), Betel Leaves (15 pcs), Matchbox, Fruits (5 varieties, 2 each).\n"
    )
    items = next(iter(_parse_samagri_blocks(text).values()))
    by_name = {it["name"]: it for it in items}
    assert by_name["Turmeric Powder"] == {"name": "Turmeric Powder", "quantity": "50g", "unit": "g"}
    assert by_name["Pure Cow Ghee"]["unit"] == "ml"
    assert by_name["Dry Woods/Samidha"]["unit"] == "kg"
    assert by_name["Betel Leaves"]["unit"] == "pcs"
    assert by_name["Matchbox"] == {"name": "Matchbox", "quantity": "1", "unit": "pc"}
    # Not a simple "number + unit": no unit is guessed.
    assert by_name["Fruits"] == {"name": "Fruits", "quantity": "5 varieties, 2 each", "unit": ""}
    assert not any(it["name"].startswith("2 each") for it in items)
