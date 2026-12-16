"""Past bookings: no live actions once the puja's time is over, the "Date passed" customer view, the cancel split
and the refund re-check job. Database-backed flows are in tests/payments_pg_checks.py."""
from __future__ import annotations

from datetime import datetime, time, timedelta
from unittest.mock import MagicMock
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException

from app.booking_attention import is_past_open_booking, puja_day_over, start_has_passed, today_ist
from app.domain import cancel_policy

IST = ZoneInfo("Asia/Kolkata")
YESTERDAY = today_ist() - timedelta(days=1)
TOMORROW = today_ist() + timedelta(days=1)


def _db_returning(row):
    db = MagicMock()
    db.execute.return_value.mappings.return_value.first.return_value = row
    return db


# ---------------------------------------------------------------- C4: cancel split


def test_cancel_split_keeps_every_paisa():
    from app.routers.bookings import _cancel_fee_and_refund

    # QA: ₹7,332.85 cancelled more than 48h ahead (10% fee) showed ₹733.28 + ₹6,599.56 = ₹7,332.84.
    fee, refund = _cancel_fee_and_refund(None, {}, cancel_policy(72), "customer", 733285, True)
    assert (fee, refund) == (73328, 659957)
    for total in (1, 5, 99, 101, 12345, 733285, 999999):
        for hours in (72, 30, 2):
            fee, refund = _cancel_fee_and_refund(None, {}, cancel_policy(hours), "customer", total, True)
            assert fee >= 0 and refund >= 0 and fee + refund == total, (total, hours, fee, refund)
    assert _cancel_fee_and_refund(None, {}, cancel_policy(72), "customer", 733285, False) == (0, 0)


# ---------------------------------------------------------------- shared rules (twins of the admin queues)


def test_past_open_booking_is_the_date_passed_and_not_completed_queues():
    assert is_past_open_booking("pending_acceptance", None, False, YESTERDAY)
    assert is_past_open_booking("pending", None, False, YESTERDAY.isoformat())  # API rows carry ISO strings
    assert is_past_open_booking("confirmed", None, False, YESTERDAY)  # date_passed: nobody assigned
    assert is_past_open_booking("confirmed", "pujari-1", False, YESTERDAY)  # not_completed: never started
    assert is_past_open_booking("rejected", None, True, YESTERDAY)
    assert not is_past_open_booking("rejected", None, False, YESTERDAY)
    for closed in ("in_progress", "completed", "cancelled", "awaiting_payment"):
        assert not is_past_open_booking(closed, "pujari-1", False, YESTERDAY)
    assert not is_past_open_booking("confirmed", "pujari-1", False, today_ist())
    assert not is_past_open_booking("pending_acceptance", None, False, TOMORROW)


def test_start_and_day_use_india_time():
    now = datetime.now(IST)
    past, future = now - timedelta(minutes=5), now + timedelta(minutes=5)
    assert start_has_passed(past.date(), past.time())
    assert not start_has_passed(future.date(), future.time())
    assert start_has_passed(past.date().isoformat(), past.strftime("%H:%M:%S"))
    assert not start_has_passed(None, time(10, 0))
    assert puja_day_over(YESTERDAY) and not puja_day_over(today_ist()) and not puja_day_over(None)


# ---------------------------------------------------------------- pujari: accept / reject / start code


def _offer(**extra):
    return {
        "id": "11111111-1111-1111-1111-111111111111",
        "status": "pending_acceptance",
        "payment_status": "paid",
        "pujari_id": None,
        "customer_id": "customer-1",
        "booking_date": YESTERDAY,
        "start_time": time(10, 0),
        **extra,
    }


@pytest.mark.parametrize("action", ["accept", "reject"])
def test_pujari_cannot_answer_a_request_after_its_start_time(monkeypatch, action):
    from app import booking_access
    from app.routers import lifecycle
    from app.schemas import BookingRejectIn

    booking = _offer()
    monkeypatch.setattr(booking_access, "prepare_pujari_booking_action", lambda db, ref, user: (booking, booking["id"]))
    db = MagicMock()
    user = {"id": "pujari-1", "role": "pujari"}
    with pytest.raises(HTTPException) as err:
        if action == "accept":
            lifecycle.accept_booking(booking["id"], lifecycle.AcceptIn(), user=user, db=db)
        else:
            lifecycle.reject_booking(booking["id"], BookingRejectIn(), user=user, db=db)
    assert err.value.status_code == 400 and "start time has passed" in err.value.detail
    db.execute.assert_not_called()
    db.commit.assert_not_called()


@pytest.mark.parametrize("action", ["request", "verify"])
def test_start_code_is_closed_after_the_puja_day(monkeypatch, action):
    from app import puja_otp
    from app.routers import lifecycle

    booking = _offer(status="confirmed", pujari_id="pujari-1")
    monkeypatch.setattr(lifecycle, "ensure_booking_access", lambda *a, **k: None)
    monkeypatch.setattr(puja_otp, "verify_puja_otp", lambda *a, **k: pytest.fail("the code must not be checked"))
    monkeypatch.setattr(puja_otp, "issue_puja_otp", lambda *a, **k: pytest.fail("no code may be sent"))
    db = _db_returning(booking)
    user = {"id": "pujari-1", "role": "pujari"}
    with pytest.raises(HTTPException) as err:
        if action == "request":
            lifecycle.request_start_otp(booking["id"], user=user, db=db)
        else:
            lifecycle.verify_start_otp(booking["id"], lifecycle.StartOtpVerifyIn(code="123456"), user=user, db=db)
    assert err.value.status_code == 400 and "date has passed" in err.value.detail


def test_start_code_typed_days_early_says_it_is_too_early(monkeypatch):
    """QA 1.0.4: 8 days ahead the app offered "Start with OTP", and any code got "Invalid or expired OTP"."""
    from app import puja_otp
    from app.routers import lifecycle

    booking = _offer(status="confirmed", pujari_id="pujari-1", booking_date=today_ist() + timedelta(days=8))
    monkeypatch.setattr(puja_otp, "otp_window_minutes", lambda db: 15)
    monkeypatch.setattr(puja_otp, "verify_puja_otp", lambda *a, **k: pytest.fail("no wrong-code attempt may be counted"))
    db = _db_returning(booking)
    user = {"id": "pujari-1", "role": "pujari"}
    with pytest.raises(HTTPException) as err:
        lifecycle.verify_start_otp(booking["id"], lifecycle.StartOtpVerifyIn(code="123456"), user=user, db=db)
    assert err.value.status_code == 400
    assert err.value.detail == (
        "It is too early to start this puja: the customer gets the start code 15 minutes before the puja starts."
    )
    db.commit.assert_not_called()


def test_start_code_inside_the_window_is_checked(monkeypatch):
    from app import puja_otp
    from app.routers import lifecycle

    soon = datetime.now(IST) + timedelta(minutes=10)
    booking = _offer(
        status="confirmed",
        pujari_id="pujari-1",
        booking_date=soon.date(),
        start_time=soon.time().replace(microsecond=0),
    )
    monkeypatch.setattr(puja_otp, "otp_window_minutes", lambda db: 15)

    def wrong_code(*_a, **_k):
        raise puja_otp.PujaOtpError("Invalid or expired OTP")

    monkeypatch.setattr(puja_otp, "verify_puja_otp", wrong_code)
    db = _db_returning(booking)
    user = {"id": "pujari-1", "role": "pujari"}
    with pytest.raises(HTTPException) as err:
        lifecycle.verify_start_otp(booking["id"], lifecycle.StartOtpVerifyIn(code="123456"), user=user, db=db)
    assert err.value.status_code == 400 and err.value.detail == "Invalid or expired OTP"


# ---------------------------------------------------------------- customer: cancel / reschedule


@pytest.mark.parametrize("endpoint", ["cancel", "preview"])
def test_customer_cannot_cancel_after_the_start_time(monkeypatch, endpoint):
    from app.routers import bookings

    started = datetime.now(IST) - timedelta(minutes=30)
    booking = _offer(status="confirmed", booking_date=started.date(), start_time=started.time())
    monkeypatch.setattr(bookings, "ensure_booking_access", lambda *a, **k: None)
    db = _db_returning(booking)
    user = {"id": "customer-1", "role": "customer"}
    with pytest.raises(HTTPException) as err:
        if endpoint == "cancel":
            bookings.cancel_booking(booking["id"], reason="Plans changed for family", user=user, db=db)
        else:
            bookings.cancel_preview(booking["id"], user=user, db=db)
    assert err.value.status_code == 400 and "support" in err.value.detail
    db.commit.assert_not_called()


def test_only_admins_cancel_past_bookings():
    from app.routers.bookings import _cancel_closed_reason

    past = _offer(status="confirmed", pujari_id="pujari-1")
    soon = _offer(status="confirmed", pujari_id="pujari-1", booking_date=TOMORROW)
    for role in ("admin", "super_admin"):
        assert _cancel_closed_reason({"role": role}, past, "customer") is None
    assert _cancel_closed_reason({"role": "customer"}, past, "customer")
    assert _cancel_closed_reason({"role": "customer"}, soon, "customer") is None
    # A pujari may still drop out on the puja day (charged as a no-show), not once the day is over.
    assert _cancel_closed_reason({"role": "pujari"}, past, "pujari")
    assert _cancel_closed_reason({"role": "pujari"}, _offer(booking_date=today_ist()), "pujari") is None


def test_reschedule_closes_at_the_start_time_with_a_support_message():
    from datetime import timezone

    from app import booking_reschedule as br

    now = datetime.now(timezone.utc)
    rules = {
        "enabled": True, "cutoff_hours": 0.0, "fee_enabled": False, "first_fee_paise": 0, "subsequent_fee_paise": 0,
        "performance_rule_enabled": False, "performance_min_rating": 4.0, "performance_fee_paise": 0,
    }
    booking = {"status": "confirmed", "payment_status": "paid", "start_at_utc": now - timedelta(minutes=1)}
    code, message = br.blocked_reason(booking, rules, now)
    assert code == "RESCHEDULE_START_PASSED" and "support" in message
    assert br.blocked_reason({**booking, "start_at_utc": now + timedelta(hours=1)}, rules, now) is None


# ---------------------------------------------------------------- customer view


def test_customer_sees_date_passed_for_an_open_booking_whose_day_is_over(monkeypatch):
    from app import booking_visibility as bv

    monkeypatch.setattr(bv, "get_setting", lambda db, key, default=None: default)
    user = {"id": "customer-1", "role": "customer"}
    out = bv.booking_for_role(MagicMock(), _offer(mode="virtual"), user)
    assert out["customer_display_status"] == "date_passed"
    assert "pujari_reveal_note" not in out and "meeting_reveal_note" not in out
    started = bv.booking_for_role(MagicMock(), _offer(status="in_progress", pujari_id="pujari-1"), user)
    assert started["customer_display_status"] == "in_progress"
    ahead = bv.booking_for_role(MagicMock(), _offer(booking_date=TOMORROW), user)
    assert ahead["customer_display_status"] == "confirmed" and ahead["pujari_reveal_note"]


# ---------------------------------------------------------------- offers


def test_no_offers_are_sent_once_the_start_time_has_passed(monkeypatch):
    from app import booking_offers as bo

    monkeypatch.setattr(bo, "ensure_offers_table", lambda db: None)
    monkeypatch.setattr(bo, "eligible_pujaris_for_booking", lambda *a, **k: pytest.fail("no pujari may be invited"))
    row = {**_offer(status="pending"), "latitude": 12.97, "longitude": 77.64, "required_level": 1, "end_time": time(11, 0)}
    assert bo.create_offers_for_booking(_db_returning(row), row["id"]) == []


# ---------------------------------------------------------------- C3: refunds


def test_open_refunds_have_their_own_worker_job():
    from app import worker

    interval, job = worker.JOBS["refunds"]
    assert 0 < interval <= 600 and callable(job)


def test_refund_recheck_backs_off_with_age():
    from app.payments.service import REFUND_RECHECK_SECONDS_SQL

    for fragment in ("3600", "21600", "86400", "60 * GREATEST(1, attempts)"):
        assert fragment in REFUND_RECHECK_SECONDS_SQL


def test_cashfree_failed_refund_settles_as_failed():
    from app.payments.providers import CashfreeProvider

    provider = CashfreeProvider()
    assert provider._refund({"refund_status": "FAILED"}, "r1").status == "failed"
    assert provider._refund({"refund_status": "PENDING"}, "r1").status == "processing"
    assert provider._refund({"refund_status": "SOMETHING_NEW"}, "r1").status == "processing"
