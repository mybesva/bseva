"""Admin booking queues: every live puja booking belongs to exactly one queue (unpaid ones are in none)."""
from datetime import date, datetime, time
from zoneinfo import ZoneInfo

from sqlalchemy import text
from sqlalchemy.orm import Session

_TODAY = "(NOW() AT TIME ZONE 'Asia/Kolkata')::date"
_IS_PUJA = "COALESCE(b.booking_kind, 'puja') = 'puja'"
_UNRESOLVED = """(
  b.status IN ('pending', 'pending_acceptance')
  OR (b.status = 'confirmed' AND b.pujari_id IS NULL)
  OR (b.status = 'rejected' AND COALESCE(b.needs_reassignment, FALSE) = TRUE)
)"""
# A pujari has been asked and can still answer: assigned, or holding an open offer.
_PUJARI_ASKED = """(
  b.status IN ('pending', 'pending_acceptance')
  AND (
    b.pujari_id IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM booking_pujari_offers o
      WHERE o.booking_id = b.id AND o.status = 'invited'
    )
  )
)"""

_CONFIRMED = "(b.status = 'confirmed' AND b.pujari_id IS NOT NULL)"

# Dict order is the order the dashboard shows them in.
BOOKING_QUEUES: dict[str, str] = {
    "needs_assignment": f"({_UNRESOLVED} AND b.booking_date >= {_TODAY} AND NOT {_PUJARI_ASKED})",
    "waiting_pujari": f"({_UNRESOLVED} AND b.booking_date >= {_TODAY} AND {_PUJARI_ASKED})",
    "confirmed_upcoming": f"({_CONFIRMED} AND b.booking_date >= {_TODAY})",
    "puja_in_progress": "(b.status = 'in_progress')",
    "puja_completed": "(b.status = 'completed')",
    "puja_closed": "(b.status = 'cancelled' OR (b.status = 'rejected' AND COALESCE(b.needs_reassignment, FALSE) = FALSE))",
    "date_passed": f"({_UNRESOLVED} AND b.booking_date < {_TODAY})",
    "not_completed": f"({_CONFIRMED} AND b.booking_date < {_TODAY})",
}


# Who may be (re)assigned a pujari by an admin: a live puja that is paid or pay-later (never awaiting_payment),
# not cancelled/completed/in progress, and not dated in the past. A confirmed booking stays assignable so an
# admin can replace a pujari who dropped out; a rejected one only while it is flagged for reassignment.
ASSIGNABLE_STATUSES = ("pending", "pending_acceptance", "confirmed")
ASSIGNABLE_SQL = f"""(
  b.booking_date >= {_TODAY}
  AND (
    b.status IN ('pending', 'pending_acceptance', 'confirmed')
    OR (b.status = 'rejected' AND COALESCE(b.needs_reassignment, FALSE) = TRUE)
  )
)"""
# The puja day is over (IST) while nobody confirmed it: what the "date_passed" queue holds.
DATE_PASSED_SQL = f"({_UNRESOLVED} AND b.booking_date < {_TODAY})"
# An assignable booking an admin still has to act on: no pujari, or the pujari dropped out.
NEEDS_ATTENTION_SQL = f"""(
  {ASSIGNABLE_SQL}
  AND (b.pujari_id IS NULL OR COALESCE(b.needs_reassignment, FALSE) = TRUE OR b.status = 'rejected')
)"""


def assign_block_reason(status: str | None, needs_reassignment: bool | None, booking_date: date | None) -> str | None:
    """Why an admin may not assign a pujari to this booking, or None when they may. Mirrors ASSIGNABLE_SQL."""
    st = (status or "").strip().lower()
    if st == "awaiting_payment":
        return "This booking is waiting for the customer's payment. Assign a pujari once it is paid."
    if st in ("cancelled", "completed"):
        return "Cannot assign a pujari to a cancelled or completed booking"
    if st == "in_progress":
        return "This puja is already in progress"
    if st == "rejected" and not needs_reassignment:
        return "This booking is closed"
    if st not in ASSIGNABLE_STATUSES and st != "rejected":
        return "This booking cannot be assigned"
    if booking_date is not None and booking_date < today_ist():
        return "This puja's date has passed"
    return None


def is_date_passed(status: str | None, pujari_id, needs_reassignment: bool | None, booking_date: date | None) -> bool:
    """Python twin of DATE_PASSED_SQL: an unresolved booking whose puja day is over."""
    st = (status or "").strip().lower()
    unresolved = (
        st in ("pending", "pending_acceptance")
        or (st == "confirmed" and not pujari_id)
        or (st == "rejected" and bool(needs_reassignment))
    )
    return bool(unresolved and booking_date is not None and booking_date < today_ist())


def is_past_open_booking(status: str | None, pujari_id, needs_reassignment: bool | None, booking_date) -> bool:
    """Python twin of the "date_passed" and "not_completed" queues together: the puja day is over and the booking
    was never started, completed or closed. Customers see it as "Date passed" while the team follows it up."""
    day = as_date(booking_date)
    st = (status or "").strip().lower()
    if st == "confirmed" and pujari_id:
        return puja_day_over(day)
    return is_date_passed(st, pujari_id, needs_reassignment, day)


def puja_day_over(booking_date) -> bool:
    """The puja's day has ended in India. Bookings store India dates, also for virtual pujas."""
    day = as_date(booking_date)
    return day is not None and day < today_ist()


def start_has_passed(booking_date, start_time) -> bool:
    """The scheduled start (India wall clock, as bookings store it) is in the past."""
    from app.domain import hours_until

    day = as_date(booking_date)
    if isinstance(start_time, str):
        try:
            start_time = time.fromisoformat(start_time[:8])
        except ValueError:
            start_time = None
    if day is None or not isinstance(start_time, time):
        return False
    return hours_until(day, start_time) <= 0


def as_date(value) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if value is None or isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def today_ist() -> date:
    return datetime.now(ZoneInfo("Asia/Kolkata")).date()


def booking_queue_counts(db: Session) -> dict[str, int]:
    from app.booking_offers import ensure_offers_table

    ensure_offers_table(db)
    columns = ", ".join(f"COUNT(*) FILTER (WHERE {sql}) AS {name}" for name, sql in BOOKING_QUEUES.items())
    row = db.execute(text(f"SELECT {columns} FROM bookings b WHERE {_IS_PUJA}")).mappings().first()
    return {name: int(row[name] or 0) for name in BOOKING_QUEUES}


def mark_open_offers(db: Session, items: list[dict]) -> None:
    """Set has_open_offer on admin list rows so screens can tell who has actually been asked."""
    from app.booking_offers import ensure_offers_table

    ensure_offers_table(db)
    ids = [str(item["id"]) for item in items]
    open_ids = {
        str(row[0])
        for row in db.execute(
            text(
                """
                SELECT DISTINCT booking_id FROM booking_pujari_offers
                WHERE status = 'invited' AND booking_id = ANY(CAST(:ids AS uuid[]))
                """
            ),
            {"ids": ids},
        )
    }
    for item in items:
        item["has_open_offer"] = str(item["id"]) in open_ids
