import pytest

from app import booking_slots, platform_config


@pytest.fixture
def saved(monkeypatch):
    values: dict = {}
    monkeypatch.setattr(
        platform_config, "get_setting", lambda db, key, default=None: values.get(key, platform_config._DEFAULTS.get(key, default))
    )
    return values


def test_default_slots(saved):
    assert booking_slots.booking_slot_settings(None) == {"start": "05:00", "end": "20:30", "minutes": 30}


def test_admin_slots(saved):
    saved.update(booking_slot_start="06:00", booking_slot_end="19:00", booking_slot_minutes="60")
    assert booking_slots.booking_slot_settings(None) == {"start": "06:00", "end": "19:00", "minutes": 60}


@pytest.mark.parametrize("bad", [{"booking_slot_start": "21:00"}, {"booking_slot_minutes": 0}, {"booking_slot_end": "soon"}])
def test_unusable_values_fall_back(saved, bad):
    saved.update(bad)
    assert booking_slots.booking_slot_settings(None) == {"start": "05:00", "end": "20:30", "minutes": 30}


def test_check_before_saving(saved):
    check = booking_slots.check_slot_setting
    assert check(None, "booking_slot_minutes", "60") == 60
    assert check(None, "booking_slot_start", "06:30") == "06:30"
    for key, value in (
        ("booking_slot_minutes", "7"),
        ("booking_slot_minutes", None),
        ("booking_slot_start", "21:00"),
        ("booking_slot_end", "04:00"),
        ("booking_slot_end", ""),
    ):
        with pytest.raises(ValueError):
            check(None, key, value)
