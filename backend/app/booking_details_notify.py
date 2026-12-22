"""Booking emails that follow the details-sharing rules (app.booking_visibility).

Before the window (pujari_full_booking_details_before_hours, default 20 h before the puja):
  - the pujari learns only the area, never the customer's address, contact details or prices (Email 1);
  - the customer is told a pujari was found, never the pujari's name (Email 3, app.mail.templates).
When the window opens (or straight away for a late booking):
  - the pujari gets the full details: customer, address or join link, instructions (Email 2);
  - the customer gets their pujari's name, once the pujari has accepted (Email 4);
  - for a virtual puja, both are added to the calendar event, with the guest list hidden.
Each email is sent at most once per booking and pujari (job_dedupe), so the 1-minute job can run safely.
"""
from __future__ import annotations

import logging
from datetime import date, timedelta
from typing import Any
from urllib.parse import quote_plus

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.puja_duration import BOOKING_DURATION_SQL

logger = logging.getLogger("bseva.booking_details_notify")

_BOOKING_SQL = f"""
    SELECT b.*, s.name AS service_name, {BOOKING_DURATION_SQL} AS duration_minutes,
           cu.name AS customer_name, cu.email AS customer_email, cu.preferred_language AS customer_language,
           pu.name AS pujari_name, pu.email AS pujari_email
    FROM bookings b
    JOIN services s ON s.id = b.service_id
    JOIN users cu ON cu.id = b.customer_id
    LEFT JOIN users pu ON pu.id = b.pujari_id
"""


def load_booking(db: Session, booking_id: str) -> dict[str, Any] | None:
    row = db.execute(text(_BOOKING_SQL + " WHERE b.id = CAST(:id AS uuid)"), {"id": str(booking_id)}).mappings().first()
    return dict(row) if row else None


# ---- what the pujari may see ---------------------------------------------------------------------------------


def dakshina_paise(b: dict) -> int:
    """The pujari's own amount (what the app shows as Dakshina), never the customer's price."""
    from app.booking_visibility import fallback_pujari_payable

    payable = b.get("pujari_payable_paise")
    if payable is not None:
        return max(0, int(payable or 0))
    return fallback_pujari_payable(b)


def samagri_label(b: dict) -> str:
    """Who brings the puja items. When the customer took the kit, the pujari buys it and is reimbursed."""
    samagri = int(b.get("samagri_charge_paise") or 0)
    alankaram = int(b.get("alankaram_charge_paise") or 0)
    if samagri or alankaram or b.get("samagri_requested") or b.get("alankaram_requested"):
        from app.mail.brand import format_inr_paise

        what = "Samagri and Alankaram" if (alankaram or b.get("alankaram_requested")) and (samagri or b.get("samagri_requested")) else (
            "Alankaram" if (alankaram or b.get("alankaram_requested")) else "Samagri"
        )
        amount = samagri + alankaram
        kit = "Samagri Kit" if what == "Samagri" else what
        paid = f" ({format_inr_paise(amount)} reimbursed to you)" if amount else " (reimbursed to you)"
        return f"{kit}: please bring the complete kit as per the samagri list{paid}"
    return "Arranged by the customer (they have the full recommended samagri list)"


def duration_label(minutes: Any) -> str:
    try:
        total = int(minutes or 0)
    except (TypeError, ValueError):
        return ""
    if total <= 0:
        return ""
    hours, mins = divmod(total, 60)
    parts = []
    if hours:
        parts.append(f"{hours} Hour" + ("s" if hours != 1 else ""))
    if mins:
        parts.append(f"{mins} Minutes")
    return " ".join(parts)


def short_customer_name(name: Any) -> str:
    """Same as the pujari's booking screen: first name and last initial (Pavan K.)."""
    parts = [p for p in str(name or "").split() if p]
    if not parts:
        return "Customer"
    if len(parts) == 1:
        return parts[0]
    return f"{parts[0]} {parts[-1][0].upper()}."


def directions_url(b: dict) -> str:
    lat, lng = b.get("latitude"), b.get("longitude")
    if lat is not None and lng is not None:
        return f"https://www.google.com/maps/dir/?api=1&destination={lat},{lng}"
    addr = str(b.get("address") or b.get("location_label") or "").strip()
    return f"https://www.google.com/maps/dir/?api=1&destination={quote_plus(addr)}" if addr else ""


def join_url(b: dict) -> str:
    from app.meetings.service import public_invite_url_for

    token = b.get("meeting_invite_token")
    return str(public_invite_url_for(str(token)) if token else "") or str(b.get("meeting_url") or "")


def _is_virtual(b: dict) -> bool:
    return str(b.get("mode") or "in_person") == "virtual"


def pujari_email_data(db: Session, b: dict, *, full: bool):
    from app.booking_visibility import pujari_hours_before_full
    from app.mail.booking_payload import load_service_name
    from app.mail.templates import PujariBookingEmailData
    from app.platform_config import get_setting
    from app.whatsapp.msg91 import area_of

    virtual = _is_virtual(b)
    data = PujariBookingEmailData(
        pujari_name=str(b.get("pujari_name") or ""),
        booking_id=str(b.get("id") or ""),
        booking_number=str(b.get("booking_number") or ""),
        service_name=load_service_name(db, str(b["service_id"]), "en") or str(b.get("service_name") or "Puja"),
        package=str(b.get("package_type") or ""),
        booking_date=b.get("booking_date"),
        start_time=b.get("muhurtham") or b.get("start_time"),
        duration=duration_label(b.get("duration_minutes")),
        virtual=virtual,
        area=area_of(b),
        samagri=samagri_label(b),
        dakshina_paise=dakshina_paise(b),
        details_hours=int(pujari_hours_before_full(db)),
        otp_minutes=int(get_setting(db, "puja_start_otp_before_minutes", 15) or 15),
    )
    if full:
        data.customer_name = short_customer_name(b.get("customer_name"))
        data.special_instructions = str(b.get("special_instructions") or "")
        if virtual:
            data.join_url = join_url(b)
        else:
            data.address = str(b.get("address") or b.get("location_label") or "")
            data.directions_url = directions_url(b)
    return data


# ---- when each email goes out ---------------------------------------------------------------------------------


def _release(db: Session, key: str) -> None:
    """A send failed after its once-only key was claimed: free the key so the next run tries again."""
    try:
        with db.begin_nested():
            db.execute(text("DELETE FROM job_dedupe WHERE key = :k"), {"k": key})
    except Exception:
        logger.exception("details_window_release_failed key=%s", key.split(":", 1)[0])


def _sent(db: Session, key: str, send) -> bool:
    try:
        result = send()
    except Exception:
        _release(db, key)
        raise
    if isinstance(result, dict) and result.get("ok") is False and result.get("error") != "invalid_recipient":
        _release(db, key)
        return False
    return True


def details_window_open(db: Session, b: dict) -> bool:
    from app.booking_visibility import can_pujari_see_full

    if b.get("status") in ("in_progress", "completed"):
        return True
    return bool(b.get("booking_date") and b.get("start_time")) and can_pujari_see_full(db, b["booking_date"], b["start_time"])


def send_pujari_details(db: Session, b: dict) -> bool:
    """Email 2, once per booking and pujari."""
    from app.jobs.dedupe import claim_once
    from app.mail.senders import send_pujari_booking_details_email

    if not b.get("pujari_id") or not b.get("pujari_email"):
        return False
    key = f"details_email:pujari:{b['id']}:{b['pujari_id']}"
    if not claim_once(db, key):
        return False
    return _sent(
        db, key, lambda: send_pujari_booking_details_email(to=str(b["pujari_email"]), data=pujari_email_data(db, b, full=True))
    )


def send_customer_pujari_details(db: Session, b: dict) -> bool:
    """Email 4, once per booking and pujari, only after the pujari has accepted."""
    from app.booking_tracking import location_window_minutes
    from app.jobs.dedupe import claim_once
    from app.mail.booking_payload import booking_email_data_from_row, load_service_name
    from app.mail.senders import send_customer_pujari_details_email

    if b.get("status") not in ("confirmed", "in_progress") or not b.get("pujari_id") or not b.get("customer_email"):
        return False
    key = f"details_email:customer:{b['id']}:{b['pujari_id']}"
    if not claim_once(db, key):
        return False
    language = str(b.get("customer_language") or "en")
    data = booking_email_data_from_row(
        b,
        customer_name=str(b.get("customer_name") or ""),
        service_name=load_service_name(db, str(b["service_id"]), language),
        language=language,
    )
    return _sent(
        db,
        key,
        lambda: send_customer_pujari_details_email(
            to=str(b["customer_email"]),
            data=data,
            pujari_name=str(b.get("pujari_name") or "Your pujari"),
            join_url=join_url(b) if _is_virtual(b) else "",
            tracking_minutes=location_window_minutes(db),
            virtual=_is_virtual(b),
        ),
    )


def add_meeting_guests(db: Session, b: dict) -> bool:
    """Virtual puja: add customer and pujari to the calendar event now (guest list hidden from each other)."""
    from app.jobs.dedupe import claim_once
    from app.meetings.google_meet import google_meet_configured
    from app.meetings.service import ensure_virtual_meeting

    if not _is_virtual(b) or not google_meet_configured() or b.get("status") != "confirmed" or not b.get("pujari_id"):
        return False
    key = f"meet_guests:{b['id']}:{b['pujari_id']}"
    if not claim_once(db, key):
        return False
    return _sent(db, key, lambda: ensure_virtual_meeting(
        db,
        b,
        service_name=str(b.get("service_name") or "Virtual Puja"),
        customer_email=str(b.get("customer_email") or ""),
        pujari_email=str(b.get("pujari_email") or ""),
        duration_minutes=int(b.get("duration_minutes") or 90),
        send_google_invites=True,
    ))


def send_pujari_assignment(db: Session, booking_id: str) -> str:
    """On assignment: Email 1 before the window, or Email 2 straight away when the window is already open."""
    from app.mail.senders import send_pujari_new_assignment_email

    b = load_booking(db, booking_id)
    if not b or not b.get("pujari_email"):
        return "skipped"
    if details_window_open(db, b):
        return "details" if send_pujari_details(db, b) else "skipped"
    send_pujari_new_assignment_email(to=str(b["pujari_email"]), data=pujari_email_data(db, b, full=False))
    return "assignment"


def run_details_window(db: Session) -> dict:
    """Every minute: bookings whose details window is open get Email 2, Email 4 and calendar guests (once)."""
    from app.booking_visibility import pujari_hours_before_full
    from app.domain import hours_until

    hours = float(pujari_hours_before_full(db))
    horizon = date.today() + timedelta(days=int(hours // 24) + 2)
    rows = db.execute(
        text(
            _BOOKING_SQL
            + """
            WHERE b.status IN ('pending_acceptance', 'confirmed')
              AND b.pujari_id IS NOT NULL
              AND b.booking_date BETWEEN CURRENT_DATE - 1 AND :horizon
            """
        ),
        {"horizon": horizon},
    ).mappings().all()
    out = {"pujari": 0, "customer": 0, "meet": 0, "failed": 0}
    for row in rows:
        b = dict(row)
        remaining = hours_until(b["booking_date"], b["start_time"])
        if remaining > hours or remaining < 0:
            continue
        for key, fn in (("pujari", send_pujari_details), ("customer", send_customer_pujari_details), ("meet", add_meeting_guests)):
            try:
                if fn(db, b):
                    out[key] += 1
            except Exception:
                out["failed"] += 1
                logger.exception("details_window_%s_failed booking=%s", key, b.get("id"))
    db.commit()
    return out
