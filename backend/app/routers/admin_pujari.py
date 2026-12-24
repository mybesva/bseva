"""Admin pujari detail, document upload, and booking assignment."""
from __future__ import annotations

import json
import re
from datetime import date
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.pujari_levels import DISPATCH_LEVEL_RULE_ENABLED

from app.audit import write_audit
from app.booking_state import set_booking_status
from app.db import get_db
from app.domain import row_dict
from app.pujari_schedule import pujari_has_schedule_conflict
from app.geo import haversine_km
from app.platform_config import get_setting
from app.profile_utils import parse_json_list, pujari_completion
from app.rbac import (
    BOOKING_MANAGE_ANY,
    BOOKING_VIEW_ANY,
    ensure_booking_access,
    require_any_permission,
    require_permission,
)
from app.schemas import BookingAssignIn, JoiningFeeWaiveIn, PujariProfileIn, PujariVerifiedServicesIn
from app.storage import content_type_for, file_response, upload_bytes
from app.field_crypto import encrypt_value

router = APIRouter(prefix="/admin", tags=["admin-pujari"])

ALLOWED_EXT = {".pdf", ".png", ".jpg", ".jpeg", ".webp"}
DOC_TYPES = {"certificate", "identity", "supporting", "driving_licence"}


def _safe_name(name: str) -> str:
    base = Path(name).name
    return re.sub(r"[^A-Za-z0-9._-]", "_", base)[:80] or "document"


def _load_admin_pujari(db: Session, pujari_id: str) -> dict:
    row = db.execute(
        text(
            """
            SELECT u.id, u.public_id, u.name, u.email, u.phone, u.role, u.blocked, u.blocked_at, u.block_reason, u.created_at,
                   p.*
            FROM users u
            JOIN pujari_profiles p ON p.user_id = u.id
            WHERE u.id = CAST(:id AS uuid)
            """
        ),
        {"id": pujari_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Pujari not found")
    out = row_dict(row)
    out["qualifications"] = parse_json_list(out.get("qualifications"))
    out["languages"] = parse_json_list(out.get("languages"))
    out["specializations"] = parse_json_list(out.get("specializations"))
    # Same inputs as the pujari's own profile view (name split from the account name, account phone), so the
    # admin sees the same completion % and the same missing list as the pujari.
    from app.name_parts import split_display_name
    from app.profile_utils import pujari_profile_missing_required

    merged = dict(out)
    if not (merged.get("first_name") or "").strip() and not (merged.get("last_name") or "").strip():
        merged["first_name"], _middle, merged["last_name"] = split_display_name(merged.get("full_name") or merged.get("name"))
    merged["mobile_number"] = merged.get("mobile_number") or merged.get("phone")
    from app.profile_utils import pujari_document_types

    doc_types = pujari_document_types(db, pujari_id)  # documents are 10% of the completion
    pct = pujari_completion(merged, doc_types)
    out["profile_completion_percentage"] = pct
    out["missing_fields"] = pujari_profile_missing_required(merged, doc_types)
    out["profile_complete"] = bool(out.get("profile_complete")) or pct >= 100
    out["profile_incomplete"] = not out["profile_complete"]
    return out


@router.get("/pujaris/{pujari_id}")
def get_pujari_detail(
    pujari_id: str,
    user=Depends(require_any_permission("view_pujaris", "verify_pujaris", "edit_pujaris")),
    db: Session = Depends(get_db),
):
    from app.referrals_admin import referral_details

    profile = _load_admin_pujari(db, pujari_id)
    app_versions = {}
    if user["role"] != "head_pujari":
        from app.app_version_users import attach_app_versions

        seen = attach_app_versions(db, [{"id": pujari_id}])[0]
        app_versions = {k: seen[k] for k in ("app_versions", "app_version_unknown", "app_version_unknown_phones")}
    docs = db.execute(
        text(
            """
            SELECT d.*, u.name AS uploaded_by_name
            FROM pujari_documents d
            LEFT JOIN users u ON u.id = d.uploaded_by
            WHERE d.pujari_id = CAST(:id AS uuid)
            ORDER BY d.uploaded_at DESC
            """
        ),
        {"id": pujari_id},
    ).mappings().all()
    history = db.execute(
        text(
            """
            SELECT a.action, a.created_at, a.entity_id, u.name AS actor_name
            FROM audit_logs a
            LEFT JOIN users u ON u.id = a.actor_id
            WHERE a.entity_type = 'pujari' AND a.entity_id = :id
              AND (a.action LIKE 'verify_pujari%%' OR a.action IN ('assign_head_pujari', 'set_pujari_level', 'admin_pujari_update'))
            ORDER BY a.created_at DESC
            LIMIT 50
            """
        ),
        {"id": pujari_id},
    ).mappings().all()
    referral = db.execute(
        text("SELECT referral_code, public_id FROM users WHERE id = CAST(:id AS uuid)"),
        {"id": pujari_id},
    ).first()
    return {
        "profile": profile,
        "documents": [row_dict(d) for d in docs],
        "verification_history": [row_dict(h) for h in history],
        "referral_code": referral[0] if referral else None,
        "public_id": referral[1] if referral else None,
        "referrals": referral_details(db, pujari_id, "pujari"),
        **app_versions,
    }


def pujari_photo_response(db: Session, pujari_id: str):
    """The pujari's profile photo, for staff who may view the pujari (Admin, Head Pujari). 404 when none is
    uploaded, so the screen shows the pujari's initials instead."""
    from app.routers.pujari import _owned_document_path

    path = db.execute(
        text("SELECT profile_photo_path FROM pujari_profiles WHERE user_id = CAST(:id AS uuid)"),
        {"id": pujari_id},
    ).scalar()
    if not path:
        raise HTTPException(404, "No profile photo")
    # Only files in the pujari's own folder; anything else is treated as missing.
    try:
        path = _owned_document_path(pujari_id, str(path))
    except HTTPException:
        raise HTTPException(404, "No profile photo")
    try:
        return file_response(path, filename=Path(path).name)
    except HTTPException as exc:
        if exc.status_code in (400, 404):
            raise HTTPException(404, "No profile photo") from None
        raise


@router.get("/pujaris/{pujari_id}/photo")
def admin_pujari_photo(
    pujari_id: UUID,
    user=Depends(require_any_permission("view_pujaris", "verify_pujaris", "edit_pujaris")),
    db: Session = Depends(get_db),
):
    return pujari_photo_response(db, str(pujari_id))


@router.patch("/pujaris/{pujari_id}")
def patch_pujari_profile(
    pujari_id: str,
    body: PujariProfileIn,
    admin=Depends(require_permission("edit_pujaris")),
    db: Session = Depends(get_db),
):
    exists = db.execute(
        text("SELECT 1 FROM pujari_profiles WHERE user_id = CAST(:id AS uuid)"),
        {"id": pujari_id},
    ).first()
    if not exists:
        raise HTTPException(404, "Pujari not found")
    db.execute(text("ALTER TABLE pujari_profiles ADD COLUMN IF NOT EXISTS bank_account_number TEXT"))
    db.execute(text("ALTER TABLE pujari_profiles ADD COLUMN IF NOT EXISTS bank_name TEXT"))
    db.execute(text("ALTER TABLE pujari_profiles ADD COLUMN IF NOT EXISTS upi_id TEXT"))
    year = body.qualification_year
    if year is not None and year > date.today().year:
        raise HTTPException(400, "Qualification year cannot be in the future")
    if body.date_of_birth and body.date_of_birth > date.today():
        raise HTTPException(400, "Date of birth cannot be in the future")
    quals = json.dumps(body.qualifications) if body.qualifications is not None else None
    langs = json.dumps(body.languages) if body.languages is not None else None
    specs = json.dumps(body.specializations) if body.specializations is not None else None
    db.execute(
        text(
            """
            UPDATE pujari_profiles SET
              full_name = COALESCE(:full_name, full_name),
              father_name = COALESCE(:father_name, father_name),
              gotra = COALESCE(:gotra, gotra),
              pravara = COALESCE(:pravara, pravara),
              date_of_birth = COALESCE(:dob, date_of_birth),
              native_place = COALESCE(:native_place, native_place),
              permanent_address = COALESCE(:permanent_address, permanent_address),
              present_address = COALESCE(:present_address, present_address),
              mobile_number = COALESCE(:mobile_number, mobile_number),
              whatsapp_number = COALESCE(:whatsapp_number, whatsapp_number),
              qualifications = COALESCE(:qualifications, qualifications),
              qualification_year = COALESCE(:qualification_year, qualification_year),
              sampradaya = COALESCE(:sampradaya, sampradaya),
              website_publication_consent = COALESCE(:consent, website_publication_consent),
              address_line1 = COALESCE(:a1, address_line1),
              address_line2 = COALESCE(:a2, address_line2),
              city = COALESCE(:city, city),
              district = COALESCE(:district, district),
              state = COALESCE(:state, state),
              pincode = COALESCE(:pincode, pincode),
              country = COALESCE(:country, country),
              location_label = COALESCE(:loc, location_label),
              latitude = COALESCE(:lat, latitude),
              longitude = COALESCE(:lng, longitude),
              languages = COALESCE(:langs, languages),
              specializations = COALESCE(:specs, specializations),
              experience_years = COALESCE(:exp, experience_years),
              available = COALESCE(:avail, available),
              service_radius_km = COALESCE(:radius, service_radius_km),
              bank_account_last4 = COALESCE(:bank4, bank_account_last4),
              bank_account_number = COALESCE(:bank_acct, bank_account_number),
              bank_ifsc = COALESCE(:ifsc, bank_ifsc),
              bank_holder_name = COALESCE(:holder, bank_holder_name),
              bank_name = COALESCE(:bank_name, bank_name),
              upi_id = COALESCE(:upi_id, upi_id),
              updated_at = NOW()
            WHERE user_id = CAST(:id AS uuid)
            """
        ),
        {
            "full_name": body.full_name,
            "father_name": body.father_name,
            "gotra": body.gotra,
            "pravara": body.pravara,
            "dob": body.date_of_birth,
            "native_place": body.native_place,
            "permanent_address": body.permanent_address,
            "present_address": body.present_address,
            "mobile_number": body.mobile_number,
            "whatsapp_number": body.whatsapp_number,
            "qualifications": quals,
            "qualification_year": year,
            "sampradaya": body.sampradaya,
            "consent": body.website_publication_consent,
            "a1": body.address_line1,
            "a2": body.address_line2,
            "city": body.city,
            "district": body.district,
            "state": body.state,
            "pincode": body.pincode,
            "country": body.country,
            "loc": body.location_label,
            "lat": body.latitude,
            "lng": body.longitude,
            "langs": langs,
            "specs": specs,
            "exp": body.experience_years,
            "avail": body.available,
            "radius": body.service_radius_km,
            "bank4": body.bank_account_last4,
            "bank_acct": encrypt_value(body.bank_account_number),
            "ifsc": body.bank_ifsc,
            "holder": body.bank_holder_name,
            "bank_name": body.bank_name,
            "upi_id": body.upi_id,
            "id": pujari_id,
        },
    )
    if body.full_name:
        db.execute(text("UPDATE users SET name = :n WHERE id = CAST(:id AS uuid)"), {"n": body.full_name, "id": pujari_id})
    if body.mobile_number:
        db.execute(text("UPDATE users SET phone = :p WHERE id = CAST(:id AS uuid)"), {"p": body.mobile_number, "id": pujari_id})
    out = _load_admin_pujari(db, pujari_id)
    db.execute(
        text(
            """
            UPDATE pujari_profiles SET
              profile_complete = :c,
              profile_completion_percentage = :pct
            WHERE user_id = CAST(:id AS uuid)
            """
        ),
        {"c": out["profile_complete"], "pct": out["profile_completion_percentage"], "id": pujari_id},
    )
    write_audit(db, str(admin["id"]), "admin_pujari_update", "pujari", pujari_id)

    auto_verified = False
    # When admin completes the profile on behalf of the pujari, auto-verify.
    if out.get("profile_complete") and out.get("verification_status") != "approved":
        from app.profile_utils import pujari_missing_documents

        # Auto-verify only with the required documents: Aadhaar, and the driving licence when they have one.
        has_documents = not pujari_missing_documents(db, pujari_id, out.get("licence_type"))
        if has_documents:
            level = out.get("approved_level") or out.get("requested_level") or 1
            db.execute(
                text(
                    """
                    UPDATE pujari_profiles SET
                      verification_status = 'approved',
                      approved_level = COALESCE(approved_level, :lvl),
                      available = TRUE,
                      profile_submitted_at = COALESCE(profile_submitted_at, NOW()),
                      final_submission_consent = TRUE,
                      rejection_reason = NULL
                    WHERE user_id = CAST(:id AS uuid)
                    """
                ),
                {"lvl": int(level), "id": pujari_id},
            )
            write_audit(
                db,
                str(admin["id"]),
                "verify_pujari:approved:admin_completed_profile",
                "pujari",
                pujari_id,
            )
            auto_verified = True

    db.commit()
    result = _load_admin_pujari(db, pujari_id)
    result["auto_verified"] = auto_verified
    return result


@router.post("/pujaris/{pujari_id}/documents/upload")
async def admin_upload_document(
    pujari_id: str,
    file: UploadFile = File(...),
    document_type: str = Form("certificate"),
    admin=Depends(require_any_permission("edit_pujaris", "verify_pujaris")),
    db: Session = Depends(get_db),
):
    exists = db.execute(
        text("SELECT 1 FROM pujari_profiles WHERE user_id = CAST(:id AS uuid)"),
        {"id": pujari_id},
    ).first()
    if not exists:
        raise HTTPException(404, "Pujari not found")
    if document_type not in DOC_TYPES:
        raise HTTPException(400, "Invalid document type")
    ext = Path(file.filename or "").suffix.lower()
    if ext not in ALLOWED_EXT:
        raise HTTPException(400, "Upload a PDF or image (JPG, PNG, WebP)")
    stored = f"{uuid4().hex}_{_safe_name(file.filename or 'document')}"
    rel = f"{pujari_id}/{stored}"
    data = await file.read()
    if len(data) > 8 * 1024 * 1024:
        raise HTTPException(400, "File must be under 8 MB")
    upload_bytes(rel, data, content_type_for(file.filename or stored))
    db.execute(
        text(
            """
            INSERT INTO pujari_documents (pujari_id, document_type, storage_path, status, uploaded_by)
            VALUES (CAST(:pid AS uuid), :typ, :path, 'uploaded', CAST(:by AS uuid))
            """
        ),
        {"pid": pujari_id, "typ": document_type, "path": rel, "by": str(admin["id"])},
    )
    write_audit(db, str(admin["id"]), f"admin_upload_doc:{document_type}", "pujari", pujari_id)
    out = _load_admin_pujari(db, pujari_id)  # documents count towards the completion %: save the new value
    db.execute(
        text(
            """
            UPDATE pujari_profiles SET profile_complete = :c, profile_completion_percentage = :pct
            WHERE user_id = CAST(:id AS uuid)
            """
        ),
        {"c": out["profile_complete"], "pct": out["profile_completion_percentage"], "id": pujari_id},
    )
    db.commit()
    row = db.execute(
        text("SELECT * FROM pujari_documents WHERE pujari_id = CAST(:id AS uuid) ORDER BY uploaded_at DESC LIMIT 1"),
        {"id": pujari_id},
    ).mappings().first()
    return {"ok": True, "document": row_dict(row)}


@router.get("/pujaris/{pujari_id}/documents/{doc_id}/file")
def admin_document_file(
    pujari_id: str,
    doc_id: str,
    user=Depends(require_any_permission("view_pujaris", "verify_pujaris", "edit_pujaris")),
    db: Session = Depends(get_db),
):
    row = db.execute(
        text(
            """
            SELECT * FROM pujari_documents
            WHERE id = CAST(:did AS uuid) AND pujari_id = CAST(:pid AS uuid)
            """
        ),
        {"did": doc_id, "pid": pujari_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Document not found")
    from app.routers.pujari import _owned_document_path

    # Rows registered before path validation existed may point at another user's object.
    try:
        path = _owned_document_path(str(row["pujari_id"]), row["storage_path"])
    except HTTPException:
        raise HTTPException(404, "Document file not available")
    return file_response(path, filename=Path(path).name)


@router.get("/bookings/{booking_id}/available-pujaris")
def available_pujaris_for_booking(
    booking_id: str,
    user=Depends(require_any_permission(*BOOKING_VIEW_ANY)),
    db: Session = Depends(get_db),
):
    ensure_booking_access(db, user, booking_id, "view")
    return pujaris_for_booking(db, booking_id)


def pujaris_for_booking(db: Session, booking_id: str) -> dict:
    """Pujaris who can be assigned to this booking, nearest first (shared by Admin and Head Pujari)."""
    b = db.execute(
        text(
            """
            SELECT b.*, s.required_level, s.name AS service_name
            FROM bookings b
            JOIN services s ON s.id = b.service_id
            WHERE b.id = CAST(:id AS uuid)
            """
        ),
        {"id": booking_id},
    ).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    from app.booking_attention import assign_block_reason

    blocked = assign_block_reason(b["status"], b.get("needs_reassignment"), b.get("booking_date"))
    if blocked:
        raise HTTPException(400, blocked)
    required = int(b["required_level"] or 1)
    rings_raw = get_setting(db, "assign_distance_rings_km", [10, 15, 20, 30])
    try:
        rings = [float(x) for x in (rings_raw if isinstance(rings_raw, list) else [10, 15, 20, 30])]
    except (TypeError, ValueError):
        rings = [10.0, 15.0, 20.0, 30.0]
    if not rings:
        rings = [10.0, 15.0, 20.0, 30.0]

    rows = db.execute(
        text(
            """
            SELECT u.id, u.name, u.phone, p.approved_level, p.verification_status, p.available,
                   p.location_label, p.city, p.district, p.experience_years, p.specializations,
                   p.qualifications, p.latitude, p.longitude, p.service_radius_km, p.pravara
            FROM users u
            JOIN pujari_profiles p ON p.user_id = u.id
            WHERE u.blocked = FALSE
              AND u.role IN ('pujari', 'head_pujari')
              AND p.verification_status = 'approved'
              AND p.available = TRUE
              AND COALESCE(p.profile_complete, FALSE) = TRUE
              AND COALESCE(p.approved_level, 0) >= :lvl
            ORDER BY p.approved_level DESC, u.name
            """
        ),
        # Level rule is switched off for dispatch (see DISPATCH_LEVEL_RULE_ENABLED); 0 lets every level through.
        {"lvl": required if DISPATCH_LEVEL_RULE_ENABLED else 0},
    ).mappings().all()
    from app.pujari_levels import filter_rows_for_required_level

    rows = filter_rows_for_required_level(rows, required)

    booking_lat = b.get("latitude")
    booking_lng = b.get("longitude")
    has_coords = booking_lat is not None and booking_lng is not None

    eligible = []
    service_id = str(b["service_id"])
    for r in rows:
        schedule_conflict = pujari_has_schedule_conflict(
            db,
            str(r["id"]),
            b["booking_date"],
            b["start_time"],
            b.get("end_time"),
            service_id,
            exclude_booking_id=booking_id,
        )
        blocked = db.execute(
            text(
                """
                SELECT 1 FROM pujari_blocked_dates
                WHERE pujari_id = CAST(:pid AS uuid) AND blocked_date = :d
                  AND (
                    start_time IS NULL OR end_time IS NULL
                    OR (start_time < :et AND end_time > :st)
                  )
                """
            ),
            {
                "pid": str(r["id"]),
                "d": b["booking_date"],
                "st": b["start_time"],
                "et": b["end_time"],
            },
        ).first()
        if blocked:
            continue
        item = row_dict(r)
        item["eligible"] = True
        item["schedule_conflict"] = schedule_conflict
        dist = None
        if has_coords and r.get("latitude") is not None and r.get("longitude") is not None:
            dist = round(
                haversine_km(float(booking_lat), float(booking_lng), float(r["latitude"]), float(r["longitude"])),
                2,
            )
        item["distance_km"] = dist
        item.pop("latitude", None)
        item.pop("longitude", None)
        eligible.append(item)

    primary_ring = rings[0] if rings else 10.0
    nearby: list = []
    other: list = []

    def _sort_key(x: dict):
        return (
            x["distance_km"] if x.get("distance_km") is not None else 99999,
            -(x.get("approved_level") or 0),
            x.get("name") or "",
        )

    if has_coords:
        for p in eligible:
            d = p.get("distance_km")
            if d is not None and d <= primary_ring:
                nearby.append(p)
            else:
                # Farther than primary ring, or no coordinates on pujari profile
                other.append(p)
        matched_ring = primary_ring if nearby else None
    else:
        # No booking coords — treat all eligible as "other" (no distance ranking)
        nearby = []
        other = list(eligible)
        matched_ring = None

    nearby.sort(key=_sort_key)
    other.sort(key=_sort_key)
    # Combined list: nearby (default option) first, then fallback others
    combined = nearby + other

    return {
        "booking_id": booking_id,
        "booking_number": b.get("booking_number"),
        "required_level": required,
        "current_pujari_id": str(b["pujari_id"]) if b.get("pujari_id") else None,
        "distance_rings_km": rings,
        "primary_ring_km": primary_ring,
        "matched_ring_km": matched_ring,
        "booking_has_coordinates": has_coords,
        "nearby_pujaris": nearby,
        "other_pujaris": other,
        "default_pujari_available": len(nearby) > 0,
        "pujaris": combined,
    }


@router.post("/bookings/{booking_id}/refresh-offers")
def refresh_booking_offers(
    booking_id: str,
    admin=Depends(require_any_permission(*BOOKING_MANAGE_ANY)),
    db: Session = Depends(get_db),
):
    ensure_booking_access(db, admin, booking_id, "manage")
    """Re-send nearby pujari invites for a paid, unassigned in-person booking."""
    b = db.execute(
        text("SELECT id, pujari_id, payment_status, mode FROM bookings WHERE id = CAST(:id AS uuid)"),
        {"id": booking_id},
    ).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    if b.get("pujari_id"):
        raise HTTPException(400, "Booking already has a pujari — use Reassign instead")
    if str(b.get("payment_status") or "").lower() != "paid":
        raise HTTPException(400, "Booking is not paid")
    if str(b.get("mode") or "") == "virtual":
        raise HTTPException(400, "Virtual puja uses manual assign, not broadcast offers")
    from app.booking_offers import create_offers_for_booking

    invited = create_offers_for_booking(db, booking_id)
    write_audit(db, str(admin["id"]), "refresh_booking_offers", "booking", booking_id)
    db.commit()
    return {"ok": True, "offers_sent": len(invited), "pujari_ids": invited}


@router.post("/bookings/{booking_id}/assign")
def assign_pujari_to_booking(
    booking_id: str,
    body: BookingAssignIn,
    admin=Depends(require_any_permission(*BOOKING_MANAGE_ANY)),
    db: Session = Depends(get_db),
):
    ensure_booking_access(db, admin, booking_id, "manage")
    return assign_booking(db, booking_id, body.pujari_id, actor=admin, force=body.force_assign)


def ensure_pujari_can_do(db: Session, booking: dict, pujari_id: str) -> None:
    """Refuse a pujari who is blocked, unverified, unavailable or not verified for this puja."""
    pujari = db.execute(
        text(
            """
            SELECT u.id, u.blocked, p.approved_level, p.verification_status, p.available, p.profile_complete
            FROM users u JOIN pujari_profiles p ON p.user_id = u.id
            WHERE u.id = CAST(:id AS uuid)
            """
        ),
        {"id": pujari_id},
    ).mappings().first()
    if not pujari or pujari["blocked"]:
        raise HTTPException(400, "Pujari is blocked or not found")
    if pujari["verification_status"] != "approved" or not pujari["available"]:
        raise HTTPException(400, "Pujari is not verified/available")
    if not pujari.get("profile_complete"):
        raise HTTPException(400, "Pujari profile is incomplete")
    from app.pujari_levels import dispatch_level_ok

    if not dispatch_level_ok(pujari["approved_level"], int(booking["required_level"] or 1)):
        raise HTTPException(400, "Pujari is not eligible for this service")
    from app.pujari_services import pujari_has_verified_service

    if not pujari_has_verified_service(db, pujari_id, str(booking["service_id"])):
        raise HTTPException(400, "This service is not in the pujari's Admin Verified Services list")


def assignment_history(booking: dict) -> list:
    hist = booking.get("assignment_history") or []
    if isinstance(hist, str):
        try:
            hist = json.loads(hist)
        except Exception:
            hist = []
    return list(hist) if isinstance(hist, list) else []


def assign_booking(db: Session, booking_id: str, pujari_id: str, *, actor: dict, force: bool = False) -> dict:
    """Give the booking to this pujari, who must then accept it. Used by Admin and by the Head Pujari; callers
    check who may do it. Commits."""
    b = db.execute(
        text(
            """
            SELECT b.*, s.required_level
            FROM bookings b
            JOIN services s ON s.id = b.service_id
            WHERE b.id = CAST(:id AS uuid)
            """
        ),
        {"id": booking_id},
    ).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    from app.booking_attention import assign_block_reason

    blocked = assign_block_reason(b["status"], b.get("needs_reassignment"), b.get("booking_date"))
    if blocked:
        raise HTTPException(400, blocked)
    ensure_pujari_can_do(db, dict(b), pujari_id)
    conflict = pujari_has_schedule_conflict(
        db,
        pujari_id,
        b["booking_date"],
        b["start_time"],
        b.get("end_time"),
        str(b["service_id"]),
        exclude_booking_id=booking_id,
    )
    if conflict and not force:
        raise HTTPException(
            409,
            "This pujari has a scheduling conflict with another confirmed booking (including the required buffer). "
            "Confirm override assignment to proceed anyway.",
        )
    prev = str(b["pujari_id"]) if b.get("pujari_id") else None
    hist = assignment_history(dict(b))
    hist.append(
        {
            "from": prev,
            "to": pujari_id,
            "by": str(actor["id"]),
            "by_role": actor.get("role"),
            "at": date.today().isoformat(),
            "prev_status": b.get("status"),
        }
    )
    db.execute(
        text(
            """
            UPDATE bookings SET
              pujari_id = CAST(:pid AS uuid),
              assignment_history = CAST(:hist AS jsonb),
              needs_reassignment = FALSE,
              rejection_reason = NULL
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"pid": pujari_id, "hist": json.dumps(hist), "id": booking_id},
    )
    try:
        from app.booking_offers import withdraw_open_offers

        withdraw_open_offers(db, booking_id, except_pujari_id=pujari_id)
    except Exception:
        pass
    # New assignee must accept again
    if b["status"] in ("rejected", "confirmed"):
        set_booking_status(db, booking_id, "pending_acceptance", actor_id=str(actor["id"]))
    elif b["status"] == "pending":
        set_booking_status(db, booking_id, "pending_acceptance", actor_id=str(actor["id"]))
    write_audit(
        db,
        str(actor["id"]),
        f"assign_pujari:{prev or 'none'}->{pujari_id}",
        "booking",
        booking_id,
    )
    from app.whatsapp import msg91

    msg91.notify(db, "pujari_new_booking", booking_id, pujari_id)
    db.commit()
    try:
        from app.mail.booking_payload import booking_email_data_from_row, load_customer_email_context, load_service_name
        from app.mail.senders import send_pujari_assigned_email
        from app.routers.notifications import create_notification, pujari_booking_link

        pujari_user = db.execute(
            text("SELECT id, email, name FROM users WHERE id = CAST(:id AS uuid)"),
            {"id": pujari_id},
        ).mappings().first()
        ctx = load_customer_email_context(db, str(b["customer_id"]))
        svc_name = load_service_name(db, str(b["service_id"]), ctx.get("language") or "en")
        data = booking_email_data_from_row(
            dict(b),
            customer_name=ctx.get("name") or "",
            service_name=svc_name,
            language=ctx.get("language") or "en",
            extra={"status": "pending_acceptance"},
        )
        from app.booking_details_notify import send_pujari_assignment
        from app.booking_visibility import pujari_hours_before_full

        data.details_hours = int(pujari_hours_before_full(db))
        if ctx.get("email"):
            # Email 3: no pujari name; the customer sees the pujari after acceptance, inside the 20-hour window.
            send_pujari_assigned_email(to=ctx["email"], data=data, recipient="customer")
        if pujari_user:
            # Email 1 (area only), or Email 2 at once when the puja is already inside the 20-hour window.
            send_pujari_assignment(db, booking_id)
            create_notification(
                db,
                user_id=str(pujari_user["id"]),
                title="New Booking Assignment",
                body=f"Booking {b.get('booking_number') or booking_id[:8]} was assigned to you.",
                category="booking",
                link=pujari_booking_link(booking_id),
                extra_data={"booking_id": booking_id},
            )
            create_notification(
                db,
                user_id=str(b["customer_id"]),
                title="Pujari Assigned",
                body=f"A pujari has been assigned to booking {b.get('booking_number') or booking_id[:8]}.",
                category="booking",
                link=f"/booking/{booking_id}",
                extra_data={"booking_id": booking_id},
            )
            if prev and str(prev) != str(pujari_id):
                create_notification(
                    db,
                    user_id=str(prev),
                    title="Booking Changed",
                    body=f"Booking {b.get('booking_number') or booking_id[:8]} was reassigned.",
                    category="booking",
                    link=pujari_booking_link(booking_id),
                    extra_data={"booking_id": booking_id},
                )
            db.commit()
    except Exception:
        pass
    return {
        "ok": True,
        "booking_id": booking_id,
        "pujari_id": pujari_id,
        "previous_pujari_id": prev,
        "status": "pending_acceptance",
    }


@router.post("/pujaris/{pujari_id}/joining-fee/waive")
def waive_joining_fee(
    pujari_id: str,
    body: JoiningFeeWaiveIn | None = None,
    admin=Depends(require_permission("edit_pujaris")),
    db: Session = Depends(get_db),
):
    reason = (body.reason if body else None) or "waived by admin"
    row = db.execute(
        text("SELECT joining_fee_status FROM pujari_profiles WHERE user_id = CAST(:id AS uuid)"),
        {"id": pujari_id},
    ).first()
    if not row:
        raise HTTPException(404, "Pujari not found")
    db.execute(
        text(
            """
            UPDATE pujari_profiles SET
              joining_fee_status = 'waived',
              joining_fee_waived_by = CAST(:aid AS uuid),
              joining_fee_waived_reason = :reason,
              updated_at = NOW()
            WHERE user_id = CAST(:id AS uuid)
            """
        ),
        {"aid": admin["id"], "reason": reason, "id": pujari_id},
    )
    write_audit(db, str(admin["id"]), f"joining_fee_waived:{reason}", "pujari", pujari_id)
    db.commit()
    return {"ok": True, "joining_fee_status": "waived"}


@router.get("/pujaris/{pujari_id}/service-offers")
def admin_get_service_offers(
    pujari_id: str,
    admin=Depends(require_any_permission("view_pujaris", "edit_pujaris")),
    db: Session = Depends(get_db),
):
    from app.pujari_services import get_admin_services_payload

    _load_admin_pujari(db, pujari_id)
    return get_admin_services_payload(db, pujari_id)


@router.put("/pujaris/{pujari_id}/verified-services")
def admin_save_verified_services(
    pujari_id: str,
    body: PujariVerifiedServicesIn,
    admin=Depends(require_permission("edit_pujaris")),
    db: Session = Depends(get_db),
):
    from app.pujari_services import save_verified_services

    _load_admin_pujari(db, pujari_id)
    out = save_verified_services(db, pujari_id, body.service_ids, str(admin["id"]))
    write_audit(db, str(admin["id"]), "pujari_verified_services_saved", "pujari", pujari_id)
    return out


@router.post("/pujaris/{pujari_id}/service-offers/approve")
def admin_approve_service_offers(
    pujari_id: str,
    admin=Depends(require_permission("edit_pujaris")),
    db: Session = Depends(get_db),
):
    from app.pujari_services import apply_pending_offers

    _load_admin_pujari(db, pujari_id)
    out = apply_pending_offers(db, pujari_id, str(admin["id"]))
    write_audit(db, str(admin["id"]), "pujari_service_offers_approved", "pujari", pujari_id)
    return out


@router.post("/pujaris/{pujari_id}/service-offers/reject")
def admin_reject_service_offers(
    pujari_id: str,
    admin=Depends(require_permission("edit_pujaris")),
    db: Session = Depends(get_db),
):
    from app.pujari_services import reject_pending_offers

    _load_admin_pujari(db, pujari_id)
    out = reject_pending_offers(db, pujari_id, str(admin["id"]))
    write_audit(db, str(admin["id"]), "pujari_service_offers_rejected", "pujari", pujari_id)
    return out


@router.delete("/pujaris/{pujari_id}/service-offers/{service_id}")
def admin_revoke_service_offer(
    pujari_id: str,
    service_id: str,
    admin=Depends(require_permission("edit_pujaris")),
    db: Session = Depends(get_db),
):
    """Remove a pujari's access to one catalog service immediately."""
    from app.pujari_services import revoke_service_offer

    _load_admin_pujari(db, pujari_id)
    out = revoke_service_offer(db, pujari_id, service_id)
    write_audit(
        db,
        str(admin["id"]),
        f"pujari_service_offer_revoked:{service_id}",
        "pujari",
        pujari_id,
    )
    return out
