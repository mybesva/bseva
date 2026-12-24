"""Head Pujari and puja assignment: which pujas they see, which they may change, and who gets told.

A Head Pujari sees every paid puja at any distance and may take it or give it to another pujari. They may change
a puja nobody holds, one they hold themselves (even when Admin gave it to them), and one they gave to a pujari who
has not accepted yet. Everything else stays with Admin.
"""
from __future__ import annotations

import logging
from datetime import date, time

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.booking_attention import as_date, assign_block_reason, start_has_passed

logger = logging.getLogger(__name__)

HEAD_BOOKINGS_LINK = "/pujari/head/bookings"
_TODAY = "(NOW() AT TIME ZONE 'Asia/Kolkata')::date"
_OPEN = "(b.pujari_id IS NULL OR COALESCE(b.needs_reassignment, FALSE) OR b.status = 'rejected')"

# Upcoming paid pujas, split so every one is in exactly one tab.
LIVE_SQL = f"""(
  COALESCE(b.booking_kind, 'puja') = 'puja' AND b.payment_status = 'paid' AND b.booking_date >= {_TODAY}
  AND (b.status IN ('pending', 'pending_acceptance', 'confirmed', 'in_progress')
       OR (b.status = 'rejected' AND COALESCE(b.needs_reassignment, FALSE)))
)"""
TABS = {
    "needs": f"(b.status <> 'in_progress' AND {_OPEN})",
    "mine": f"(b.pujari_id = CAST(:me AS uuid) AND (b.status = 'in_progress' OR NOT {_OPEN}))",
    "others": f"(b.pujari_id IS DISTINCT FROM CAST(:me AS uuid) AND (b.status = 'in_progress' OR NOT {_OPEN}))",
}


def _last_assignment(booking: dict) -> dict:
    from app.routers.admin_pujari import assignment_history

    hist = assignment_history(booking)
    return hist[-1] if hist and isinstance(hist[-1], dict) else {}


def head_who_assigned(db: Session, booking: dict) -> str | None:
    """Name of the Head Pujari who put the current pujari on this booking, for Admin; None when Admin did."""
    last = _last_assignment(booking)
    if last.get("by_role") != "head_pujari" or not booking.get("pujari_id") or str(last.get("to")) != str(booking["pujari_id"]):
        return None
    return db.execute(text("SELECT name FROM users WHERE id = CAST(:id AS uuid)"), {"id": str(last["by"])}).scalar()


def change_block_reason(booking: dict, head_id: str) -> str | None:
    """Why this Head Pujari may not assign this booking, or None when they may."""
    if booking.get("payment_status") != "paid":
        return "This booking is not paid yet"
    blocked = assign_block_reason(booking["status"], booking.get("needs_reassignment"), as_date(booking["booking_date"]))
    if blocked:
        return blocked
    if start_has_passed(booking["booking_date"], booking["start_time"]):
        return "This puja's start time has passed"
    holder = str(booking["pujari_id"]) if booking.get("pujari_id") else None
    if not holder or booking.get("needs_reassignment") or booking["status"] == "rejected" or holder == str(head_id):
        return None
    last = _last_assignment(booking)
    given_by_me = str(last.get("by") or "") == str(head_id) and str(last.get("to") or "") == holder
    if given_by_me and booking["status"] in ("pending", "pending_acceptance"):
        return None
    if booking["status"] == "confirmed":
        return "A pujari has already accepted this puja. Only Admin can change it."
    return "This puja was given to another pujari. Only Admin can change it."


def _area(booking: dict) -> str | None:
    """The area only, as pujaris see it before the details window: never the address."""
    label = str(booking.get("location_label") or "").split(",")[-1].strip()
    return label or None


def public_row(booking: dict, head_id: str, verified: set[str]) -> dict:
    """What a Head Pujari sees of a puja. Listed one by one: no customer name, phone, address, prices or codes."""
    reason = change_block_reason(booking, head_id)
    last = _last_assignment(booking)
    open_ = not booking.get("pujari_id") or booking.get("needs_reassignment") or booking["status"] == "rejected"
    start, end = booking["start_time"], booking.get("end_time")
    return {
        "id": str(booking["id"]),
        "booking_number": booking["booking_number"],
        "service_id": str(booking["service_id"]),
        "service_name": booking.get("service_name"),
        "booking_date": as_date(booking["booking_date"]).isoformat(),
        "start_time": start.strftime("%H:%M") if isinstance(start, time) else str(start)[:5],
        "end_time": end.strftime("%H:%M") if isinstance(end, time) else None,
        "duration_minutes": booking.get("duration_minutes"),
        "mode": booking.get("mode"),
        "package_type": booking.get("package_type"),
        "area": None if booking.get("mode") == "virtual" else _area(booking),
        "status": booking["status"],
        "needs_pujari": bool(open_ and booking["status"] != "in_progress"),
        "pujari_name": None if open_ else booking.get("pujari_name"),
        "assigned_to_me": bool(not open_ and str(booking.get("pujari_id")) == str(head_id)),
        "assigned_by_me": bool(not open_ and str(last.get("by") or "") == str(head_id)),
        "asked_pujaris": int(booking.get("asked_pujaris") or 0),
        "can_change": reason is None,
        # Taking a puja needs it on the Head Pujari's own verified list, as when Admin assigns it to them.
        "can_take": reason is None and str(booking["service_id"]) in verified
        and not (str(booking.get("pujari_id")) == str(head_id) and booking["status"] == "confirmed"),
        "verified_for_puja": str(booking["service_id"]) in verified,
        "change_blocked_reason": reason,
    }


def list_for_head(db: Session, head_id: str, *, tab: str, q: str | None, page: int, page_size: int) -> dict:
    from app.booking_offers import ensure_offers_table
    from app.puja_duration import BOOKING_DURATION_SQL
    from app.pujari_services import ensure_service_tables

    ensure_offers_table(db)
    params: dict = {"me": head_id}
    where = LIVE_SQL
    if (q or "").strip():
        params["q"] = "%" + q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        where += """ AND (b.booking_number ILIKE :q OR s.name ILIKE :q OR pu.name ILIKE :q)"""
    frm = "FROM bookings b JOIN services s ON s.id = b.service_id LEFT JOIN users pu ON pu.id = b.pujari_id"
    counts = db.execute(
        text("SELECT " + ", ".join(f"COUNT(*) FILTER (WHERE {sql}) AS {name}" for name, sql in TABS.items()) + f" {frm} WHERE {where}"),
        params,
    ).mappings().one()
    rows = db.execute(
        text(
            f"""
            SELECT b.*, s.name AS service_name, pu.name AS pujari_name, {BOOKING_DURATION_SQL} AS duration_minutes,
                   (SELECT COUNT(*) FROM booking_pujari_offers o WHERE o.booking_id = b.id AND o.status = 'invited') AS asked_pujaris
            {frm}
            WHERE {where} AND {TABS[tab]}
            ORDER BY b.booking_date, b.start_time, b.created_at
            LIMIT :lim OFFSET :off
            """
        ),
        {**params, "lim": page_size, "off": (page - 1) * page_size},
    ).mappings().all()
    ensure_service_tables(db)
    verified = set(
        db.execute(
            text("SELECT service_id::text FROM pujari_verified_services WHERE pujari_id = CAST(:me AS uuid)"), {"me": head_id}
        ).scalars().all()
    )
    return {
        "items": [public_row(dict(r), head_id, verified) for r in rows],
        "total": int(counts[tab]),
        "counts": {k: int(counts[k]) for k in TABS},
        "page": page,
        "page_size": page_size,
    }


# ---------------------------------------------------------------- notifications (in-app and push only)


def _active_heads(db: Session, *, skip: set[str]) -> list[str]:
    rows = db.execute(
        text(
            """
            SELECT u.id::text FROM users u JOIN pujari_profiles p ON p.user_id = u.id
            WHERE u.role = 'head_pujari' AND COALESCE(p.is_head_pujari, FALSE) AND COALESCE(u.blocked, FALSE) = FALSE
            """
        )
    ).scalars().all()
    return [r for r in rows if r not in skip]


def _tell(db: Session, user_id: str, key: str, booking: dict, title: str, body: str, **extra) -> None:
    from app.routers.notifications import create_notification

    name = db.execute(
        text("SELECT name FROM services WHERE id = CAST(:id AS uuid)"), {"id": str(booking["service_id"])}
    ).scalar()
    day = as_date(booking["booking_date"])
    values = {
        "service": str(name or "Puja"),
        "service_id": str(booking["service_id"]),
        "number": str(booking["booking_number"]),
        "date": day.strftime("%d-%m-%Y") if isinstance(day, date) else "",
        **extra,
    }
    create_notification(
        db, user_id=user_id, title=title, body=body.format(**values), category="booking", link=HEAD_BOOKINGS_LINK,
        extra_data={"booking_id": str(booking["id"])}, message_key=key, message_vars=values,
    )


def notify_heads_new_puja(db: Session, booking: dict) -> int:
    """A new paid puja: tell every Head Pujari not already asked about it as a nearby pujari."""
    asked = set(
        db.execute(
            text("SELECT pujari_id::text FROM booking_pujari_offers WHERE booking_id = CAST(:id AS uuid) AND status = 'invited'"),
            {"id": str(booking["id"])},
        ).scalars().all()
    )
    if booking.get("pujari_id"):
        asked.add(str(booking["pujari_id"]))
    heads = _active_heads(db, skip=asked)
    for hid in heads:
        _tell(db, hid, "headNewPuja", booking, "New Puja Booked", "{service} ({number}) on {date}. Take it or assign a pujari.")
    return len(heads)


def notify_heads_need_pujari(db: Session, booking: dict, *, skip: str | None = None, invited: list[str] | None = None) -> int:
    """The puja lost its pujari (rejected, cancelled, moved to a new time, or everyone nearby declined).
    Heads in `invited` already get the normal request."""
    heads = _active_heads(db, skip={str(x) for x in [skip, *(invited or [])] if x})
    for hid in heads:
        _tell(db, hid, "headNeedsPujari", booking, "Puja Needs A Pujari", "{service} ({number}) on {date} has no pujari now. Please assign one.")
    return len(heads)


def notify_head_assignment_accepted(db: Session, booking: dict) -> None:
    """Tell the Head Pujari that the pujari they chose has accepted."""
    last = _last_assignment(booking)
    head, holder = str(last.get("by") or ""), str(booking.get("pujari_id") or "")
    if last.get("by_role") != "head_pujari" or not head or head == holder or str(last.get("to") or "") != holder:
        return
    name = db.execute(text("SELECT name FROM users WHERE id = CAST(:id AS uuid)"), {"id": holder}).scalar()
    _tell(db, head, "headPujariAccepted", booking, "Pujari Accepted", "{pujari} accepted {service} ({number}) on {date}.", pujari=str(name or "Pujari"))
