"""Head Pujari: see every puja, take it, or assign it to another pujari."""
from __future__ import annotations

import json
from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db import get_db
from app.head_bookings import TABS, change_block_reason, list_for_head
from app.routers.ops import require_head_pujari
from app.schemas import BookingAssignIn

router = APIRouter(prefix="/head", tags=["head-bookings"])


class TakeIn(BaseModel):
    terms_accepted: bool = False
    terms_version: str = "2026-01"


def _load_changeable(db: Session, booking_id: UUID, head_id: str) -> dict:
    """The booking, locked, when this Head Pujari may still assign it. The lock makes a pujari accepting at the
    same moment wait, so one of the two gets a clear refusal."""
    row = db.execute(
        text(
            """
            SELECT b.*, s.required_level FROM bookings b JOIN services s ON s.id = b.service_id
            WHERE b.id = CAST(:id AS uuid) AND COALESCE(b.booking_kind, 'puja') = 'puja'
            FOR UPDATE OF b
            """
        ),
        {"id": str(booking_id)},
    ).mappings().first()
    if not row or row["status"] == "awaiting_payment":
        raise HTTPException(404, "Booking not found")
    reason = change_block_reason(dict(row), head_id)
    if reason:
        raise HTTPException(409, reason)
    return dict(row)


@router.get("/bookings")
def head_bookings(
    tab: str = Query("needs"),
    q: str | None = Query(None, max_length=80),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    user=Depends(require_head_pujari),
    db: Session = Depends(get_db),
):
    if tab not in TABS:
        raise HTTPException(400, "Unknown tab")
    return list_for_head(db, str(user["id"]), tab=tab, q=q, page=page, page_size=page_size)


@router.get("/bookings/{booking_id}/available-pujaris")
def head_available_pujaris(booking_id: UUID, user=Depends(require_head_pujari), db: Session = Depends(get_db)):
    from app.routers.admin_pujari import pujaris_for_booking

    b = _load_changeable(db, booking_id, str(user["id"]))
    out = pujaris_for_booking(db, str(booking_id))
    verified = set(
        db.execute(
            text("SELECT pujari_id::text FROM pujari_verified_services WHERE service_id = CAST(:s AS uuid)"),
            {"s": str(b["service_id"])},
        ).scalars().all()
    )
    db.rollback()  # only read: release the row
    # A pujari who dropped out is still stored on the booking until someone replaces them.
    dropped = b["status"] == "rejected" or b.get("needs_reassignment")
    out["declined_pujari_id"] = str(b["pujari_id"]) if dropped and b.get("pujari_id") else None
    if dropped:
        out["current_pujari_id"] = None
    # Leave out the Head Pujari (they use Assign To Myself) and anyone not verified for this puja, whom assigning refuses.
    for key in ("pujaris", "nearby_pujaris", "other_pujaris"):
        out[key] = [p for p in out.get(key) or [] if str(p["id"]) in verified and str(p["id"]) != str(user["id"])]
    return out


@router.post("/bookings/{booking_id}/assign")
def head_assign_pujari(
    booking_id: UUID, body: BookingAssignIn, user=Depends(require_head_pujari), db: Session = Depends(get_db)
):
    from app.routers.admin_pujari import assign_booking

    if str(body.pujari_id) == str(user["id"]):
        raise HTTPException(400, "Use Assign To Myself to take this puja")
    b = _load_changeable(db, booking_id, str(user["id"]))
    if b.get("pujari_id") and str(b["pujari_id"]) == str(body.pujari_id) and b["status"] != "rejected" and not b.get("needs_reassignment"):
        raise HTTPException(400, "This pujari already has this puja")
    return assign_booking(db, str(booking_id), str(body.pujari_id), actor=user, force=body.force_assign)


@router.post("/bookings/{booking_id}/take")
def head_take_booking(
    booking_id: UUID, body: TakeIn, user=Depends(require_head_pujari), db: Session = Depends(get_db)
):
    """Assign to myself: the puja becomes the Head Pujari's and is confirmed at once, at any distance."""
    from app.booking_offers import withdraw_open_offers
    from app.booking_state import set_booking_status
    from app.pujari_schedule import assert_pujari_available_for_booking
    from app.routers.admin_pujari import assignment_history, ensure_pujari_can_do
    from app.routers.lifecycle import confirm_for_pujari
    from app.routers.notifications import create_notification, pujari_booking_link

    if not body.terms_accepted:
        raise HTTPException(400, "Terms must be accepted")
    bid, me = str(booking_id), str(user["id"])
    b = _load_changeable(db, booking_id, me)
    prev = str(b["pujari_id"]) if b.get("pujari_id") else None
    if prev == me and b["status"] == "confirmed":
        raise HTTPException(400, "This puja is already yours")
    ensure_pujari_can_do(db, b, me)
    assert_pujari_available_for_booking(db, me, b, exclude_booking_id=bid)
    hist = [
        *assignment_history(b),
        {"from": prev, "to": me, "by": me, "by_role": user["role"], "at": date.today().isoformat(), "prev_status": b["status"]},
    ]
    db.execute(
        text(
            """
            UPDATE bookings SET pujari_id = CAST(:me AS uuid), assignment_history = CAST(:hist AS jsonb),
              needs_reassignment = FALSE, rejection_reason = NULL
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"me": me, "hist": json.dumps(hist), "id": bid},
    )
    withdraw_open_offers(db, bid, except_pujari_id=me, mark_accepted_for=me)
    if b["status"] == "rejected":
        set_booking_status(db, bid, "pending_acceptance", actor_id=me)
    if prev and prev != me:
        create_notification(
            db, user_id=prev, title="Booking Changed", body=f"Booking {b['booking_number']} was reassigned.",
            category="booking", link=pujari_booking_link(bid), extra_data={"booking_id": bid},
        )
    b = dict(db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": bid}).mappings().one())
    # Checks the schedule, records the terms, confirms and tells the customer: the same as accepting a request.
    return confirm_for_pujari(db, b, bid, user, body.terms_version)
