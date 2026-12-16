"""The printable booking receipt shows the puja length the booking was made with, not the service's current setting."""
from datetime import time

from app.booking_receipt_docs import _with_booking_duration


def test_duration_comes_from_the_bookings_own_start_and_end():
    # Booked when the puja took 2 hours; the service now says 90 minutes.
    assert _with_booking_duration({"start_time": time(10, 0), "end_time": time(12, 0), "duration_minutes": 90})[
        "duration_minutes"
    ] == 120


def test_text_times_and_overnight_pujas():
    assert _with_booking_duration({"start_time": "10:00:00", "end_time": "11:30:00"})["duration_minutes"] == 90
    assert _with_booking_duration({"start_time": time(23, 30), "end_time": time(0, 45)})["duration_minutes"] == 75


def test_falls_back_to_the_service_duration_without_an_end_time():
    assert _with_booking_duration({"start_time": time(10, 0), "end_time": None, "duration_minutes": 90})[
        "duration_minutes"
    ] == 90
