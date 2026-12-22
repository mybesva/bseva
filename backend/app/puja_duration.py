"""How long a puja takes. Premium can have its own duration; blank means the same as Standard.

A booking keeps the length it was booked with (its start and end time), so changing a puja's duration later never
changes existing bookings.
"""
from __future__ import annotations

from typing import Any

from sqlalchemy import text
from sqlalchemy.orm import Session

DEFAULT_MINUTES = 90


def package_duration_minutes(service: Any, package_type: str | None) -> int:
    """The length to give a new (or rescheduled) booking of this package."""
    if str(package_type or "").lower() == "premium" and service.get("premium_duration_minutes"):
        return int(service["premium_duration_minutes"])
    return int(service.get("duration_minutes") or DEFAULT_MINUTES)


_PACKAGE_SQL = (
    "(CASE WHEN LOWER(COALESCE(b.package_type, '')) = 'premium' "
    "THEN COALESCE(s.premium_duration_minutes, s.duration_minutes) ELSE s.duration_minutes END)"
)

# The booking's own length, for queries over `bookings b JOIN services s`. The stored end is a time of day, so a
# puja of a day or longer can only take its length from the service.
BOOKING_DURATION_SQL = (
    f"(CASE WHEN {_PACKAGE_SQL} >= 1440 OR b.start_time IS NULL OR b.end_time IS NULL OR b.end_time = b.start_time "
    f"THEN {_PACKAGE_SQL} "
    "ELSE CAST(EXTRACT(EPOCH FROM (b.end_time - b.start_time)) / 60 AS INTEGER) "
    "+ CASE WHEN b.end_time < b.start_time THEN 1440 ELSE 0 END END)"
)


def booking_duration_minutes(db: Session, booking_id: Any) -> int | None:
    """Same as BOOKING_DURATION_SQL for one booking; None when it does not exist."""
    value = db.execute(
        text(
            f"SELECT {BOOKING_DURATION_SQL} FROM bookings b JOIN services s ON s.id = b.service_id "
            "WHERE CAST(b.id AS text) = :id"
        ),
        {"id": str(booking_id)},
    ).scalar()
    return int(value) if value is not None else None


def number_with_duration(db: Session, booking_id: Any, booking_number: str) -> str:
    """"BSV123 · 2 h 30 min", for pujari alerts. It goes where the number goes, so the saved translations (also in
    older apps) show the time without a new placeholder."""
    minutes = booking_duration_minutes(db, booking_id) if booking_id else None
    if not minutes:
        return booking_number
    hours, mins = divmod(minutes, 60)
    return f"{booking_number} · " + " ".join(([f"{hours} h"] if hours else []) + ([f"{mins} min"] if mins else []))
