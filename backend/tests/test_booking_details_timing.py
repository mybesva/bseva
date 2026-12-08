"""Details-sharing rules in emails, the pujari booking data and receipts (app.booking_details_notify)."""
from datetime import date, time

import pytest
from fastapi import HTTPException

from app import booking_details_notify as notify
from app.booking_visibility import CUSTOMER_PRICE_KEYS, hide_customer_prices
from app.mail.templates import (
    BookingEmailData,
    PujariBookingEmailData,
    customer_pujari_details_email,
    email_date,
    email_time,
    pujari_assigned_email,
    pujari_booking_details_email,
    pujari_new_assignment_email,
)


def _pujari_data(**kw) -> PujariBookingEmailData:
    base = dict(
        pujari_name="sharama ramu pujari",
        booking_id="b1",
        booking_number="BSV-261201-7746CA3C",
        service_name="Satyanarayana Puja",
        package="standard",
        booking_date=date(2026, 12, 4),
        start_time=time(10, 30),
        duration="2 Hours",
        area="Hyderabad",
        samagri="Customer will arrange",
        dakshina_paise=252000,
    )
    base.update(kw)
    return PujariBookingEmailData(**base)


def test_email_dates_are_day_month_year_and_times_12_hour():
    assert email_date("2026-12-04") == "04-12-2026"
    assert email_date(date(2026, 12, 4)) == "04-12-2026"
    assert email_date("04-12-2026") == "04-12-2026"
    assert email_time("10:30:00") == "10:30 AM"
    assert email_time(time(16, 5)) == "4:05 PM"
    assert email_time("Abhijit muhurtham") == "Abhijit muhurtham"


def test_assignment_email_has_area_and_dakshina_only():
    mail = pujari_new_assignment_email(_pujari_data())
    for text in (mail.text, mail.html):
        assert "Hyderabad" in text and "₹2,520.00" in text and "04-12-2026" in text and "10:30 AM" in text
        for leak in ("Bollaram", "Total", "Payment Status", "Main Puja", "₹3,500", "₹5,295"):
            assert leak not in text
    assert "20 hours before the puja" in mail.text
    assert "Namaste sharama ramu pujari" in mail.text


def test_details_email_has_customer_address_and_directions():
    d = _pujari_data(
        customer_name="Pavan K.",
        address="G9P2+CVR, Bollaram Industrial Area, Hyderabad",
        directions_url="https://www.google.com/maps/dir/?api=1&destination=17.5,78.3",
        special_instructions="Send Samagri",
    )
    mail = pujari_booking_details_email(d)
    assert "Pavan K." in mail.text and "Bollaram" in mail.text and "Send Samagri" in mail.text
    assert "Get Directions" in mail.html and "Total" not in mail.text and "Payment Status" not in mail.text


def test_virtual_details_email_has_join_link_not_address():
    d = _pujari_data(virtual=True, customer_name="Pavan K.", join_url="https://qa.b-seva.com/meet/abc")
    mail = pujari_booking_details_email(d)
    assert "https://qa.b-seva.com/meet/abc" in mail.text and "Join Puja" in mail.html


def test_customer_assignment_email_never_names_the_pujari():
    data = BookingEmailData(customer_name="Pavan", booking_number="BSV-1", service_name="Satyanarayana Puja",
                            booking_date="2026-12-04", start_time="10:30:00", total_paise=529520)
    mail = pujari_assigned_email(data, pujari_name="sharama ramu pujari", recipient="customer")
    assert "sharama" not in mail.text and "sharama" not in mail.html
    assert "04-12-2026" in mail.text and "20 hours before the puja" in mail.text


def test_customer_pujari_email_names_pujari_without_contact_details():
    data = BookingEmailData(customer_name="Pavan", booking_number="BSV-1", service_name="Satyanarayana Puja",
                            booking_date="2026-12-04", start_time="10:30:00")
    mail = customer_pujari_details_email(data, pujari_name="sharama ramu pujari", tracking_minutes=15)
    assert "sharama ramu pujari" in mail.text and "15 minutes before" in mail.text
    assert "@" not in mail.text.split("View booking")[0]


def test_pujari_booking_data_hides_customer_prices_but_keeps_dakshina():
    data = {"base_price_paise": 350000, "platform_fee_paise": 98000, "total_paise": 529520,
            "payment_status": "paid", "gst_amount_paise": 1000, "samagri_charge_paise": 50000}
    hide_customer_prices(data)
    assert data["pujari_payable_paise"] == 252000
    assert data["samagri_charge_paise"] == 50000
    assert not any(k in data for k in CUSTOMER_PRICE_KEYS)


def test_helpers():
    assert notify.dakshina_paise({"pujari_payable_paise": 252000, "base_price_paise": 9}) == 252000
    assert notify.dakshina_paise({"base_price_paise": 350000, "platform_fee_paise": 98000}) == 252000
    assert notify.dakshina_paise({"base_price_paise": 500000, "platform_fee_paise": 0}) == 425000
    assert notify.samagri_label({}) == "Arranged by the customer (they have the full recommended samagri list)"
    assert notify.samagri_label({"samagri_charge_paise": 50000}) == (
        "Samagri Kit: please bring the complete kit as per the samagri list (₹500.00 reimbursed to you)"
    )
    assert notify.short_customer_name("Pavan Kumar Reddy") == "Pavan R."
    assert notify.duration_label(120) == "2 Hours" and notify.duration_label(90) == "1 Hour 30 Minutes"


def test_receipt_is_blocked_for_pujaris():
    from app.routers.lifecycle import _no_receipt_for_pujari

    with pytest.raises(HTTPException):
        _no_receipt_for_pujari({"role": "pujari"})
    _no_receipt_for_pujari({"role": "customer"})


@pytest.mark.parametrize("window_open,expected", [(False, "assignment"), (True, "details")])
def test_assignment_sends_email_1_or_email_2(monkeypatch, window_open, expected):
    sent = []
    booking = {"id": "b1", "pujari_id": "p1", "pujari_email": "p@example.com", "service_id": "s1"}
    monkeypatch.setattr(notify, "load_booking", lambda db, bid: booking)
    monkeypatch.setattr(notify, "details_window_open", lambda db, b: window_open)
    monkeypatch.setattr(notify, "pujari_email_data", lambda db, b, full: ("data", full))
    monkeypatch.setattr(notify, "send_pujari_details", lambda db, b: sent.append("details") or True)
    import app.mail.senders as senders

    monkeypatch.setattr(senders, "send_pujari_new_assignment_email", lambda **kw: sent.append("assignment"))
    assert notify.send_pujari_assignment(object(), "b1") == expected
    assert sent == [expected]


def test_calendar_hides_guest_list():
    import inspect

    from app.meetings import google_meet

    src = inspect.getsource(google_meet)
    assert '"guestsCanSeeOtherGuests": False' in src and '"guestsCanSeeOtherGuests": True' not in src


def test_pujari_emails_link_to_the_pujari_booking_page():
    mail = pujari_new_assignment_email(_pujari_data())
    assert "/pujari/bookings/b1" in mail.text and "/pujari/bookings/b1" in mail.html
