"""Booking lifecycle: accept, OTP start, complete, ratings, location, settlements, rewards."""
from __future__ import annotations

import logging
import re
from datetime import date, datetime, timezone
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import rate_limit, sensitive_auth as sa
from app.audit import write_audit
from app.booking_attention import puja_day_over, start_has_passed
from app.settlement_cycle import cycle_days, pujari_next_payday, run_due_settlements
from app.booking_state import set_booking_status
from app.booking_visibility import booking_for_role, public_pujari
from app.db import get_db
from app.deps import current_user, require_roles
from app.domain import apply_wallet, hours_until, row_dict
from app.platform_config import get_setting
from app.rbac import ensure_booking_access, require_admin, require_permission, require_super_admin
from app.schemas import BookingRejectIn, NoShowPenaltyIn
from app.no_show import apply_no_show_to_booking
from app.pricing import pujari_dakshina_paise
from app.puja_duration import BOOKING_DURATION_SQL, package_duration_minutes

logger = logging.getLogger(__name__)

router = APIRouter(tags=["lifecycle"])


class AcceptIn(BaseModel):
    terms_accepted: bool = True
    terms_version: str = "2026-01"


# Past bookings are followed up by the B-Seva team (admin "date passed" / "not completed" queues).
REQUEST_EXPIRED = (
    "This puja's start time has passed, so this request has expired and can no longer be accepted or rejected."
)
START_DATE_PASSED = (
    "This puja's date has passed, so it can no longer be started. Please contact B-Seva support about this booking."
)
# Before the start window the customer has no start code yet (older app builds offered the start days ahead).
START_TOO_EARLY = (
    "It is too early to start this puja: the customer gets the start code {minutes} minutes before the puja starts."
)


def _before_start_window(b, minutes: int) -> bool:
    """The puja starts more than `minutes` from now (with the start window's 30 s slack), so no start code is out."""
    if b.get("booking_date") is None or b.get("start_time") is None:
        return False
    return hours_until(b["booking_date"], b["start_time"]) * 60 > minutes + 0.5


class StartOtpVerifyIn(BaseModel):
    code: str = Field(min_length=4, max_length=8)


class RatingIn(BaseModel):
    stars: int | None = Field(default=None, ge=1, le=5)
    comment: str | None = None
    skip: bool = False


class LocationPingIn(BaseModel):
    latitude: float
    longitude: float
    accuracy_m: float | None = None


class AdminOverrideIn(BaseModel):
    reason: str = Field(min_length=5, max_length=500)


class CompleteOtpVerifyIn(BaseModel):
    code: str = Field(min_length=4, max_length=8)


class SettlementOverrideIn(BaseModel):
    reason: str = Field(min_length=3, max_length=500)
    mark_settled: bool = True
    payment_reference: str | None = Field(default=None, max_length=120)
    # Bank mode: the Super Admin paid the pujari outside B-Seva (NEFT, UPI …) and records it here.
    payment_method: str | None = Field(default=None, max_length=20)
    paid_on: date | None = None
    challenge_id: UUID
    otp: str = Field(max_length=12)
    mpin: str = Field(max_length=12)


@router.get("/bookings/{booking_id}")
def get_booking(booking_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    ensure_booking_access(db, user, booking_id, "view")
    from app.booking_access import is_uuid

    # Accepts the UUID or the booking number. Pick the column in Python: casting a booking number to uuid
    # raises in Postgres and aborts the transaction, which used to turn this lookup into a 500.
    ref = str(booking_id or "").strip()
    where = "b.id = CAST(:ref AS uuid)" if is_uuid(ref) else "b.booking_number = :ref"
    row = db.execute(
        text(
            f"""
            SELECT b.*, cu.name AS customer_name, cu.phone AS customer_phone, cu.email AS customer_email,
                   pu.name AS pujari_name, pu.phone AS pujari_phone, s.name AS service_name,
                   s.slug AS service_slug, {BOOKING_DURATION_SQL} AS duration_minutes
            FROM bookings b
            JOIN users cu ON cu.id = b.customer_id
            LEFT JOIN users pu ON pu.id = b.pujari_id
            JOIN services s ON s.id = b.service_id
            WHERE {where}
              AND COALESCE(b.booking_kind, 'puja') = 'puja'
            """
        ),
        {"ref": ref},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Booking not found")
    try:
        data = booking_for_role(db, dict(row), user)
    except PermissionError:
        raise HTTPException(403, "Not allowed")
    # Samagri snapshot + localized preparation view
    try:
        sam = db.execute(
            text("SELECT * FROM booking_samagri_snapshot WHERE booking_id = CAST(:id AS uuid) ORDER BY sort_order"),
            {"id": str(row["id"])},
        ).mappings().all()
        data["samagri"] = [row_dict(r) for r in sam]
    except Exception:
        data["samagri"] = []
    try:
        from app.preparation import SECTION_INCLUDED, get_booking_preparation, pujari_preparation_view

        data["preparation"] = get_booking_preparation(db, str(row["id"]))
        if user.get("role") in ("pujari", "head_pujari"):
            data["preparation"] = pujari_preparation_view(data["preparation"])
            data["samagri"] = [i for i in data["samagri"] if i.get("section") == SECTION_INCLUDED]
    except Exception:
        data["preparation"] = None
    # The viewer's own rating for this booking (per person, not booking-wide): none / rated / skipped
    try:
        mine = db.execute(
            text("SELECT skipped FROM ratings WHERE booking_id = CAST(:b AS uuid) AND from_user_id = CAST(:u AS uuid)"),
            {"b": str(row["id"]), "u": user["id"]},
        ).first()
        data["my_rating"] = None if mine is None else ("skipped" if mine[0] else "rated")
    except Exception:
        db.rollback()
        data["my_rating"] = None
    if user.get("role") in ("admin", "super_admin"):
        from app.booking_attention import assign_block_reason, is_date_passed

        # Same rule the assign endpoint enforces, so admin screens hide the picker instead of failing on submit.
        reason = assign_block_reason(row["status"], row.get("needs_reassignment"), row.get("booking_date"))
        data["can_assign"] = reason is None
        data["assign_block_reason"] = reason
        data["date_passed"] = is_date_passed(
            row["status"], row.get("pujari_id"), row.get("needs_reassignment"), row.get("booking_date")
        )
    return data


@router.get("/bookings/{booking_id}/preparation")
def booking_preparation(booking_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    ensure_booking_access(db, user, booking_id, "view")
    row = db.execute(
        text(
            """
            SELECT * FROM bookings
            WHERE id = CAST(:id AS uuid)
              AND COALESCE(booking_kind, 'puja') = 'puja'
            """
        ),
        {"id": booking_id},
    ).mappings().first()
    if not row:
        row = db.execute(
            text(
                """
                SELECT * FROM bookings
                WHERE booking_number = :num
                  AND COALESCE(booking_kind, 'puja') = 'puja'
                """
            ),
            {"num": booking_id},
        ).mappings().first()
    if not row:
        raise HTTPException(404, "Booking not found")
    try:
        booking_for_role(db, dict(row), user)
    except PermissionError:
        raise HTTPException(403, "Not allowed")
    from app.preparation import customer_preparation_view, get_booking_preparation, pujari_preparation_view

    prep = get_booking_preparation(db, str(row["id"]))
    # Customers see the recommended list or the kit note + what to keep ready; the pujari only what they bring;
    # admins all of it.
    if str(user.get("id")) == str(row.get("customer_id")) and user.get("role") == "customer":
        return customer_preparation_view(prep)
    if user.get("role") in ("pujari", "head_pujari"):
        return pujari_preparation_view(prep)
    return prep


def _load_booking_for_documents(db: Session, booking_id: str, user: dict) -> dict:
    row = db.execute(
        text(
            f"""
            SELECT b.*, cu.name AS customer_name, cu.phone AS customer_phone, cu.email AS customer_email,
                   pu.name AS pujari_name, pu.phone AS pujari_phone, s.name AS service_name,
                   {BOOKING_DURATION_SQL} AS duration_minutes
            FROM bookings b
            JOIN users cu ON cu.id = b.customer_id
            LEFT JOIN users pu ON pu.id = b.pujari_id
            JOIN services s ON s.id = b.service_id
            WHERE b.id = CAST(:id AS uuid)
              AND COALESCE(b.booking_kind, 'puja') = 'puja'
            """
        ),
        {"id": booking_id},
    ).mappings().first()
    if not row:
        row = db.execute(
            text(
                f"""
                SELECT b.*, cu.name AS customer_name, cu.phone AS customer_phone, cu.email AS customer_email,
                       pu.name AS pujari_name, pu.phone AS pujari_phone, s.name AS service_name,
                       {BOOKING_DURATION_SQL} AS duration_minutes
                FROM bookings b
                JOIN users cu ON cu.id = b.customer_id
                LEFT JOIN users pu ON pu.id = b.pujari_id
                JOIN services s ON s.id = b.service_id
                WHERE b.booking_number = :num
                  AND COALESCE(b.booking_kind, 'puja') = 'puja'
                """
            ),
            {"num": booking_id},
        ).mappings().first()
    if not row:
        raise HTTPException(404, "Booking not found")
    try:
        return booking_for_role(db, dict(row), user)
    except PermissionError:
        raise HTTPException(403, "Not allowed")


def _no_receipt_for_pujari(user: dict) -> None:
    """The booking receipt lists what the customer paid; it is for the customer and admins only."""
    if user.get("role") in ("pujari", "head_pujari"):
        raise HTTPException(403, "The booking receipt is available to the customer only")


@router.get("/bookings/{booking_id}/receipt/html")
def booking_receipt_html(booking_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    ensure_booking_access(db, user, booking_id, "view")
    _no_receipt_for_pujari(user)
    from fastapi.responses import HTMLResponse
    from app.booking_receipt_docs import render_booking_receipt_html

    booking = _load_booking_for_documents(db, booking_id, user)
    return HTMLResponse(render_booking_receipt_html(db, booking))


@router.get("/bookings/{booking_id}/samagri-list/pdf")
def booking_samagri_list_pdf(booking_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    """The booking's samagri list (English): for the pujari what to bring, for the customer what to keep ready."""
    ensure_booking_access(db, user, booking_id, "view")
    from fastapi.responses import Response
    from app.samagri_pdf import booking_samagri_pdf

    booking = _load_booking_for_documents(db, booking_id, user)
    result = booking_samagri_pdf(db, booking, for_pujari=user.get("role") in ("pujari", "head_pujari"))
    if not result:
        raise HTTPException(404, "The samagri list for this booking is not ready yet")
    name, data = result
    return Response(
        content=data, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{name}"'}
    )


@router.get("/bookings/{booking_id}/receipt/pdf")
def booking_receipt_pdf(booking_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    ensure_booking_access(db, user, booking_id, "view")
    _no_receipt_for_pujari(user)
    from fastapi.responses import Response
    from app.booking_receipt_docs import receipt_pdf_filename, render_booking_receipt_pdf

    booking = _load_booking_for_documents(db, booking_id, user)
    try:
        data = render_booking_receipt_pdf(booking, db)
    except Exception as e:
        raise HTTPException(500, f"Could not generate receipt PDF: {e}") from e
    name = receipt_pdf_filename(str(booking.get("booking_number") or booking_id))
    return Response(
        content=data,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


@router.post("/bookings/{booking_id}/accept")
def accept_booking(booking_id: str, body: AcceptIn, user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    if not body.terms_accepted:
        raise HTTPException(400, "Terms must be accepted")
    from app.booking_access import accept_denied, prepare_pujari_booking_action, same_id
    from app.booking_offers import withdraw_open_offers

    b, booking_id = prepare_pujari_booking_action(db, booking_id, user)
    pid = str(user["id"])
    assigned = same_id(b.get("pujari_id"), pid)
    denial = accept_denied(assigned, b.get("pujari_id"), pid)
    if denial:
        raise HTTPException(409, denial)
    if b["status"] not in ("pending", "pending_acceptance", "confirmed"):
        raise HTTPException(400, "Booking cannot be accepted in current status")
    if start_has_passed(b.get("booking_date"), b.get("start_time")):
        raise HTTPException(400, REQUEST_EXPIRED)
    if not assigned:
        db.execute(
            text(
                """
                UPDATE bookings SET
                  pujari_id = CAST(:pid AS uuid),
                  needs_reassignment = FALSE,
                  rejection_reason = NULL
                WHERE id = CAST(:id AS uuid) AND pujari_id IS NULL
                """
            ),
            {"pid": pid, "id": booking_id},
        )
        chk = db.execute(
            text("SELECT pujari_id FROM bookings WHERE id = CAST(:id AS uuid)"),
            {"id": booking_id},
        ).scalar()
        if not same_id(chk, pid):
            raise HTTPException(409, "Another pujari already accepted this booking")
        withdraw_open_offers(db, booking_id, except_pujari_id=pid, mark_accepted_for=pid)
        b = {**dict(b), "pujari_id": pid}
    return confirm_for_pujari(db, dict(b), booking_id, user, body.terms_version)


def confirm_for_pujari(db: Session, b: dict, booking_id: str, user: dict, terms_version: str) -> dict:
    """Confirm a booking already set to this pujari: schedule check, terms, status, meeting, messages. Commits."""
    from app.pujari_schedule import assert_pujari_available_for_booking

    pid = str(user["id"])

    db.execute(
        text("SELECT user_id FROM pujari_profiles WHERE user_id = CAST(:pid AS uuid) FOR UPDATE"),
        {"pid": pid},
    )
    db.execute(
        text(
            """
            SELECT id FROM bookings
            WHERE pujari_id = CAST(:pid AS uuid)
              AND status IN ('confirmed', 'in_progress')
            FOR UPDATE
            """
        ),
        {"pid": pid},
    )
    assert_pujari_available_for_booking(db, pid, dict(b), exclude_booking_id=booking_id)
    db.execute(
        text(
            """
            INSERT INTO booking_terms_acceptances (booking_id, pujari_id, terms_version, terms_slug)
            VALUES (CAST(:bid AS uuid), CAST(:pid AS uuid), :ver, 'pujari_booking_terms')
            ON CONFLICT (booking_id, pujari_id) DO UPDATE SET accepted_at = NOW(), terms_version = EXCLUDED.terms_version
            """
        ),
        {"bid": booking_id, "pid": user["id"], "ver": terms_version},
    )
    if b["status"] != "confirmed":
        set_booking_status(db, booking_id, "confirmed", actor_id=str(user["id"]))
    else:
        db.execute(
            text("UPDATE bookings SET accepted_at = COALESCE(accepted_at, NOW()) WHERE id = CAST(:id AS uuid)"),
            {"id": booking_id},
        )
    write_audit(db, str(user["id"]), "booking_accept", "booking", booking_id)
    from app.head_bookings import notify_head_assignment_accepted

    notify_head_assignment_accepted(db, b)

    try:
        from app.booking_offers import refresh_offers_for_open_bookings

        refresh_offers_for_open_bookings(
            db,
            booking_date=b["booking_date"],
            customer_id=str(b["customer_id"]),
        )
    except Exception:
        pass

    meet_info: dict = {}
    if str(b.get("mode") or "") == "virtual":
        try:
            from app.meetings.service import ensure_virtual_meeting

            cust_email_row = db.execute(
                text("SELECT email FROM users WHERE id = CAST(:id AS uuid)"),
                {"id": str(b["customer_id"])},
            ).mappings().first()
            dur = db.execute(
                text("SELECT duration_minutes, premium_duration_minutes, name FROM services WHERE id = CAST(:id AS uuid)"),
                {"id": str(b["service_id"])},
            ).mappings().first()
            meet_info = ensure_virtual_meeting(
                db,
                dict(b),
                service_name=str((dur or {}).get("name") or "Virtual Puja"),
                customer_email=str((cust_email_row or {}).get("email") or ""),
                pujari_email=str(user.get("email") or ""),
                duration_minutes=package_duration_minutes(dur or {}, b.get("package_type")),
                # No invite on acceptance: guests are added when the details window opens
                # (app.booking_details_notify), so neither side gets the link or the other's details early.
                send_google_invites=False,
            )
            if meet_info.get("meeting_url"):
                b = {**dict(b), **meet_info}
        except Exception:
            meet_info = {}

    try:
        from app.routers.notifications import create_notification, customer_booking_link

        meet_note = ""
        if meet_info.get("meeting_url") or meet_info.get("public_invite_url"):
            meet_note = " Virtual Meet link is ready in your booking."
        create_notification(
            db,
            user_id=str(b["customer_id"]),
            title="Booking Confirmed",
            body=f"Your booking {b.get('booking_number') or booking_id[:8]} was accepted by the pujari.{meet_note}",
            category="booking",
            link=customer_booking_link(booking_id),
            extra_data={"booking_id": booking_id},
            message_key="accepted",
            message_vars={"number": str(b.get("booking_number") or booking_id[:8])},
        )
        if int(b.get("reschedule_count") or 0) > 0:
            create_notification(
                db,
                user_id=pid,
                title="Rescheduled Puja Assigned",
                body=(
                    f"Booking {b.get('booking_number') or booking_id[:8]} is assigned to you for "
                    f"{b['booking_date'].strftime('%d-%m-%Y')} at {b['start_time'].strftime('%H:%M')}."
                ),
                category="booking",
                link=f"/pujari/bookings/{booking_id}",
                extra_data={"booking_id": booking_id},
            )
    except Exception:
        pass
    db.commit()
    try:
        from app.mail.booking_payload import booking_email_data_from_row, load_service_name
        from app.mail.senders import send_booking_confirmation_email
        from app.meetings.service import public_invite_url_for

        cust = db.execute(
            text("SELECT email, name, preferred_language FROM users WHERE id = CAST(:id AS uuid)"),
            {"id": str(b["customer_id"])},
        ).mappings().first()
        svc_name = load_service_name(
            db, str(b["service_id"]), str((cust or {}).get("preferred_language") or "en")
        )
        if cust and cust.get("email"):
            extra = {"status": "confirmed"}
            data = booking_email_data_from_row(
                dict(b),
                customer_name=str(cust.get("name") or ""),
                service_name=svc_name,
                language=str(cust.get("preferred_language") or "en"),
                extra=extra,
            )
            if str(b.get("mode") or "") == "virtual":
                meet_url = meet_info.get("meeting_url") or b.get("meeting_url")
                invite = meet_info.get("public_invite_url") or public_invite_url_for(
                    b.get("meeting_invite_token") or meet_info.get("meeting_invite_token")
                )
                rows = list(data.extra_rows)
                if meet_url:
                    rows.append(("Google Meet", str(meet_url)))
                if invite:
                    rows.append(("Public invite link", str(invite)))
                data.extra_rows = rows
            send_booking_confirmation_email(to=str(cust["email"]), data=data)
    except Exception:
        pass
    return {
        "ok": True,
        "status": "confirmed",
        "meeting_url": meet_info.get("meeting_url") or b.get("meeting_url"),
        "public_invite_url": meet_info.get("public_invite_url"),
    }


@router.post("/bookings/{booking_id}/reject")
def reject_booking(
    booking_id: str,
    body: BookingRejectIn = BookingRejectIn(),
    user=Depends(require_roles("pujari")),
    db: Session = Depends(get_db),
):
    reason = body.reason
    from app.booking_access import prepare_pujari_booking_action, same_id
    from app.booking_offers import count_invited_offers, reject_offer

    b, booking_id = prepare_pujari_booking_action(db, booking_id, user)
    pid = str(user["id"])
    assigned = same_id(b.get("pujari_id"), pid)
    if start_has_passed(b.get("booking_date"), b.get("start_time")):
        raise HTTPException(400, REQUEST_EXPIRED)
    if not assigned:
        if b.get("pujari_id"):
            raise HTTPException(403, "Not allowed")
        if not reject_offer(db, booking_id, pid, reason):
            raise HTTPException(403, "Not allowed")
        write_audit(db, pid, f"booking_offer_reject:{reason or 'no_reason'}", "booking", booking_id)
        remaining = count_invited_offers(db, booking_id)
        if remaining == 0:
            db.execute(
                text(
                    """
                    UPDATE bookings SET needs_reassignment = TRUE
                    WHERE id = CAST(:id AS uuid) AND pujari_id IS NULL
                    """
                ),
                {"id": booking_id},
            )
            try:
                from app.routers.notifications import notify_ops_staff

                notify_ops_staff(
                    db,
                    title="Booking Needs Pujari Assignment",
                    body=f"{b.get('booking_number') or booking_id[:8]} — all nearby pujaris declined.",
                    category="ops",
                    link="/admin/bookings?status=needs_reassignment",
                )
            except Exception:
                pass
            from app.head_bookings import notify_heads_need_pujari

            notify_heads_need_pujari(db, b)
        db.commit()
        return {"ok": True, "status": "offer_rejected", "invites_remaining": remaining}
    if b["status"] not in ("pending", "pending_acceptance"):
        raise HTTPException(400, "Only pending bookings can be rejected")
    set_booking_status(db, booking_id, "rejected", actor_id=str(user["id"]))
    db.execute(
        text(
            """
            UPDATE bookings SET
              rejection_reason = :reason,
              needs_reassignment = TRUE,
              rejected_at = COALESCE(rejected_at, NOW())
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"reason": reason, "id": booking_id},
    )
    write_audit(db, str(user["id"]), f"booking_reject:{reason or 'no_reason'}", "booking", booking_id)
    try:
        from app.routers.notifications import create_notification, customer_booking_link, notify_super_admins

        create_notification(
            db,
            user_id=str(b["customer_id"]),
            title="Booking Declined",
            body=f"Booking {b.get('booking_number') or booking_id[:8]} was declined by the pujari. We will reassign shortly.",
            category="booking",
            link=customer_booking_link(booking_id),
            extra_data={"booking_id": booking_id},
        )
        notify_super_admins(
            db,
            title="Booking Needs Reassignment",
            body=f"{b.get('booking_number') or booking_id} was rejected by pujari.",
            category="ops",
            link="/admin/bookings?status=needs_reassignment",
        )
    except Exception:
        pass
    from app.head_bookings import notify_heads_need_pujari

    notify_heads_need_pujari(db, b, skip=pid)
    db.commit()
    return {"ok": True, "status": "rejected", "needs_reassignment": True}


@router.post("/bookings/{booking_id}/no-show-penalty")
def mark_no_show_penalty(
    booking_id: str,
    body: NoShowPenaltyIn = NoShowPenaltyIn(),
    admin=Depends(require_permission("manage_bookings")),
    db: Session = Depends(get_db),
):
    """Admin marks accepted pujari as no-show and deducts 100% of that puja's cost from their wallet."""
    ensure_booking_access(db, admin, booking_id, "manage")
    waive = bool(body.waive)
    reason = body.reason
    # Row lock so a double-clicked / concurrent request cannot deduct the penalty twice.
    b = db.execute(
        text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid) FOR UPDATE"), {"id": booking_id}
    ).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    if not b.get("pujari_id"):
        raise HTTPException(400, "No pujari assigned")
    if b["status"] not in ("confirmed", "in_progress", "cancelled", "completed"):
        raise HTTPException(400, "No-show penalty requires an accepted booking")
    if b.get("no_show_marked_at") and int(b.get("no_show_penalty_paise") or 0) > 0 and not waive:
        raise HTTPException(400, "No-show penalty already applied")

    out = apply_no_show_to_booking(
        db,
        b,
        actor_id=str(admin["id"]),
        waive=waive,
        reason=reason,
        auto=False,
    )
    if not out.get("ok"):
        raise HTTPException(400, f"Cannot deduct penalty: {out.get('error') or 'wallet error'}")
    db.commit()
    return {"ok": True, "waived": bool(out.get("waived")), "penalty_paise": int(out.get("penalty_paise") or 0)}


@router.post("/bookings/{booking_id}/start-otp/request")
def request_start_otp(booking_id: str, user=Depends(require_roles("pujari", "admin", "super_admin")), db: Session = Depends(get_db)):
    ensure_booking_access(db, user, booking_id, "manage")
    from app.puja_otp import (
        PURPOSE_START,
        PujaOtpError,
        has_active_display,
        issue_puja_otp,
        otp_window_minutes,
        within_start_window,
    )

    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    if user["role"] in ("pujari", "head_pujari") and str(b["pujari_id"]) != str(user["id"]):
        raise HTTPException(403, "Not allowed")
    if b["status"] != "confirmed":
        raise HTTPException(400, "Booking must be confirmed to start")
    _require_paid(b)
    if puja_day_over(b["booking_date"]):
        raise HTTPException(400, START_DATE_PASSED)
    mins = otp_window_minutes(db)
    if not within_start_window(db, b["booking_date"], b["start_time"]):
        raise HTTPException(400, f"OTP is available only from {mins} minutes before the scheduled start")
    svc = db.execute(
        text("SELECT name FROM services WHERE id = CAST(:id AS uuid)"),
        {"id": str(b["service_id"])},
    ).scalar()
    booking = dict(b)
    booking["service_name"] = svc or "Puja"
    is_resend = has_active_display(booking, PURPOSE_START) or bool(booking.get("otp_sent_at"))
    try:
        issue_puja_otp(
            db, booking, PURPOSE_START, notify=True, is_resend=is_resend, actor_id=str(user["id"])
        )
    except PujaOtpError as e:
        raise HTTPException(e.status, e.message)
    db.commit()
    return {"ok": True, "sent_to": "customer", "window_minutes": mins, "resent": is_resend}


@router.get("/bookings/{booking_id}/start-otp")
def get_start_otp(booking_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    """Customer (and admin) can view start OTP only inside the pre-start window. Never reveal to pujari."""
    ensure_booking_access(db, user, booking_id, "view")
    from app.puja_otp import PURPOSE_START, otp_window_minutes, reveal_display_code, within_start_window

    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    is_customer = str(b["customer_id"]) == str(user["id"])
    is_pujari = str(b.get("pujari_id") or "") == str(user["id"])
    is_admin = user["role"] in ("admin", "super_admin")
    if not (is_customer or is_pujari or is_admin):
        raise HTTPException(403, "Not allowed")
    mins = otp_window_minutes(db)
    in_window = b["status"] == "confirmed" and within_start_window(db, b["booking_date"], b["start_time"])
    code = reveal_display_code(dict(b), PURPOSE_START)
    reveal = bool(code) and in_window and (is_customer or is_admin)
    return {
        "available": in_window and bool(code),
        "window_minutes": mins,
        "status": b["status"],
        "otp_sent_at": b.get("otp_sent_at"),
        "code": code if reveal else None,
        "message": (
            None
            if reveal
            else (
                f"OTP appears here from {mins} minutes before start"
                if b["status"] == "confirmed"
                else "OTP not available for this booking status"
            )
        ),
    }


@router.post("/bookings/{booking_id}/start-otp/verify")
def verify_start_otp(booking_id: str, body: StartOtpVerifyIn, user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    from app.puja_otp import PURPOSE_START, PujaOtpError, otp_window_minutes, verify_puja_otp

    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    if str(b["pujari_id"]) != str(user["id"]):
        raise HTTPException(403, "Not allowed")
    if b["status"] != "confirmed":
        raise HTTPException(400, "Booking must be confirmed")
    _require_paid(b)
    if puja_day_over(b["booking_date"]):
        raise HTTPException(400, START_DATE_PASSED)
    mins = otp_window_minutes(db)
    if _before_start_window(b, mins):
        # Said plainly, and no wrong-code attempt is counted ("Invalid or expired OTP" was misleading).
        raise HTTPException(400, START_TOO_EARLY.format(minutes=mins))
    try:
        verify_puja_otp(db, dict(b), PURPOSE_START, body.code, actor_id=str(user["id"]))
    except PujaOtpError as e:
        db.commit()
        raise HTTPException(e.status, e.message)
    set_booking_status(db, booking_id, "in_progress", actor_id=str(user["id"]))
    write_audit(db, str(user["id"]), "puja_started", "booking", booking_id)
    try:
        from app.routers.notifications import create_notification, customer_booking_link, pujari_booking_link

        num = str(b.get("booking_number") or booking_id[:8])
        create_notification(
            db,
            user_id=str(b["customer_id"]),
            title="Puja Started",
            body=f"Your puja {num} has started.",
            category="booking",
            link=customer_booking_link(booking_id),
            extra_data={"booking_id": booking_id},
            message_key="pujaStarted",
            message_vars={"number": num},
        )
        create_notification(
            db,
            user_id=str(b["pujari_id"]),
            title="Puja Started",
            body=f"Booking {num} is now in progress.",
            category="booking",
            link=pujari_booking_link(booking_id),
            extra_data={"booking_id": booking_id},
            message_key="pujaStarted",
            message_vars={"number": num},
        )
    except Exception:
        pass
    db.commit()
    return {"ok": True, "status": "in_progress"}


@router.post("/bookings/{booking_id}/admin/start")
def admin_start_booking(booking_id: str, body: AdminOverrideIn, user=Depends(require_roles("admin", "super_admin")), db: Session = Depends(get_db)):
    ensure_booking_access(db, user, booking_id, "manage")
    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    if b["status"] != "confirmed":
        raise HTTPException(400, "Booking must be confirmed")
    set_booking_status(db, booking_id, "in_progress", actor_id=str(user["id"]))
    write_audit(db, str(user["id"]), "admin_start_override", "booking", booking_id, reason=body.reason)
    db.commit()
    return {"ok": True, "status": "in_progress", "override": True}


def _require_paid(b) -> None:
    if b.get("payment_status") != "paid":
        raise HTTPException(409, "Waiting for the customer's payment. The puja can start once the booking is paid.")


def _run_completion_pipeline(db: Session, b, booking_id: str, actor_id: str) -> None:
    """Existing completion side effects — call exactly once after status → completed."""
    no_show_blocked = bool(b.get("no_show_marked_at")) and int(b.get("no_show_penalty_paise") or 0) > 0
    # Unpaid bookings (e.g. recurring children never paid) earn no settlement or rewards.
    paid = b.get("payment_status") == "paid"
    svc = db.execute(
        text("SELECT * FROM services WHERE id = CAST(:id AS uuid)"),
        {"id": str(b["service_id"])},
    ).mappings().first()
    base = int(b["base_price_paise"])
    payable = pujari_dakshina_paise(svc, base, b.get("package_type"))
    reimbursement = int(b.get("pujari_reimbursement_paise") or 0)
    # A repayment the customer didn't pay for would come out of B-Seva's share (none today: Premium's kit is not repaid).
    charged = sum(int(b.get(k) or 0) for k in ("samagri_charge_paise", "alankaram_charge_paise", "food_charge_paise"))
    platform = base - payable - max(0, reimbursement - charged)
    # The samagri kit the customer paid for (Standard) is repaid to the pujari offline by a Super Admin: shown on
    # the settlement, not part of its amount. Other repayments (alankaram, food) stay in the settlement.
    samagri_kit = min(reimbursement, int(b.get("samagri_charge_paise") or 0)) if b.get("samagri_requested") else 0
    reimbursement_in_settlement = reimbursement - samagri_kit
    settlement_total = payable + reimbursement_in_settlement
    due = pujari_next_payday(db, str(b["pujari_id"]))
    try:
        st = b.get("settlement_status") or "not_applicable"
        if st != "legacy" and not no_show_blocked and paid:
            db.execute(
                text(
                    """
                    INSERT INTO settlements (
                      booking_id, pujari_id, customer_payment_paise, base_puja_paise,
                      platform_fee_paise, gst_paise, pujari_payable_paise, settlement_amount_paise,
                      due_date, status, reimbursement_paise, samagri_kit_paise
                    ) VALUES (
                      CAST(:bid AS uuid), CAST(:pid AS uuid), :pay, :base, :plat, :gst, :payable, :settle, :due, 'pending', :reimb, :kit
                    )
                    ON CONFLICT (booking_id) DO NOTHING
                    """
                ),
                {
                    "bid": booking_id,
                    "pid": str(b["pujari_id"]),
                    "pay": int(b["total_paise"]),
                    "base": base,
                    "plat": platform,
                    "gst": int(b["gst_amount_paise"] or 0),
                    "payable": payable,
                    "settle": settlement_total,
                    "due": due,
                    "reimb": reimbursement_in_settlement,
                    "kit": samagri_kit,
                },
            )
            db.execute(
                text("UPDATE bookings SET settlement_status = 'pending', pujari_payable_paise = :p WHERE id = CAST(:id AS uuid)"),
                {"p": settlement_total, "id": booking_id},
            )
    except Exception:
        pass
    if paid:
        _maybe_loyalty(db, str(b["pujari_id"]), booking_id)
        _maybe_referral_reward(db, str(b["customer_id"]), booking_id)
    try:
        from app.invoice_docs import create_settlement_invoice

        sett = db.execute(
            text("SELECT * FROM settlements WHERE booking_id = CAST(:id AS uuid)"),
            {"id": booking_id},
        ).mappings().first()
        if sett and str(sett.get("status") or "") != "blocked":
            create_settlement_invoice(db, booking=dict(b), settlement=dict(sett))
    except Exception:
        pass
    write_audit(db, actor_id, "puja_completed", "booking", booking_id)
    try:
        from app.routers.notifications import create_notification, pujari_booking_link

        num = str(b.get("booking_number") or booking_id[:8])
        create_notification(
            db,
            user_id=str(b["customer_id"]),
            title="Puja Completed",
            body=f"Your puja {num} is complete. Thank you for booking with BSeva.",
            category="booking",
            link="/customer/history",
            extra_data={"booking_id": booking_id},
            message_key="completed",
            message_vars={"number": num},
        )
        if b.get("pujari_id"):
            create_notification(
                db,
                user_id=str(b["pujari_id"]),
                title="Booking Completed",
                body=f"Booking {num} was marked complete.",
                category="booking",
                link=pujari_booking_link(booking_id),
                extra_data={"booking_id": booking_id},
                message_key="completed",
                message_vars={"number": num},
            )
    except Exception:
        pass


@router.post("/bookings/{booking_id}/complete")
def complete_booking(booking_id: str, user=Depends(require_roles("pujari", "admin", "super_admin")), db: Session = Depends(get_db)):
    """Pujari cannot bypass customer completion OTP. Admin must use /admin/complete."""
    ensure_booking_access(db, user, booking_id, "manage")
    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    if user["role"] in ("pujari", "head_pujari"):
        raise HTTPException(
            400,
            "Waiting for customer completion verification. Ask the customer to enter the Completion OTP in their BSeva app.",
        )
    raise HTTPException(400, "Admins must use the auditable /bookings/{id}/admin/complete override")


@router.post("/bookings/{booking_id}/complete-otp/request")
def request_complete_otp(booking_id: str, user=Depends(require_roles("pujari", "admin", "super_admin")), db: Session = Depends(get_db)):
    ensure_booking_access(db, user, booking_id, "manage")
    from app.puja_otp import (
        PURPOSE_COMPLETE,
        PujaOtpError,
        complete_otp_before_minutes,
        has_active_display,
        issue_puja_otp,
        within_complete_window,
    )

    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    if user["role"] in ("pujari", "head_pujari") and str(b["pujari_id"]) != str(user["id"]):
        raise HTTPException(403, "Not allowed")
    if b["status"] != "in_progress":
        raise HTTPException(400, "Booking must be in progress")
    booking = dict(b)
    svc = db.execute(text("SELECT name FROM services WHERE id = CAST(:id AS uuid)"), {"id": str(b["service_id"])}).scalar()
    booking["service_name"] = svc or "Puja"
    if not within_complete_window(db, booking):
        mins = complete_otp_before_minutes(db)
        raise HTTPException(400, f"Completion OTP is available from {mins} minutes before the expected end")
    is_resend = has_active_display(booking, PURPOSE_COMPLETE) or bool(booking.get("complete_otp_sent_at"))
    try:
        issue_puja_otp(
            db, booking, PURPOSE_COMPLETE, notify=True, is_resend=is_resend, actor_id=str(user["id"])
        )
    except PujaOtpError as e:
        raise HTTPException(e.status, e.message)
    db.commit()
    return {"ok": True, "sent_to": "pujari", "resent": is_resend}


@router.get("/bookings/{booking_id}/complete-otp")
def get_complete_otp(booking_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    """Pujari (and admin) see completion OTP. Customer never receives the code from this API."""
    ensure_booking_access(db, user, booking_id, "view")
    from app.puja_otp import (
        PURPOSE_COMPLETE,
        complete_otp_before_minutes,
        expected_end_utc,
        reveal_display_code,
        within_complete_window,
    )

    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    is_customer = str(b["customer_id"]) == str(user["id"])
    is_pujari = str(b.get("pujari_id") or "") == str(user["id"])
    is_admin = user["role"] in ("admin", "super_admin")
    if not (is_customer or is_pujari or is_admin):
        raise HTTPException(403, "Not allowed")
    booking = dict(b)
    in_window = within_complete_window(db, booking)
    code = reveal_display_code(booking, PURPOSE_COMPLETE)
    reveal = bool(code) and in_window and (is_pujari or is_admin)
    end = expected_end_utc(db, booking)
    return {
        "available": in_window and bool(code),
        "window_minutes": complete_otp_before_minutes(db),
        "status": b["status"],
        "expected_end_at": end.isoformat(),
        "otp_sent_at": b.get("complete_otp_sent_at"),
        "code": code if reveal else None,
        "customer_can_verify": is_customer and in_window and bool(code) and b["status"] == "in_progress",
        "message": (
            None
            if reveal
            else (
                "Share the Completion OTP with the customer when the Puja is finished."
                if is_pujari and in_window
                else (
                    "Enter the Completion OTP your pujari shares when the Puja is finished."
                    if is_customer
                    else "Completion OTP is not available yet."
                )
            )
        ),
    }


@router.post("/bookings/{booking_id}/complete-otp/verify")
def verify_complete_otp(booking_id: str, body: CompleteOtpVerifyIn, user=Depends(current_user), db: Session = Depends(get_db)):
    ensure_booking_access(db, user, booking_id, "manage")
    from app.puja_otp import PURPOSE_COMPLETE, PujaOtpError, verify_puja_otp

    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    is_customer = str(b["customer_id"]) == str(user["id"]) and user["role"] == "customer"
    if not is_customer:
        raise HTTPException(403, "Only the customer can verify the completion OTP")
    if b["status"] != "in_progress":
        raise HTTPException(400, "Booking must be in progress")
    try:
        verify_puja_otp(db, dict(b), PURPOSE_COMPLETE, body.code, actor_id=str(user["id"]))
    except PujaOtpError as e:
        db.commit()
        raise HTTPException(e.status, e.message)
    set_booking_status(db, booking_id, "completed", actor_id=str(user["id"]))
    _run_completion_pipeline(db, b, booking_id, str(user["id"]))
    db.commit()
    return {"ok": True, "status": "completed"}


@router.post("/bookings/{booking_id}/admin/complete")
def admin_complete_booking(booking_id: str, body: AdminOverrideIn, user=Depends(require_roles("admin", "super_admin")), db: Session = Depends(get_db)):
    ensure_booking_access(db, user, booking_id, "manage")
    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    if b["status"] != "in_progress":
        raise HTTPException(400, "Booking must be in progress")
    set_booking_status(db, booking_id, "completed", actor_id=str(user["id"]))
    write_audit(db, str(user["id"]), "admin_complete_override", "booking", booking_id, reason=body.reason)
    _run_completion_pipeline(db, b, booking_id, str(user["id"]))
    db.commit()
    return {"ok": True, "status": "completed", "override": True}


def _maybe_loyalty(db: Session, pujari_id: str, booking_id: str) -> None:
    if not get_setting(db, "loyalty_pujari_active", True):
        return
    threshold = int(get_setting(db, "loyalty_pujari_puja_count", 10))
    reward = int(get_setting(db, "loyalty_pujari_reward_paise", 50000))
    count = db.execute(
        text("SELECT COUNT(*) FROM bookings WHERE pujari_id = CAST(:id AS uuid) AND status = 'completed'"),
        {"id": pujari_id},
    ).scalar() or 0
    if count < threshold or count % threshold != 0:
        return
    exists = db.execute(
        text(
            """
            SELECT 1 FROM reward_ledger
            WHERE user_id = CAST(:u AS uuid) AND reward_type = 'pujari_loyalty'
              AND reference_booking_id = CAST(:b AS uuid)
            """
        ),
        {"u": pujari_id, "b": booking_id},
    ).first()
    if exists:
        return
    camp = db.execute(text("SELECT id FROM reward_campaigns WHERE code = 'PUJARI_LOYALTY_10'")).first()
    db.execute(
        text(
            """
            INSERT INTO reward_ledger (user_id, campaign_id, reward_type, reference_booking_id, amount_paise, status, credited_at)
            VALUES (CAST(:u AS uuid), :c, 'pujari_loyalty', CAST(:b AS uuid), :amt, 'credited', NOW())
            """
        ),
        {"u": pujari_id, "c": camp[0] if camp else None, "b": booking_id, "amt": reward},
    )
    try:
        apply_wallet(db, pujari_id, reward, "credit", "Pujari loyalty reward", booking_id)
    except ValueError:
        pass


def _maybe_referral_reward(db: Session, customer_id: str, booking_id: str) -> None:
    ref = db.execute(
        text("SELECT * FROM referrals WHERE referee_id = CAST(:id AS uuid) AND status = 'pending'"),
        {"id": customer_id},
    ).mappings().first()
    if not ref:
        return
    if str(ref["referrer_id"]) == str(customer_id):
        return
    scope = str(ref.get("role_scope") or "customer")
    if scope == "customer" and not get_setting(db, "referral_customer_active", True):
        return
    if scope == "pujari" and not get_setting(db, "referral_pujari_active", True):
        return
    # First completed booking qualifies
    prior = db.execute(
        text(
            """
            SELECT COUNT(*) FROM bookings
            WHERE customer_id = CAST(:id AS uuid) AND status = 'completed' AND id <> CAST(:b AS uuid)
            """
        ),
        {"id": customer_id, "b": booking_id},
    ).scalar() or 0
    if prior > 0:
        return
    # Duplicate reward protection
    already = db.execute(
        text(
            """
            SELECT 1 FROM reward_ledger
            WHERE reference_user_id = CAST(:ref AS uuid)
              AND reward_type IN ('customer_referral', 'pujari_referral')
              AND status = 'credited'
            """
        ),
        {"ref": customer_id},
    ).first()
    if already:
        db.execute(
            text("UPDATE referrals SET status = 'rewarded', qualified_booking_id = CAST(:b AS uuid) WHERE id = :id"),
            {"b": booking_id, "id": ref["id"]},
        )
        return
    if scope != "pujari":
        from app.customer_wallet import customer_wallet_enabled

        if not customer_wallet_enabled(db):
            # Customer rewards are wallet credit: with the customer wallet off none is given (and none is owed).
            return
    if scope == "pujari":
        reward = int(get_setting(db, "referral_pujari_reward_paise", 10000))
        rtype = "pujari_referral"
        note = "Pujari referral reward"
    else:
        reward = int(get_setting(db, "referral_customer_reward_paise", 10000))
        rtype = "customer_referral"
        note = "Customer referral reward"
    db.execute(
        text(
            """
            UPDATE referrals SET status = 'rewarded', qualified_booking_id = CAST(:b AS uuid)
            WHERE id = :id
            """
        ),
        {"b": booking_id, "id": ref["id"]},
    )
    db.execute(
        text(
            """
            INSERT INTO reward_ledger (user_id, reward_type, reference_booking_id, reference_user_id, amount_paise, status, credited_at)
            VALUES (CAST(:u AS uuid), :rt, CAST(:b AS uuid), CAST(:ref AS uuid), :amt, 'credited', NOW())
            """
        ),
        {"u": str(ref["referrer_id"]), "rt": rtype, "b": booking_id, "ref": customer_id, "amt": reward},
    )
    try:
        apply_wallet(db, str(ref["referrer_id"]), reward, "credit", note, booking_id)
    except ValueError:
        pass


@router.post("/bookings/{booking_id}/ratings")
def submit_rating(booking_id: str, body: RatingIn, user=Depends(current_user), db: Session = Depends(get_db)):
    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    if b["status"] != "completed":
        raise HTTPException(400, "Booking must be completed")
    if str(user["id"]) not in (str(b["customer_id"]), str(b["pujari_id"])):
        raise HTTPException(403, "Not allowed")
    if not b["pujari_id"]:
        raise HTTPException(400, "No Pujari was assigned to this booking")
    role_from = "customer" if str(user["id"]) == str(b["customer_id"]) else "pujari"
    to_id = str(b["pujari_id"]) if role_from == "customer" else str(b["customer_id"])
    existing = db.execute(
        text("SELECT skipped FROM ratings WHERE booking_id = CAST(:b AS uuid) AND from_user_id = CAST(:f AS uuid)"),
        {"b": booking_id, "f": user["id"]},
    ).first()
    if existing is not None and not existing[0]:
        # One rating per person per booking: never silently overwrite a submitted rating.
        raise HTTPException(409, "You have already rated this puja.")
    if body.skip and existing is not None:
        return {"ok": True, "rating_status": b.get("rating_status"), "my_rating": "skipped"}
    if body.skip:
        db.execute(
            text(
                """
                INSERT INTO ratings (booking_id, from_user_id, to_user_id, role_from, stars, skipped)
                VALUES (CAST(:b AS uuid), CAST(:f AS uuid), CAST(:t AS uuid), :r, 1, TRUE)
                ON CONFLICT (booking_id, from_user_id) DO UPDATE SET skipped = TRUE
                """
            ),
            {"b": booking_id, "f": user["id"], "t": to_id, "r": role_from},
        )
    else:
        if not body.stars:
            raise HTTPException(400, "stars required unless skip")
        db.execute(
            text(
                """
                INSERT INTO ratings (booking_id, from_user_id, to_user_id, role_from, stars, comment, skipped, moderation_status)
                VALUES (CAST(:b AS uuid), CAST(:f AS uuid), CAST(:t AS uuid), :r, :s, :c, FALSE, 'pending')
                ON CONFLICT (booking_id, from_user_id) DO UPDATE SET
                  stars = EXCLUDED.stars, comment = EXCLUDED.comment, skipped = FALSE, moderation_status = 'pending'
                """
            ),
            {"b": booking_id, "f": user["id"], "t": to_id, "r": role_from, "s": body.stars, "c": body.comment},
        )
    # Update rating_status
    rows = db.execute(
        text("SELECT role_from, skipped FROM ratings WHERE booking_id = CAST(:b AS uuid)"),
        {"b": booking_id},
    ).mappings().all()
    roles = {r["role_from"] for r in rows if not r["skipped"]}
    skipped = {r["role_from"] for r in rows if r["skipped"]}
    if "customer" in roles and "pujari" in roles:
        st = "completed"
    elif "customer" in roles:
        st = "customer_done"
    elif "pujari" in roles:
        st = "pujari_done"
    elif skipped:
        st = "skipped"
    else:
        st = "pending"
    db.execute(text("UPDATE bookings SET rating_status = :s WHERE id = CAST(:id AS uuid)"), {"s": st, "id": booking_id})
    db.commit()
    return {"ok": True, "rating_status": st, "my_rating": "skipped" if body.skip else "rated"}


@router.get("/ratings/pending")
def pending_ratings(user=Depends(current_user), db: Session = Depends(get_db)):
    """Completed bookings (last 60 days) the signed-in customer / pujari has not rated or skipped yet.
    Drives the post-puja rating prompt; each person is tracked separately."""
    role = str(user.get("role") or "")
    if role == "customer":
        own, other_join, counterpart = "b.customer_id", "LEFT JOIN users o ON o.id = b.pujari_id", "pujari"
    elif role in ("pujari", "head_pujari"):
        own, other_join, counterpart = "b.pujari_id", "LEFT JOIN users o ON o.id = b.customer_id", "customer"
    else:
        return []
    rows = db.execute(
        text(
            f"""
            SELECT b.id AS booking_id, b.booking_number, b.booking_date, s.name AS service_name,
                   o.name AS counterpart_name
            FROM bookings b
            JOIN services s ON s.id = b.service_id
            {other_join}
            WHERE {own} = CAST(:u AS uuid)
              AND b.status = 'completed'
              AND b.pujari_id IS NOT NULL
              AND COALESCE(b.completed_at, b.updated_at, b.created_at) >= NOW() - INTERVAL '60 days'
              AND NOT EXISTS (
                SELECT 1 FROM ratings r WHERE r.booking_id = b.id AND r.from_user_id = CAST(:u AS uuid)
              )
            ORDER BY COALESCE(b.completed_at, b.updated_at) DESC NULLS LAST
            LIMIT 10
            """
        ),
        {"u": user["id"]},
    ).mappings().all()
    out = []
    for r in rows:
        d = row_dict(r)
        d["counterpart_role"] = counterpart
        out.append(d)
    return out


@router.post("/bookings/{booking_id}/location")
def ping_location(booking_id: str, body: LocationPingIn, user=Depends(require_roles("pujari", "head_pujari")), db: Session = Depends(get_db)):
    from app.booking_tracking import maybe_detect_arrival, tracking_should_be_active

    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    if str(b["pujari_id"]) != str(user["id"]):
        raise HTTPException(403, "Not allowed")
    booking = dict(b)
    if not tracking_should_be_active(db, booking):
        raise HTTPException(400, "Live tracking is not active for this booking")
    try:
        db.execute(
            text(
                """
                INSERT INTO pujari_location_pings (booking_id, pujari_id, latitude, longitude, accuracy_m)
                VALUES (CAST(:b AS uuid), CAST(:p AS uuid), :lat, :lng, :acc)
                """
            ),
            {
                "b": booking_id,
                "p": user["id"],
                "lat": body.latitude,
                "lng": body.longitude,
                "acc": body.accuracy_m,
            },
        )
    except Exception:
        db.execute(
            text(
                """
                INSERT INTO pujari_location_pings (booking_id, pujari_id, latitude, longitude)
                VALUES (CAST(:b AS uuid), CAST(:p AS uuid), :lat, :lng)
                """
            ),
            {"b": booking_id, "p": user["id"], "lat": body.latitude, "lng": body.longitude},
        )
    arrived = maybe_detect_arrival(
        db, booking, lat=body.latitude, lng=body.longitude, accuracy_m=body.accuracy_m
    )
    try:
        from app.routers.notifications import create_notification

        already = db.execute(
            text(
                """
                SELECT id FROM notifications
                WHERE user_id = CAST(:uid AS uuid)
                  AND category = 'pujari_arriving'
                  AND COALESCE(link, '') LIKE :needle
                  AND created_at > NOW() - INTERVAL '12 hours'
                LIMIT 1
                """
            ),
            {"uid": str(b["customer_id"]), "needle": f"%{booking_id}%"},
        ).first()
        if not already:
            num = str(b.get("booking_number") or booking_id[:8])
            create_notification(
                db,
                user_id=str(b["customer_id"]),
                title="Pujari Is on the Way",
                body=f"Live tracking is available for booking {num}.",
                category="pujari_arriving",
                link=f"/booking/{booking_id}",
                extra_data={"booking_id": booking_id},
                message_key="arriving",
                message_vars={"number": num},
            )
        if arrived:
            arrived_note = db.execute(
                text(
                    """
                    SELECT id FROM notifications
                    WHERE user_id = CAST(:uid AS uuid)
                      AND category = 'pujari_arrived'
                      AND COALESCE(link, '') LIKE :needle
                      AND created_at > NOW() - INTERVAL '12 hours'
                    LIMIT 1
                    """
                ),
                {"uid": str(b["customer_id"]), "needle": f"%{booking_id}%"},
            ).first()
            if not arrived_note:
                num = str(b.get("booking_number") or booking_id[:8])
                create_notification(
                    db,
                    user_id=str(b["customer_id"]),
                    title="Pujari Has Arrived",
                    body=f"Your pujari has reached the puja location for booking {num}.",
                    category="pujari_arrived",
                    link=f"/booking/{booking_id}",
                    extra_data={"booking_id": booking_id},
                    message_key="arrived",
                    message_vars={"number": num},
                )
    except Exception:
        pass
    db.commit()
    return {"ok": True, "arrived": arrived, "tracking_active": not arrived}


@router.get("/bookings/{booking_id}/location")
def get_location(booking_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    ensure_booking_access(db, user, booking_id, "view")
    from app.booking_tracking import location_payload, tracking_should_be_active

    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    is_admin = user["role"] in ("admin", "super_admin")
    is_customer = str(user["id"]) == str(b["customer_id"])
    is_pujari = str(user["id"]) == str(b["pujari_id"])
    if not (is_admin or is_customer or is_pujari):
        raise HTTPException(403, "Not allowed")
    booking = dict(b)
    ping = None
    if tracking_should_be_active(db, booking) or is_admin:
        try:
            ping = db.execute(
                text(
                    """
                    SELECT latitude, longitude, recorded_at, accuracy_m FROM pujari_location_pings
                    WHERE booking_id = CAST(:b AS uuid)
                      AND (CAST(:p AS uuid) IS NULL OR pujari_id = CAST(:p AS uuid))
                    ORDER BY recorded_at DESC LIMIT 1
                    """
                ),
                {"b": booking_id, "p": str(b["pujari_id"]) if b["pujari_id"] else None},
            ).mappings().first()
        except Exception:
            ping = db.execute(
                text(
                    """
                    SELECT latitude, longitude, recorded_at FROM pujari_location_pings
                    WHERE booking_id = CAST(:b AS uuid)
                      AND (CAST(:p AS uuid) IS NULL OR pujari_id = CAST(:p AS uuid))
                    ORDER BY recorded_at DESC LIMIT 1
                    """
                ),
                {"b": booking_id, "p": str(b["pujari_id"]) if b["pujari_id"] else None},
            ).mappings().first()
    include_dest = is_customer or is_admin or (is_pujari and booking.get("latitude") is not None)
    # Pujari only receives destination coords if booking_for_role would already unlock them.
    if is_pujari and not is_admin:
        from app.booking_visibility import can_pujari_see_full

        unlocked = booking.get("status") in ("in_progress", "completed", "cancelled") or can_pujari_see_full(
            db, booking.get("booking_date"), booking.get("start_time")
        )
        include_dest = include_dest and unlocked
        if not unlocked:
            booking = {**booking, "latitude": None, "longitude": None}
    out = location_payload(
        db,
        booking,
        dict(ping) if ping else None,
        include_destination=include_dest,
    )
    if not tracking_should_be_active(db, booking) and not is_admin:
        out["latitude"] = None
        out["longitude"] = None
        out["available"] = False
    return out


@router.get("/pujari/tracking-assignments")
def pujari_tracking_assignments(user=Depends(require_roles("pujari", "head_pujari")), db: Session = Depends(get_db)):
    from app.booking_tracking import gps_interval_seconds, tracking_should_be_active

    rows = db.execute(
        text(
            """
            SELECT * FROM bookings
            WHERE pujari_id = CAST(:pid AS uuid)
              AND status = 'confirmed'
              AND COALESCE(mode, 'in_person') <> 'virtual'
              AND COALESCE(booking_kind, 'puja') = 'puja'
            ORDER BY booking_date, start_time
            """
        ),
        {"pid": str(user["id"])},
    ).mappings().all()
    items = []
    interval = gps_interval_seconds(db)
    for r in rows:
        booking = dict(r)
        if tracking_should_be_active(db, booking):
            items.append(
                {
                    "booking_id": str(booking["id"]),
                    "booking_number": booking.get("booking_number"),
                    "gps_interval_seconds": interval,
                }
            )
    return {"items": items, "gps_interval_seconds": interval}


@router.get("/settlements")
def list_settlements(
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
    status: str | None = Query(None),
    q: str | None = Query(None),
    date_from: date | None = Query(None),
    date_to: date | None = Query(None),
    user=Depends(current_user),
    db: Session = Depends(get_db),
):
    if user["role"] not in ("super_admin", "pujari", "head_pujari"):
        # Settlements are Super Admin only on the back office (pujaris see their own below).
        raise HTTPException(403, "Not allowed")

    # Also runs from the background worker; here it keeps the list current without one.
    days = cycle_days(db)
    run_due_settlements(db)
    db.commit()

    if user["role"] != "super_admin":
        rows = db.execute(
            text("SELECT * FROM settlements WHERE pujari_id = CAST(:id AS uuid) ORDER BY created_at DESC"),
            {"id": user["id"]},
        ).mappings().all()
        return [row_dict(r) for r in rows]

    extra = ""
    filter_params: dict = {}
    st = (status or "").strip().lower()
    if st in {"pending", "eligible", "settled", "blocked"}:
        extra += " AND s.status = :status "
        filter_params["status"] = st
    elif st == "awaiting":
        extra += " AND s.status IN ('pending', 'eligible') "
    query = (q or "").strip()
    if query:
        extra += """
          AND (
            COALESCE(b.booking_number, '') ILIKE :q
            OR COALESCE(pu.name, '') ILIKE :q
            OR COALESCE(cu.name, '') ILIKE :q
            OR CAST(s.booking_id AS text) ILIKE :q
          )
        """
        filter_params["q"] = f"%{query}%"
    if date_from:
        extra += " AND COALESCE(s.due_date, s.created_at::date) >= :date_from "
        filter_params["date_from"] = date_from
    if date_to:
        extra += " AND COALESCE(s.due_date, s.created_at::date) <= :date_to "
        filter_params["date_to"] = date_to

    join_sql = """
        FROM settlements s
        LEFT JOIN bookings b ON b.id = s.booking_id
        LEFT JOIN users pu ON pu.id = s.pujari_id
        LEFT JOIN users cu ON cu.id = b.customer_id
    """
    total = int(
        db.execute(text(f"SELECT COUNT(*) {join_sql} WHERE 1=1 {extra}"), filter_params).scalar() or 0
    )
    stats = db.execute(
        text(
            """
            SELECT
              COUNT(*) FILTER (WHERE status IN ('pending', 'eligible')) AS awaiting,
              COUNT(*) FILTER (WHERE status = 'settled') AS settled,
              COUNT(*) FILTER (WHERE status = 'blocked') AS blocked
            FROM settlements
            """
        )
    ).mappings().first()
    rows = db.execute(
        text(
            f"""
            SELECT s.*, b.booking_number, pu.name AS pujari_name, cu.name AS customer_name,
              COALESCE(done.actor_name, ov.name) AS processed_by_name,
              COALESCE(done.actor_email, ov.email) AS processed_by_email,
              COALESCE(ok.actor_name, ov.name) AS approved_by_name,
              COALESCE(ok.actor_email, ov.email) AS approved_by_email
            {join_sql}
            LEFT JOIN users ov ON ov.id = s.override_by
            LEFT JOIN LATERAL (
              SELECT actor_name, actor_email FROM security_audit_log
              WHERE settlement_id = s.id AND action = 'settled' ORDER BY created_at DESC LIMIT 1
            ) done ON TRUE
            LEFT JOIN LATERAL (
              SELECT actor_name, actor_email FROM security_audit_log
              WHERE settlement_id = s.id AND action = 'approved' ORDER BY created_at DESC LIMIT 1
            ) ok ON TRUE
            WHERE 1=1 {extra}
            ORDER BY s.created_at DESC
            LIMIT :lim OFFSET :off
            """
        ),
        {**filter_params, "lim": limit, "off": (page - 1) * limit},
    ).mappings().all()
    return {
        "items": [row_dict(r) for r in rows],
        "total": total,
        "page": page,
        "limit": limit,
        "pages": max(1, (total + limit - 1) // limit) if total else 1,
        "hold_days": days,
        "stats": {
            "awaiting": int((stats or {}).get("awaiting") or 0),
            "settled": int((stats or {}).get("settled") or 0),
            "blocked": int((stats or {}).get("blocked") or 0),
        },
    }


OFFLINE_METHODS = {
    "neft": "NEFT", "imps": "IMPS", "rtgs": "RTGS", "upi": "UPI",
    "cheque": "Cheque", "cash": "Cash", "other": "Other",
}
_OFFLINE_REF = re.compile(r"^[A-Z0-9][A-Z0-9/_-]{5,39}$")
OFFLINE_MAX_AGE_DAYS = 60


def offline_reference(raw: str | None) -> str:
    """UTR / UPI / cheque reference as stored: spaces removed, upper case. The web sends it the same way."""
    return re.sub(r"\s+", "", str(raw or "")).upper()


def _check_offline_payment(db: Session, settlement_id: str, body: SettlementOverrideIn) -> tuple[str, str, date]:
    from app.settlement_cycle import today_ist

    method = str(body.payment_method or "").strip().lower()
    if method not in OFFLINE_METHODS:
        raise HTTPException(400, "Choose how the pujari was paid (NEFT, IMPS, RTGS, UPI, cheque, cash or other).")
    ref = offline_reference(body.payment_reference)
    if not ref:
        raise HTTPException(400, "Enter the payment reference (UTR / transaction ID) of the payment you made.")
    if not _OFFLINE_REF.fullmatch(ref):
        raise HTTPException(400, "The payment reference should be 6–40 letters or digits (for NEFT, the 16–22 character UTR).")
    today = today_ist()
    paid_on = body.paid_on or today
    if paid_on > today:
        raise HTTPException(400, "The payment date can't be in the future.")
    if (today - paid_on).days > OFFLINE_MAX_AGE_DAYS:
        raise HTTPException(400, f"The payment date is more than {OFFLINE_MAX_AGE_DAYS} days ago. Check the date.")
    dup = db.execute(
        text(
            """
            SELECT s.id, b.booking_number FROM settlements s LEFT JOIN bookings b ON b.id = s.booking_id
            WHERE upper(s.payment_reference) = :r AND s.payment_method IS NOT NULL AND s.id <> CAST(:id AS uuid)
            LIMIT 1
            """
        ),
        {"r": ref, "id": settlement_id},
    ).first()
    if dup:
        raise HTTPException(409, f"This reference is already recorded for booking {dup[1] or str(dup[0])[:8]}. Check the UTR.")
    return method, ref, paid_on


@router.get("/settlements/{settlement_id}/offline-preview")
def offline_payment_preview(settlement_id: str, user=Depends(require_super_admin), db: Session = Depends(get_db)):
    """What the Super Admin should pay outside B-Seva: the amount after any penalty the pujari owes, and where."""
    from app.payouts import service as payout_service
    from app.payouts.verification import verification_summary
    from app.settlement_cycle import payout_mode

    s = sa.settlement_for_action(db, settlement_id)
    split = payout_service.payout_split(db, s)
    try:
        dest = payout_service.pujari_payout_details(db, str(s["pujari_id"]))
        destination = {"instrument": dest.get("instrument"), "masked": dest.get("masked")}
    except HTTPException:
        destination = None
    v = verification_summary(db, str(s["pujari_id"]))
    name = db.execute(text("SELECT name FROM users WHERE id = CAST(:id AS uuid)"), {"id": str(s["pujari_id"])}).scalar()
    return {
        "mode": payout_mode(db),
        "pujari_id": str(s["pujari_id"]),
        "pujari_name": name,
        "gross_paise": split["gross_paise"],
        "penalty_recovered_paise": split["penalty_recovered_paise"],
        "net_paise": split["net_paise"],
        "destination": destination,
        "verified": bool(v.get("payable")),
        "verification_message": v.get("message"),
        "methods": [{"value": k, "label": v_} for k, v_ in OFFLINE_METHODS.items()],
    }


def _notify_offline_paid(db: Session, s: dict, *, net: int, method: str, ref: str) -> None:
    try:
        from app.routers.notifications import create_notification

        num = db.execute(
            text("SELECT booking_number FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": str(s["booking_id"])}
        ).scalar() or str(s["booking_id"])[:8]
        amount = f"₹{net / 100:,.0f}" if net % 100 == 0 else f"₹{net / 100:,.2f}"
        label = OFFLINE_METHODS[method]
        create_notification(
            db,
            user_id=str(s["pujari_id"]),
            title="Settlement Paid",
            body=f"{amount} for booking {num} has been paid to you by {label}. Reference: {ref}.",
            category="payment",
            link="/pujari/earnings",
            extra_data={"settlement_id": str(s["id"])},
            message_key="settlementPaid",
            message_vars={"amount": amount, "number": num, "method": label, "reference": ref},
        )
    except Exception:
        logger.exception("SETTLEMENT_PAID_NOTIFY_FAILED settlement=%s", s.get("id"))


def _settle_offline(db: Session, user: dict, s: dict, *, settlement_id: str, body: SettlementOverrideIn,
                    method: str, ref: str, paid_on: date, audit: dict) -> int:
    """Record a payment made outside B-Seva. Credits no wallet: the money already went to the pujari's bank.
    A penalty the pujari owes is kept back from what should be paid (as a bank payout does) and cleared here."""
    from app.payouts import service as payout_service

    split = payout_service.payout_split(db, s, lock=True)
    net, recovered = split["net_paise"], split["penalty_recovered_paise"]
    if recovered > 0:
        apply_wallet(db, str(s["pujari_id"]), recovered, "credit", f"Penalty recovered from settlement {settlement_id[:8]}",
                     str(s["booking_id"]), f"OFFLINE-RECOVER-{settlement_id}", allow_overdraft=True)
    try:
        db.execute(
            text(
                """
                UPDATE settlements SET status = 'settled', settled_at = NOW(), override_flag = TRUE,
                  override_reason = :r, override_by = CAST(:u AS uuid), payment_reference = :pref,
                  payment_method = :m, paid_offline_on = :on, paid_offline_paise = :net
                WHERE id = CAST(:id AS uuid)
                """
            ),
            {"r": body.reason.strip(), "u": user["id"], "pref": ref, "m": method, "on": paid_on, "net": net, "id": settlement_id},
        )
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "This reference is already recorded for another settlement. Check the UTR.")
    db.execute(text("UPDATE bookings SET settlement_status = 'settled' WHERE id = CAST(:id AS uuid)"), {"id": str(s["booking_id"])})
    sa.log_event(db, user, "settled", "success", reason=f"Paid offline by {OFFLINE_METHODS[method]} on {paid_on}: {body.reason.strip()}", **audit)
    return net


@router.post("/settlements/{settlement_id}/override")
def override_settlement(
    settlement_id: str,
    body: SettlementOverrideIn,
    request: Request,
    user=Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    from app.settlement_cycle import payout_mode

    ip = rate_limit.client_ip(request)
    reference = (body.payment_reference or "").strip() or None
    action = "settlement_override" if body.mark_settled else "settlement_note"
    # Bank mode: pujaris are paid to their bank, so "settle" means recording a payment made outside B-Seva.
    offline = body.mark_settled and payout_mode(db) == "bank"
    try:
        amount = int(sa.settlement_for_action(db, settlement_id)["settlement_amount_paise"] or 0)
        if offline:
            method, reference, paid_on = _check_offline_payment(db, settlement_id, body)
    except HTTPException as e:
        if e.status_code in (400, 409):
            sa.log_failure(db, user, action, str(e.detail), settlement_id=settlement_id, reference=reference, ip=ip)
        raise
    audit = {"settlement_id": settlement_id, "amount_paise": amount, "reference": reference, "ip": ip}
    sa.verify_challenge(
        db,
        user,
        challenge_id=str(body.challenge_id),
        otp=body.otp,
        mpin=body.mpin,
        action=action,
        audit_action=action,
        ip=ip,
        settlement_id=settlement_id,
        amount_paise=amount,
        reference=reference,
    )
    # Row lock: a concurrent override or the auto-settle sweep waits here, then sees status='settled'.
    s = db.execute(
        text("SELECT * FROM settlements WHERE id = CAST(:id AS uuid) FOR UPDATE"), {"id": settlement_id}
    ).mappings().first()
    if s["status"] in ("settled", "blocked", "processing") or int(s["settlement_amount_paise"] or 0) != amount:
        sa.log_failure(db, user, action, f"state_changed:{s['status']}", **audit)
        raise HTTPException(400, "This settlement changed while it was being verified. Nothing was paid.")
    sa.log_event(db, user, "approved", "success", **audit)
    if offline:
        net = _settle_offline(db, user, s, settlement_id=settlement_id, body=body, method=method, ref=reference,
                              paid_on=paid_on, audit=audit)
        write_audit(db, str(user["id"]), "settlement_paid_offline", "settlement", settlement_id,
                    reason=f"{OFFLINE_METHODS[method]} {reference} {paid_on}: {body.reason.strip()}")
        _notify_offline_paid(db, s, net=net, method=method, ref=reference)
        db.commit()
        return {"ok": True, "paid_offline": True, "net_paise": net, "payment_reference": reference}
    if body.mark_settled:
        # Credit pujari if not legacy/double
        try:
            apply_wallet(
                db,
                str(s["pujari_id"]),
                int(s["settlement_amount_paise"]),
                "credit",
                f"Settlement override {settlement_id[:8]}",
                str(s["booking_id"]),
            )
        except ValueError as e:
            sa.log_failure(db, user, action, str(e), **audit)
            raise HTTPException(400, str(e))
        db.execute(
            text(
                """
                UPDATE settlements SET status = 'settled', settled_at = NOW(), override_flag = TRUE,
                  override_reason = :r, override_by = CAST(:u AS uuid), payment_reference = :pref
                WHERE id = CAST(:id AS uuid)
                """
            ),
            {"r": body.reason, "u": user["id"], "pref": reference, "id": settlement_id},
        )
        db.execute(
            text("UPDATE bookings SET settlement_status = 'settled' WHERE id = CAST(:id AS uuid)"),
            {"id": str(s["booking_id"])},
        )
        sa.log_event(db, user, "settled", "success", reason=body.reason, **audit)
    write_audit(db, str(user["id"]), "settlement_override", "settlement", settlement_id, reason=body.reason)
    db.commit()
    return {"ok": True}


@router.get("/config/public")
def public_config(db: Session = Depends(get_db)):
    from app.booking_slots import booking_slot_settings
    from app.email_service import smtp_status
    from app.sections import is_live

    return {
        "virtual_puja_enabled": bool(get_setting(db, "virtual_puja_enabled", False)),
        # The News and Food tabs show only while these are true.
        "news_live": is_live(db, "news"),
        "food_live": is_live(db, "food"),
        "service_area_unavailable_heading": str(
            get_setting(db, "service_area_unavailable_heading", "BSeva is not available in this area yet")
        ),
        "service_area_unavailable_description": str(
            get_setting(
                db,
                "service_area_unavailable_description",
                "We could not find an eligible BSeva pujari near this location. Please try another address or check again soon.",
            )
        ),
        # Admin wording for the pujari booking note "customer arranges the samagri"; blank = translated default.
        "pujari_customer_arranges_samagri_text": str(get_setting(db, "pujari_customer_arranges_samagri_text", "") or ""),
        "booking_slots": booking_slot_settings(db),
        "customer_timezones": __import__("app.timezones", fromlist=["CUSTOMER_TIMEZONES"]).CUSTOMER_TIMEZONES,
        "bseva_whatsapp_number": str(get_setting(db, "bseva_whatsapp_number", "919014654994")),
        # Blank settings fall back, so existing deployments keep showing the numbers they show today.
        "support_phone": str(
            get_setting(db, "support_phone", "") or get_setting(db, "bseva_whatsapp_number", "919014654994")
        ),
        "support_email": str(
            get_setting(db, "support_email", "") or get_setting(db, "email_from_support", "support@b-seva.com")
        ),
        "pujari_full_booking_details_before_hours": int(get_setting(db, "pujari_full_booking_details_before_hours", 20)),
        "puja_start_otp_before_minutes": int(get_setting(db, "puja_start_otp_before_minutes", 15)),
        "pujari_location_tracking_before_minutes": int(
            get_setting(db, "pujari_location_tracking_before_minutes", 15)
        ),
        "pujari_gps_update_interval_seconds": int(get_setting(db, "pujari_gps_update_interval_seconds", 60)),
        "customer_tracking_refresh_seconds": int(get_setting(db, "customer_tracking_refresh_seconds", 60)),
        "pujari_arrival_radius_meters": int(get_setting(db, "pujari_arrival_radius_meters", 50)),
        "puja_complete_otp_before_minutes": int(get_setting(db, "puja_complete_otp_before_minutes", 15)),
        "puja_otp_resend_cooldown_seconds": int(get_setting(db, "puja_otp_resend_cooldown_seconds", 60)),
        "customer_cancel_fee_over_48h_percent": int(get_setting(db, "customer_cancel_fee_over_48h_percent", 10)),
        "customer_cancel_fee_24_48h_percent": int(get_setting(db, "customer_cancel_fee_24_48h_percent", 50)),
        "customer_cancel_fee_under_24h_percent": int(get_setting(db, "customer_cancel_fee_under_24h_percent", 100)),
        "customer_cancel_min_hours": int(get_setting(db, "customer_cancel_min_hours", 24)),
        "email_from_contact": str(get_setting(db, "email_from_contact", "contact@b-seva.com")),
        "email_from_support": str(get_setting(db, "email_from_support", "support@b-seva.com")),
        # Public: whether mail works, not which host or mailbox sends it (admins see the details elsewhere).
        "email_delivery": {"configured": bool(smtp_status().get("configured"))},
        # Which forms show the self-hosted CAPTCHA (web and the mobile apps).
        **__import__("app.captcha_settings", fromlist=["public_flags"]).public_flags(db),
        **__import__("app.login_methods", fromlist=["public_flags"]).public_flags(db),
    }
