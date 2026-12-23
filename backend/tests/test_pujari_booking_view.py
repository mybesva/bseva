"""What a pujari sees of a booking: no customer name before the details open, and only the samagri they bring."""
from datetime import date, time, timedelta
from unittest.mock import MagicMock

import pytest

from app import booking_visibility as bv
from app.preparation import pujari_preparation_view

PUJARI = {"id": "pujari-1", "role": "pujari"}


def _booking(**extra):
    return {
        "id": "b1", "status": "confirmed", "pujari_id": "pujari-1", "customer_id": "c1", "mode": "in_person",
        "customer_name": "Pavan Kumar Reddy", "customer_phone": "9000000001", "address": "12, Temple Street, Nallagandla",
        "location_label": "12, Temple Street, Nallagandla", "booking_date": date.today() + timedelta(days=6),
        "start_time": time(12, 30), "payment_status": "paid", **extra,
    }


@pytest.fixture(autouse=True)
def _default_settings(monkeypatch):
    monkeypatch.setattr(bv, "get_setting", lambda db, key, default=None: default)


@pytest.mark.parametrize("role", ["pujari", "head_pujari"])
def test_customer_name_is_hidden_until_the_details_open(monkeypatch, role):
    user = {**PUJARI, "role": role}
    monkeypatch.setattr(bv, "hours_until", lambda *_: 20.5)
    before = bv.booking_for_role(MagicMock(), _booking(), user)
    for key in ("customer_name", "customer_display_name", "customer_phone", "address"):
        assert key not in before
    assert before["location_label"] == "Nallagandla"
    monkeypatch.setattr(bv, "hours_until", lambda *_: 20)
    after = bv.booking_for_role(MagicMock(), _booking(), user)
    assert after["customer_name"] == after["customer_display_name"] == "Pavan R."
    assert after["customer_phone"] and after["address"]


def test_customer_name_shows_once_the_puja_has_started(monkeypatch):
    monkeypatch.setattr(bv, "hours_until", lambda *_: 100)
    assert bv.booking_for_role(MagicMock(), _booking(status="in_progress"), PUJARI)["customer_name"] == "Pavan R."


def test_customer_name_stays_hidden_when_cancelled_before_the_window(monkeypatch):
    monkeypatch.setattr(bv, "hours_until", lambda *_: 100)
    assert "customer_name" not in bv.booking_for_role(MagicMock(), _booking(status="cancelled"), PUJARI)


def test_pujari_gets_only_what_they_bring():
    rice, plate = {"name": "Turmeric"}, {"name": "Plate"}
    view = {
        "verified": True, "samagri_purchased": True, "special_instructions": "Ask your assigned Pujari.", "items": [rice, plate], "customer_arranged": [plate],
        "sections": {"included_bseva": [rice], "customer_arrange": [plate], "home_venue": [plate], "optional": [plate]},
    }
    out = pujari_preparation_view(view)
    assert out["sections"] == {"included_bseva": [rice]}
    assert out["items"] == [rice] and out["customer_arranged"] == [] and out["audience"] == "pujari"
    assert out["special_instructions"] is None
    assert "customer_arrange" in view["sections"]  # the stored view is not changed
    assert pujari_preparation_view(None) is None


def test_support_chat_address_follows_the_same_window(monkeypatch):
    from app.routers import tickets

    snap = {"id": "b1", "booking_status": "confirmed", "booking_date": "2026-12-29", "start_time": "12:30:00",
            "location_label": "12, Temple Street, Nallagandla", "address": "12, Temple Street"}
    monkeypatch.setattr(tickets, "_booking_snapshot", lambda *_: dict(snap))
    monkeypatch.setattr(tickets, "_settlement_for_booking", lambda *_: None)
    monkeypatch.setattr(tickets, "_events", lambda *_a, **_k: [])
    monkeypatch.setattr(tickets, "_chat_summaries", lambda *_a, **_k: {})
    ticket = {"id": "t1", "status": "open", "related_booking_id": "b1", "user_role": "pujari"}
    monkeypatch.setattr(bv, "hours_until", lambda *_: 100)
    assert tickets._serialize(MagicMock(), ticket, PUJARI)["booking"]["location_label"] == "Nallagandla"
    monkeypatch.setattr(bv, "hours_until", lambda *_: 5)
    assert tickets._serialize(MagicMock(), ticket, PUJARI)["booking"]["location_label"] == snap["location_label"]
