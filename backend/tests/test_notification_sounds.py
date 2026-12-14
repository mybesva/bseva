"""Custom notification sounds and the 50 m Pujari Arrived alert."""
from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from app.booking_tracking import maybe_detect_arrival
from app.geo import haversine_km
from app.services import apns_push
from app.services.notification_sounds import ARRIVED, BELL, NEW_BOOKING, sound_for

DEST = (12.9352, 77.6245)


def test_sound_choice():
    assert sound_for({"category": "pujari_arrived"}) is ARRIVED
    assert sound_for({"category": "booking", "sound": "new_booking"}) is NEW_BOOKING
    assert sound_for({"category": "booking"}) is BELL
    assert sound_for({"category": "payment"}) is BELL
    assert sound_for({"sound": "nonsense"}) is BELL
    assert sound_for(None) is BELL


def test_sound_ids_match_the_apps():
    assert (ARRIVED.file, ARRIVED.channel_id, ARRIVED.android_name) == ("bseva_arrived.wav", "bseva_arrival", "bseva_arrived")
    assert (NEW_BOOKING.file, NEW_BOOKING.channel_id) == ("bseva_new_booking.wav", "bseva_new_booking")
    assert (BELL.file, BELL.channel_id) == ("bseva_bell.wav", "bseva_general")


def test_iphone_payload_names_the_sound_file():
    assert apns_push.build_payload("t", "b", {"category": "pujari_arrived"})["aps"]["sound"] == "bseva_arrived.wav"
    assert apns_push.build_payload("t", "b", {"category": "kyc"})["aps"]["sound"] == "bseva_bell.wav"


def test_android_message_uses_the_sound_channel():
    pytest.importorskip("firebase_admin")
    from app.services.firebase_notifications import _build_message

    msg = _build_message("tok", "t", "b", {"category": "pujari_arrived", "link": "/booking/x"})
    assert msg.android.notification.channel_id == "bseva_arrival"
    assert msg.android.notification.sound == "bseva_arrived"
    assert msg.apns.payload.aps.sound == "bseva_arrived.wav"
    plain = _build_message("tok", "t", "b", {"category": "booking"})
    assert plain.android.notification.channel_id == "bseva_general"


def test_send_tags_data_with_sound_for_foreground(monkeypatch):
    from app.services import firebase_notifications as fn

    seen = {}
    monkeypatch.setattr(fn.apns_push, "apns_configured", lambda: True)

    def fake_send(tokens, *, title, body, data):
        seen.update(data)
        return 1, 0, []

    monkeypatch.setattr(fn.apns_push, "send_to_apns_tokens", fake_send)
    fn.send_to_tokens(["a" * 64], title="t", body="b", data={"category": "pujari_arrived"})
    assert seen["sound"] == "arrived"


def _point_north(metres: float) -> tuple[float, float]:
    return DEST[0] + metres / 111_195.0, DEST[1]


def _booking():
    return {"id": "11111111-1111-1111-1111-111111111111", "latitude": DEST[0], "longitude": DEST[1]}


@pytest.mark.parametrize("metres,inside", [(10, True), (45, True), (60, False), (100, False)])
def test_arrival_radius_is_50_m(monkeypatch, metres, inside):
    monkeypatch.setattr("app.booking_tracking.get_setting", lambda db, key, default=None: default)
    db = MagicMock()
    db.execute.return_value = SimpleNamespace(first=lambda: (2,))  # second ping in a row
    lat, lng = _point_north(metres)
    assert abs(haversine_km(lat, lng, *DEST) * 1000 - metres) < 1
    assert maybe_detect_arrival(db, _booking(), lat=lat, lng=lng, accuracy_m=10) is inside
