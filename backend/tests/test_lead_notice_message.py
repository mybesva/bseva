"""The server's "too soon" message states the puja's exact notice period, like the apps."""
from app.routers.bookings import lead_notice_message


def test_hours_are_exact_and_pluralised():
    assert lead_notice_message(1) == "This puja must be booked at least 1 hour in advance"
    assert lead_notice_message(2) == "This puja must be booked at least 2 hours in advance"
    assert lead_notice_message(36) == "This puja must be booked at least 36 hours in advance"


def test_whole_days_from_48_hours():
    assert lead_notice_message(48) == "This puja must be booked at least 2 days in advance"
    assert lead_notice_message(72) == "This puja must be booked at least 3 days in advance"
    assert lead_notice_message(60) == "This puja must be booked at least 60 hours in advance"
