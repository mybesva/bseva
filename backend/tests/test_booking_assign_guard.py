from datetime import timedelta

import pytest

from app.booking_attention import assign_block_reason, today_ist

TODAY = today_ist()
TOMORROW = TODAY + timedelta(days=1)
YESTERDAY = TODAY - timedelta(days=1)


@pytest.mark.parametrize("status", ["pending", "pending_acceptance", "confirmed"])
def test_live_bookings_can_be_assigned(status):
    assert assign_block_reason(status, False, TOMORROW) is None
    assert assign_block_reason(status, False, TODAY) is None


def test_rejected_booking_only_while_flagged_for_reassignment():
    assert assign_block_reason("rejected", True, TOMORROW) is None
    assert assign_block_reason("rejected", False, TOMORROW) == "This booking is closed"


@pytest.mark.parametrize("status", ["cancelled", "completed", "in_progress", "awaiting_payment", "unknown"])
def test_closed_unpaid_or_running_bookings_cannot_be_assigned(status):
    assert assign_block_reason(status, False, TOMORROW)


def test_unpaid_booking_explains_payment_is_pending():
    assert "payment" in assign_block_reason("awaiting_payment", False, TOMORROW)


def test_past_dated_booking_cannot_be_assigned():
    assert assign_block_reason("pending_acceptance", False, YESTERDAY) == "This puja's date has passed"
