import json
import re
from datetime import date
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import require_roles
from app.domain import row_dict
from app.schemas import (
    DocumentMetaIn,
    PujariApplyLevelIn,
    PujariBlockDateIn,
    PujariProfileIn,
    PujariProfileSubmitIn,
    PujariServiceApplyIn,
    PujariServiceOffersIn,
)
from app.profile_utils import (
    CURRENT_PRIVACY_VERSION,
    CURRENT_TERMS_VERSION,
    parse_json_list,
    pujari_completion,
    pujari_profile_status,
    utcnow,
)
from app.storage import content_type_for, file_response, upload_bytes
from app.field_crypto import encrypt_value

router = APIRouter(prefix="/pujari", tags=["pujari"])

ALLOWED_EXT = {".pdf", ".png", ".jpg", ".jpeg", ".webp"}
DOC_TYPES = {"certificate", "identity", "supporting", "driving_licence"}


def _owned_document_path(user_id: str, storage_path: str | None) -> str:
    """Object key a pujari may register or read: only files under their own `{user_id}/` folder."""
    path = str(storage_path or "").strip()
    prefix = f"{user_id}/"
    if (
        not path.startswith(prefix)
        or len(path) > 300
        or "\\" in path
        or "//" in path
        or any(part in ("", ".", "..") for part in path.split("/"))
        or Path(path).suffix.lower() not in ALLOWED_EXT
    ):
        raise HTTPException(400, "Invalid document path")
    return path


def _safe_name(name: str) -> str:
    base = Path(name).name
    return re.sub(r"[^A-Za-z0-9._-]", "_", base)[:80] or "document"


@router.post("/documents/upload")
async def upload_document(
    file: UploadFile = File(...),
    document_type: str = Form("certificate"),
    user=Depends(require_roles("pujari")),
    db: Session = Depends(get_db),
):
    if document_type not in DOC_TYPES:
        raise HTTPException(400, "Invalid document type")
    ext = Path(file.filename or "").suffix.lower()
    if ext not in ALLOWED_EXT:
        raise HTTPException(400, "Upload a PDF or image (JPG, PNG, WebP)")
    stored = f"{uuid4().hex}_{_safe_name(file.filename or 'document')}"
    rel = f"{user['id']}/{stored}"
    data = await file.read()
    if len(data) > 8 * 1024 * 1024:
        raise HTTPException(400, "File must be under 8 MB")
    upload_bytes(rel, data, content_type_for(file.filename or stored))
    db.execute(
        text(
            """
            INSERT INTO pujari_documents (pujari_id, document_type, storage_path, status)
            VALUES (:pid, :typ, :path, 'uploaded')
            """
        ),
        {"pid": user["id"], "typ": document_type, "path": rel},
    )
    _store_completion(db, user)
    db.commit()
    row = db.execute(
        text("SELECT * FROM pujari_documents WHERE pujari_id = :id ORDER BY uploaded_at DESC LIMIT 1"),
        {"id": user["id"]},
    ).mappings().first()
    return {"ok": True, "document": row_dict(row)}


@router.post("/documents")
def register_document(body: DocumentMetaIn, user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    path = _owned_document_path(str(user["id"]), body.storage_path)
    db.execute(
        text(
            """
            INSERT INTO pujari_documents (pujari_id, document_type, storage_path, status)
            VALUES (:pid, :typ, :path, 'uploaded')
            """
        ),
        {"pid": user["id"], "typ": body.document_type, "path": path},
    )
    _store_completion(db, user)
    db.commit()
    return {"ok": True}


@router.get("/documents")
def my_documents(user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    rows = db.execute(
        text("SELECT * FROM pujari_documents WHERE pujari_id = :id ORDER BY uploaded_at DESC"),
        {"id": user["id"]},
    ).mappings().all()
    return [row_dict(r) for r in rows]


@router.get("/documents/{doc_id}/file")
def download_document(doc_id: str, user=Depends(require_roles("pujari", "admin")), db: Session = Depends(get_db)):
    row = db.execute(
        text("SELECT * FROM pujari_documents WHERE id = CAST(:id AS uuid)"),
        {"id": doc_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Document not found")
    if user["role"] in ("admin", "super_admin"):
        from app.rbac import ensure_admin_permission

        ensure_admin_permission(db, user, "view_pujaris", "verify_pujaris", "edit_pujaris")
    elif str(row["pujari_id"]) != str(user["id"]):
        raise HTTPException(403, "Not allowed")
    # Rows registered before path validation existed may point at another user's object.
    try:
        path = _owned_document_path(str(row["pujari_id"]), row["storage_path"])
    except HTTPException:
        raise HTTPException(404, "Document file not available")
    return file_response(path, filename=Path(path).name)


@router.get("/storage-info")
def storage_info(user=Depends(require_roles("pujari", "admin"))):
    from app.config import settings
    from app.storage import _s3_bucket, storage_configured

    return {
        "bucket": _s3_bucket() or settings.storage_bucket or "bseva",
        "backend": "s3" if _s3_bucket() else ("supabase" if storage_configured() else "local"),
        "upload_prefix": f"{user['id']}/",
    }


REQUIRED_PROFILE = (
    "full_name",
    "mobile_number",
    "date_of_birth",
    "qualifications",
    "qualification_year",
    "sampradaya",
    "profile_photo_path",
    "address_line1",
    "city",
    "latitude",
    "longitude",
)


def _parse_quals(raw) -> list:
    return parse_json_list(raw)


def _completion(row: dict, doc_types: set[str] | None = None) -> int:
    return pujari_completion(row, doc_types)


def _profile_out(row: dict, user: dict, angikara=None, doc_types: set[str] | None = None) -> dict:
    from app.name_parts import compose_display_name, split_display_name

    d = row_dict(row)
    d["qualifications"] = _parse_quals(row.get("qualifications"))
    d["languages"] = parse_json_list(row.get("languages"))
    d["specializations"] = parse_json_list(row.get("specializations"))
    f = (d.get("first_name") or user.get("first_name") or "").strip()
    m = (d.get("middle_name") or user.get("middle_name") or "").strip()
    l = (d.get("last_name") or user.get("last_name") or "").strip()
    if not f and not l:
        f, m, l = split_display_name(d.get("full_name") or user.get("name"))
    d["first_name"] = f
    d["middle_name"] = m
    d["last_name"] = l
    d["full_name"] = compose_display_name(f, m, l) or d.get("full_name") or user.get("name")
    d["mobile_number"] = d.get("mobile_number") or user.get("phone")
    merged = {
        **row,
        "qualifications": d["qualifications"],
        "first_name": d["first_name"],
        "last_name": d["last_name"],
        "full_name": d["full_name"],
        "mobile_number": d["mobile_number"],
    }
    # Documents (Aadhaar, and the driving licence when they have one) are 10% of the completion.
    pct = _completion(merged, doc_types)
    d["profile_completion_percentage"] = pct
    # What still blocks verification (same rules as the submit check), so screens can mark those fields red.
    from app.profile_utils import pujari_profile_missing_required

    d["missing_fields"] = pujari_profile_missing_required(merged, doc_types)
    # Where payouts go: the pujari's choice when complete, else bank account first, then UPI (app.payouts.service).
    has_bank = bool(row.get("bank_account_number") and row.get("bank_ifsc"))
    has_upi = bool(row.get("upi_id"))
    choice = str(row.get("payout_method") or "")
    d["payout_method_effective"] = (
        choice if (choice == "upi" and has_upi) or (choice == "bank" and has_bank)
        else ("bank" if has_bank else "upi" if has_upi else None)
    )
    # UPI payouts are verified with a Rs 1 check, which needs the pujari's consent first.
    d["payout_consent_needed"] = d["payout_method_effective"] == "upi" and not row.get("payout_details_consent_at")

    d["profile_complete"] = pct >= 100
    d["profile_status"] = pujari_profile_status({**merged, "profile_completion_percentage": pct}, (angikara or {}).get("status"))
    d["angikara"] = angikara
    return d


def _load_profile(db: Session, user: dict):
    row = db.execute(text("SELECT * FROM pujari_profiles WHERE user_id = :id"), {"id": user["id"]}).mappings().first()
    if not row:
        raise HTTPException(404, "Pujari profile not found")
    ang = db.execute(text("SELECT * FROM pujari_angikara WHERE pujari_id = :id"), {"id": user["id"]}).mappings().first()
    from app.profile_utils import pujari_document_types

    return _profile_out(
        dict(row), user, row_dict(ang) if ang else {"status": "not_started"}, pujari_document_types(db, str(user["id"]))
    )


def _store_completion(db: Session, user: dict) -> None:
    """Save the completion % (it counts documents) after a document is added, for lists that read the column.
    Never blocks the upload: with no profile row yet there is nothing to update."""
    try:
        out = _load_profile(db, user)
    except HTTPException:
        return
    db.execute(
        text(
            """
            UPDATE pujari_profiles SET profile_complete = :c, profile_completion_percentage = :pct
            WHERE user_id = CAST(:id AS uuid)
            """
        ),
        {"c": out["profile_complete"], "pct": out["profile_completion_percentage"], "id": user["id"]},
    )


@router.get("/profile")
def get_profile(user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    return _load_profile(db, user)


@router.post("/payout-verification-consent")
def give_payout_verification_consent(user=Depends(require_roles("pujari", "head_pujari")), db: Session = Depends(get_db)):
    """One tap: the pujari agrees that B-Seva may verify their payout details (a UPI check sends Rs 1)."""
    from app.audit import write_audit
    from app.payouts.verification import record_consent

    record_consent(db, str(user["id"]))
    write_audit(db, str(user["id"]), "payout_verification_consent", "user", str(user["id"]))
    db.commit()
    return {"ok": True}


@router.post("/apply-level")
def apply_level(body: PujariApplyLevelIn, user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    """Disabled: pujaris cannot self-upgrade role/level from the dashboard (req #113)."""
    raise HTTPException(403, "Role upgrades are managed by Admin. Contact support if you need a level change.")


PERSONAL_PROFILE_FIELDS = ("full_name", "first_name", "middle_name", "last_name", "father_name", "gotra", "pravara", "date_of_birth")
PHOTO_REQUIRED_MESSAGE = "Please upload your profile photo before saving your profile."


@router.patch("/profile")
def patch_profile(body: PujariProfileIn, user=Depends(require_roles("pujari", "head_pujari")), db: Session = Depends(get_db)):
    from app.validation_rules import (
        validate_address_fields,
        validate_settlement_fields,
        validate_mobile_optional,
        validate_pujari_dob,
        phone_for_user_account,
    )

    # Profile photo is mandatory for the personal profile section (BUG-11). Address / bank /
    # onboarding-step updates use this endpoint too and are not blocked; the photo itself is
    # uploaded separately via POST /pujari/profile/photo, so users can always add it first.
    sent = body.model_dump(exclude_unset=True)
    if any(k in sent for k in PERSONAL_PROFILE_FIELDS):
        has_photo = db.execute(
            text("SELECT COALESCE(btrim(profile_photo_path), '') <> '' FROM pujari_profiles WHERE user_id = :id"),
            {"id": user["id"]},
        ).scalar()
        if not has_photo:
            raise HTTPException(400, PHOTO_REQUIRED_MESSAGE)

    year = body.qualification_year
    if year is not None and year > date.today().year:
        raise HTTPException(400, "Qualification year cannot be in the future")
    dob = validate_pujari_dob(body.date_of_birth) if body.date_of_birth is not None else None
    mobile = validate_mobile_optional(body.mobile_number) if body.mobile_number is not None else None
    whatsapp = validate_mobile_optional(body.whatsapp_number) if body.whatsapp_number is not None else None

    touching_core_address = any(
        v is not None
        for v in (body.address_line1, body.city, body.state, body.pincode, body.district, body.address_line2)
    )
    addr = {}
    if touching_core_address:
        addr = validate_address_fields(
            address_line1=body.address_line1,
            address_line2=body.address_line2,
            city=body.city,
            district=body.district,
            state=body.state,
            pincode=body.pincode,
            require_all=True,
        )

    # Profile PATCH always references bank_account_number — ensure column exists
    # (schema_migrate is not run on Vercel cold start). Use AUTOCOMMIT so pooler DDL works.
    db.commit()
    try:
        db.execute(text("ALTER TABLE pujari_profiles ADD COLUMN IF NOT EXISTS bank_account_number TEXT"))
        db.execute(text("ALTER TABLE pujari_profiles ADD COLUMN IF NOT EXISTS bank_name TEXT"))
        db.execute(text("ALTER TABLE pujari_profiles ADD COLUMN IF NOT EXISTS upi_id TEXT"))
        db.commit()
    except Exception:
        db.rollback()

    touching_settlement = any(
        v is not None
        for v in (
            body.upi_id,
            body.bank_holder_name,
            body.bank_name,
            body.bank_ifsc,
            body.bank_account_last4,
            body.bank_account_number,
            body.bank_account_confirm,
        )
    )
    settlement: dict = {}
    if touching_settlement:
        settlement = validate_settlement_fields(
            upi_id=body.upi_id,
            holder=body.bank_holder_name,
            bank_name=body.bank_name,
            ifsc=body.bank_ifsc,
            last4=body.bank_account_last4,
            account_number=body.bank_account_number,
            account_confirm=body.bank_account_confirm,
        )

    # Cannot advance past documents step without Aadhaar (identity)
    if body.onboarding_step is not None and int(body.onboarding_step) >= 5:
        has_aadhaar = db.execute(
            text(
                """
                SELECT 1 FROM pujari_documents
                WHERE pujari_id = CAST(:id AS uuid) AND document_type = 'identity'
                LIMIT 1
                """
            ),
            {"id": user["id"]},
        ).first()
        if not has_aadhaar:
            raise HTTPException(400, "Aadhaar document is required before continuing")
        licence_type = (body.licence_type or None)
        if licence_type is None:
            row_lt = db.execute(
                text("SELECT licence_type FROM pujari_profiles WHERE user_id = CAST(:id AS uuid)"),
                {"id": user["id"]},
            ).first()
            licence_type = (row_lt[0] if row_lt else None) or "none"
        licence_type = str(licence_type).strip().lower()
        if licence_type in ("driving_licence", "cab_commercial"):
            has_dl = db.execute(
                text(
                    """
                    SELECT 1 FROM pujari_documents
                    WHERE pujari_id = CAST(:id AS uuid) AND document_type = 'driving_licence'
                    LIMIT 1
                    """
                ),
                {"id": user["id"]},
            ).first()
            if not has_dl:
                raise HTTPException(400, "Upload your Driving Licence document before continuing")

    quals = json.dumps(body.qualifications) if body.qualifications is not None else None
    langs = json.dumps(body.languages) if body.languages is not None else None
    specs = json.dumps(body.specializations) if body.specializations is not None else None

    from app.name_parts import compose_display_name, split_display_name, validate_name_parts

    resolved_full: str | None = None
    resolved_first: str | None = None
    resolved_middle: str | None = None
    resolved_last: str | None = None
    if (
        body.first_name is not None
        or body.middle_name is not None
        or body.last_name is not None
        or body.full_name is not None
    ):
        cur = db.execute(
            text(
                "SELECT first_name, middle_name, last_name, full_name FROM pujari_profiles WHERE user_id = CAST(:id AS uuid)"
            ),
            {"id": user["id"]},
        ).mappings().first()
        cf, cm, cl = split_display_name((cur or {}).get("full_name") or user.get("name"))
        if body.first_name is not None or body.last_name is not None or body.middle_name is not None:
            f = body.first_name if body.first_name is not None else ((cur or {}).get("first_name") or cf)
            m = body.middle_name if body.middle_name is not None else ((cur or {}).get("middle_name") or cm)
            l = body.last_name if body.last_name is not None else ((cur or {}).get("last_name") or cl)
        else:
            f, m, l = split_display_name(body.full_name or "")
        f, m, l = validate_name_parts(first=f, middle=m, last=l, require_last=True, min_last_length=3)
        resolved_full = compose_display_name(f, m, l)
        resolved_first = f
        resolved_middle = m or None
        resolved_last = l

    # gender intentionally ignored (req #16) — column retained for historical rows only
    db.execute(
        text(
            """
            UPDATE pujari_profiles SET
              full_name = COALESCE(:full_name, full_name),
              first_name = COALESCE(:first_name, first_name),
              middle_name = COALESCE(:middle_name, middle_name),
              last_name = COALESCE(:last_name, last_name),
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
              payout_method = COALESCE(:payout_method, payout_method),
              onboarding_step = COALESCE(:step, onboarding_step),
              licence_type = COALESCE(:licence_type, licence_type),
              licence_number = COALESCE(:licence_number, licence_number),
              updated_at = NOW()
            WHERE user_id = CAST(:id AS uuid)
            """
        ),
        {
            "full_name": resolved_full if resolved_full is not None else body.full_name,
            "first_name": resolved_first,
            "middle_name": resolved_middle,
            "last_name": resolved_last,
            "father_name": body.father_name,
            "gotra": body.gotra,
            "pravara": body.pravara,
            "dob": dob if body.date_of_birth is not None else None,
            "native_place": body.native_place,
            "permanent_address": body.permanent_address,
            "present_address": body.present_address,
            "mobile_number": mobile if body.mobile_number is not None else None,
            "whatsapp_number": whatsapp if body.whatsapp_number is not None else None,
            "qualifications": quals,
            "qualification_year": year,
            "sampradaya": body.sampradaya,
            "consent": body.website_publication_consent,
            "a1": addr.get("address_line1", body.address_line1),
            "a2": addr.get("address_line2", body.address_line2),
            "city": addr.get("city", body.city),
            "district": addr.get("district", body.district),
            "state": addr.get("state", body.state),
            "pincode": addr.get("pincode", body.pincode),
            "country": body.country,
            "loc": body.location_label,
            "lat": body.latitude,
            "lng": body.longitude,
            "langs": langs,
            "specs": specs,
            "exp": body.experience_years,
            "avail": body.available,
            "radius": body.service_radius_km,
            "bank4": settlement.get("bank_account_last4", body.bank_account_last4),
            "bank_acct": encrypt_value(settlement.get("bank_account_number", body.bank_account_number)),
            "ifsc": settlement.get("bank_ifsc", body.bank_ifsc),
            "holder": settlement.get("bank_holder_name", body.bank_holder_name),
            "bank_name": settlement.get("bank_name", body.bank_name),
            "upi_id": settlement.get("upi_id", body.upi_id),
            "payout_method": body.payout_method,
            "step": body.onboarding_step,
            "licence_type": body.licence_type,
            "licence_number": body.licence_number,
            "id": user["id"],
        },
    )
    if body.payout_method:
        chosen = db.execute(
            text("SELECT upi_id, bank_account_number, bank_ifsc FROM pujari_profiles WHERE user_id = CAST(:id AS uuid)"),
            {"id": user["id"]},
        ).mappings().first() or {}
        complete = bool(chosen.get("upi_id")) if body.payout_method == "upi" else bool(
            chosen.get("bank_account_number") and chosen.get("bank_ifsc")
        )
        if not complete:
            db.rollback()
            raise HTTPException(
                400,
                "Add your UPI ID to receive payouts by UPI."
                if body.payout_method == "upi"
                else "Add your bank account and IFSC to receive payouts to your bank account.",
            )
    if touching_settlement:
        # Saving payout details on the Bank & UPI screen includes agreeing that B-Seva may verify them
        # (app.payouts.verification; a UPI check sends Rs 1). The screens state this next to the Save button.
        from app.payouts.verification import record_consent

        record_consent(db, str(user["id"]))
    if resolved_full:
        db.execute(
            text(
                """
                UPDATE users SET
                  name = :n,
                  first_name = :f,
                  middle_name = :m,
                  last_name = :l,
                  updated_at = NOW()
                WHERE id = CAST(:id AS uuid)
                """
            ),
            {
                "n": resolved_full,
                "f": resolved_first,
                "m": resolved_middle,
                "l": resolved_last,
                "id": user["id"],
            },
        )
    elif body.full_name:
        db.execute(text("UPDATE users SET name = :n WHERE id = CAST(:id AS uuid)"), {"n": body.full_name, "id": user["id"]})
    if mobile:
        db.execute(
            text("UPDATE users SET phone = :p WHERE id = CAST(:id AS uuid)"),
            {"p": phone_for_user_account(mobile), "id": user["id"]},
        )
    out = _load_profile(db, user)
    db.execute(
        text(
            """
            UPDATE pujari_profiles SET
              profile_complete = :c,
              profile_completion_percentage = :pct
            WHERE user_id = CAST(:id AS uuid)
            """
        ),
        {"c": out["profile_complete"], "pct": out["profile_completion_percentage"], "id": user["id"]},
    )
    ang = db.execute(text("SELECT status FROM pujari_angikara WHERE pujari_id = :id"), {"id": user["id"]}).first()
    if not ang:
        db.execute(text("INSERT INTO pujari_angikara (pujari_id, status) VALUES (:id, 'draft')"), {"id": user["id"]})
    elif ang[0] in ("not_started",):
        db.execute(text("UPDATE pujari_angikara SET status = 'draft', updated_at = NOW() WHERE pujari_id = :id"), {"id": user["id"]})
    db.commit()
    return _load_profile(db, user)


@router.post("/joining-fee/pay")
def pay_joining_fee(user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    from app.domain import apply_wallet
    from app.platform_config import get_setting

    row = db.execute(
        text(
            "SELECT joining_fee_status, joining_fee_paise FROM pujari_profiles WHERE user_id = CAST(:id AS uuid)"
        ),
        {"id": user["id"]},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Profile not found")
    status = row["joining_fee_status"] or "not_required"
    if status in ("paid", "waived", "not_required"):
        return {"ok": True, "joining_fee_status": status, "already_settled": True}
    amount = int(row["joining_fee_paise"] or 0)
    if amount <= 0:
        amount = int(get_setting(db, "pujari_joining_fee_paise", 0) or 0)
    if amount <= 0:
        db.execute(
            text(
                "UPDATE pujari_profiles SET joining_fee_status = 'not_required' WHERE user_id = CAST(:id AS uuid)"
            ),
            {"id": user["id"]},
        )
        db.commit()
        return {"ok": True, "joining_fee_status": "not_required"}
    try:
        apply_wallet(db, str(user["id"]), -amount, "debit", "Pujari joining fee", None, "JOIN-FEE")
    except ValueError as e:
        raise HTTPException(400, str(e))
    db.execute(
        text(
            """
            UPDATE pujari_profiles SET
              joining_fee_status = 'paid',
              joining_fee_paise = :amt,
              joining_fee_paid_at = NOW(),
              updated_at = NOW()
            WHERE user_id = CAST(:id AS uuid)
            """
        ),
        {"amt": amount, "id": user["id"]},
    )
    db.commit()
    return {"ok": True, "joining_fee_status": "paid", "amount_paise": amount}


@router.post("/profile/submit")
def submit_profile(body: PujariProfileSubmitIn, user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    if not body.final_submission_consent:
        raise HTTPException(400, "Final submission consent is required")
    profile = _load_profile(db, user)
    if not profile.get("profile_photo_path"):
        raise HTTPException(400, "Profile photo is required before submission")
    try:  # the stored path must point at a real file (e.g. after a storage migration)
        from app.storage import fetch_bytes

        fetch_bytes(str(profile["profile_photo_path"]))
    except HTTPException:
        raise HTTPException(400, "Your profile photo could not be found. Please upload it again before submitting.")
    from app.profile_utils import pujari_profile_missing_required

    missing = pujari_profile_missing_required(profile)
    if missing:
        raise HTTPException(
            400,
            f"Please complete required profile fields before submission: {', '.join(missing)}",
        )
    docs = db.execute(
        text("SELECT document_type FROM pujari_documents WHERE pujari_id = :id"),
        {"id": user["id"]},
    ).mappings().all()
    types = {d["document_type"] for d in docs}
    if "identity" not in types:
        raise HTTPException(400, "Upload Aadhaar (identity document) before submission")
    licence_type = (profile.get("licence_type") or "none").strip().lower()
    if licence_type in ("driving_licence", "cab_commercial") and "driving_licence" not in types:
        raise HTTPException(400, "Upload your Driving Licence document (required when you indicate you have one)")
    if profile.get("profile_completion_percentage", 0) < 100:
        raise HTTPException(400, "Please complete all required profile fields before submission")
    db.execute(
        text(
            """
            UPDATE pujari_profiles SET
              final_submission_consent = TRUE,
              final_submission_consent_at = NOW(),
              profile_submitted_at = NOW(),
              verification_status = 'under_review',
              onboarding_step = 6,
              updated_at = NOW()
            WHERE user_id = CAST(:id AS uuid)
            """
        ),
        {"id": user["id"]},
    )
    try:
        from app.routers.notifications import notify_super_admins

        notify_super_admins(
            db,
            title="KYC Awaiting Review",
            body=f"Pujari {user.get('name') or user['id']} submitted profile for verification.",
            category="kyc",
            link="/admin/pujaris?status=pending",
        )
    except Exception:
        pass
    db.commit()
    return _load_profile(db, user)


async def _store_asset(user_id: str, file: UploadFile, stem: str) -> str:
    """Store profile/signature image. Infer extension from filename, content-type, or magic bytes."""
    raw_name = (file.filename or "").strip()
    ext = Path(raw_name).suffix.lower()
    ctype = (file.content_type or "").lower().split(";")[0].strip()
    ctype_ext = {
        "image/jpeg": ".jpg",
        "image/jpg": ".jpg",
        "image/pjpeg": ".jpg",
        "image/png": ".png",
        "image/webp": ".webp",
    }
    if ext not in {".png", ".jpg", ".jpeg", ".webp"}:
        ext = ctype_ext.get(ctype, "")

    data = await file.read()
    if not data:
        raise HTTPException(400, "Empty file — choose a photo and try again")
    if len(data) > 8 * 1024 * 1024:
        raise HTTPException(400, "File must be under 8 MB")

    if ext not in {".png", ".jpg", ".jpeg", ".webp"}:
        # Magic-byte sniff when browser omits extension (common on mobile)
        if data[:3] == b"\xff\xd8\xff":
            ext = ".jpg"
        elif data[:8] == b"\x89PNG\r\n\x1a\n":
            ext = ".png"
        elif len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            ext = ".webp"
        else:
            raise HTTPException(
                400,
                "Upload a JPG, PNG or WebP image (HEIC/HEIF is not supported — convert to JPG first)",
            )

    if ext == ".jpeg":
        ext = ".jpg"
    stored = f"{stem}{ext}"
    rel = f"{user_id}/{stored}"
    upload_bytes(rel, data, content_type_for(raw_name or stored))
    return rel


@router.post("/profile/photo")
async def upload_photo(file: UploadFile = File(...), user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    try:
        rel = await _store_asset(str(user["id"]), file, "profile")
        result = db.execute(
            text("UPDATE pujari_profiles SET profile_photo_path = :p WHERE user_id = CAST(:id AS uuid)"),
            {"p": rel, "id": user["id"]},
        )
        if result.rowcount == 0:
            raise HTTPException(404, "Pujari profile not found")
        db.commit()
        return _load_profile(db, user)
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        raise HTTPException(500, f"Photo save failed: {exc}") from exc


@router.delete("/profile/photo")
def delete_photo(user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    db.execute(text("UPDATE pujari_profiles SET profile_photo_path = NULL WHERE user_id = CAST(:id AS uuid)"), {"id": user["id"]})
    db.commit()
    return _load_profile(db, user)


@router.post("/profile/signature")
async def upload_signature(file: UploadFile = File(...), user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    try:
        rel = await _store_asset(str(user["id"]), file, "signature")
        result = db.execute(
            text("UPDATE pujari_profiles SET signature_path = :p WHERE user_id = CAST(:id AS uuid)"),
            {"p": rel, "id": user["id"]},
        )
        if result.rowcount == 0:
            raise HTTPException(404, "Pujari profile not found")
        db.commit()
        return _load_profile(db, user)
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        raise HTTPException(500, f"Signature save failed: {exc}") from exc


@router.get("/profile/file/{kind}")
def profile_file(kind: str, user=Depends(require_roles("pujari", "admin")), db: Session = Depends(get_db)):
    col = "profile_photo_path" if kind == "photo" else "signature_path"
    if kind not in ("photo", "signature"):
        raise HTTPException(404, "Not found")
    row = db.execute(text(f"SELECT {col} AS p FROM pujari_profiles WHERE user_id = :id"), {"id": user["id"]}).mappings().first()
    if not row or not row["p"]:
        raise HTTPException(404, "File missing")
    return file_response(str(row["p"]), filename=Path(str(row["p"])).name)


@router.get("/angikara")
def get_angikara(user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    profile = _load_profile(db, user)
    return {"profile": profile, "document": profile.get("angikara")}


@router.post("/angikara/submit")
def submit_angikara(user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    profile = _load_profile(db, user)
    if profile["profile_completion_percentage"] < 100:
        raise HTTPException(400, "Complete your profile before submitting Angikara Patram")
    if not profile.get("website_publication_consent"):
        raise HTTPException(400, "Website publication consent is required to submit")
    if not profile.get("signature_path"):
        raise HTTPException(400, "Signature is required to submit")
    snap = json.dumps({k: profile.get(k) for k in (
        "full_name", "father_name", "gotra", "pravara", "date_of_birth", "native_place",
        "permanent_address", "present_address", "mobile_number", "whatsapp_number",
        "qualifications", "qualification_year", "sampradaya", "website_publication_consent",
        "profile_photo_path", "signature_path",
    )})
    existing = db.execute(text("SELECT status FROM pujari_angikara WHERE pujari_id = :id"), {"id": user["id"]}).first()
    if existing:
        db.execute(
            text("UPDATE pujari_angikara SET status = 'submitted', snapshot = CAST(:s AS jsonb), submitted_at = NOW(), updated_at = NOW() WHERE pujari_id = :id"),
            {"s": snap, "id": user["id"]},
        )
    else:
        db.execute(
            text("INSERT INTO pujari_angikara (pujari_id, status, snapshot, submitted_at) VALUES (:id, 'submitted', CAST(:s AS jsonb), NOW())"),
            {"id": user["id"], "s": snap},
        )
    ver = db.execute(text("SELECT COALESCE(MAX(version_number), 0) FROM pujari_document_versions WHERE pujari_id = :id"), {"id": user["id"]}).scalar() or 0
    db.execute(
        text("INSERT INTO pujari_document_versions (pujari_id, document_type, version_number, snapshot) VALUES (:id, 'ANGIKARA_PATRAM', :v, CAST(:s AS jsonb))"),
        {"id": user["id"], "v": int(ver) + 1, "s": snap},
    )
    db.commit()
    return _load_profile(db, user)


@router.get("/availability/blocks")
def list_blocked_dates(user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    rows = db.execute(
        text(
            """
            SELECT id, blocked_date, reason, created_at
            FROM pujari_blocked_dates
            WHERE pujari_id = CAST(:id AS uuid)
            ORDER BY blocked_date ASC
            """
        ),
        {"id": user["id"]},
    ).mappings().all()
    return [row_dict(r) for r in rows]


@router.post("/availability/blocks")
def block_date(body: PujariBlockDateIn, user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    if body.blocked_date < date.today():
        raise HTTPException(400, "Cannot block past dates")
    db.execute(
        text(
            """
            INSERT INTO pujari_blocked_dates (pujari_id, blocked_date, reason)
            VALUES (CAST(:pid AS uuid), :d, :reason)
            ON CONFLICT (pujari_id, blocked_date)
            DO UPDATE SET reason = EXCLUDED.reason, created_at = NOW()
            """
        ),
        {"pid": user["id"], "d": body.blocked_date, "reason": body.reason},
    )
    db.commit()
    row = db.execute(
        text(
            """
            SELECT id, blocked_date, reason, created_at
            FROM pujari_blocked_dates
            WHERE pujari_id = CAST(:id AS uuid) AND blocked_date = :d
            """
        ),
        {"id": user["id"], "d": body.blocked_date},
    ).mappings().first()
    return row_dict(row)


@router.delete("/availability/blocks/{block_id}")
def unblock_date(block_id: str, user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    res = db.execute(
        text(
            """
            DELETE FROM pujari_blocked_dates
            WHERE id = CAST(:bid AS uuid) AND pujari_id = CAST(:pid AS uuid)
            RETURNING id
            """
        ),
        {"bid": block_id, "pid": user["id"]},
    ).first()
    if not res:
        raise HTTPException(404, "Blocked date not found")
    db.commit()
    return {"ok": True}


@router.get("/official-documents")
def official_documents(user=Depends(require_roles("pujari")), db: Session = Depends(get_db)):
    profile = _load_profile(db, user)
    ang = profile.get("angikara") or {"status": "not_started"}
    return [
        {
            "document_type": "ANGIKARA_PATRAM",
            "document_name": "Angikara Patram",
            "status": ang.get("status") or "not_started",
            "submitted_at": ang.get("submitted_at"),
            "created_at": ang.get("created_at"),
            "updated_at": ang.get("updated_at"),
        }
    ]


@router.get("/service-offers")
def get_service_offers(user=Depends(require_roles("pujari", "head_pujari")), db: Session = Depends(get_db)):
    from app.pujari_services import get_offers_payload

    return get_offers_payload(db, str(user["id"]))


@router.put("/service-offers")
def put_service_offers(
    body: PujariServiceOffersIn,
    user=Depends(require_roles("pujari", "head_pujari")),
    db: Session = Depends(get_db),
):
    from app.pujari_services import submit_service_selection

    return submit_service_selection(db, str(user["id"]), body.service_ids)


@router.post("/service-offers/apply")
def post_service_apply(
    body: PujariServiceApplyIn,
    user=Depends(require_roles("pujari", "head_pujari")),
    db: Session = Depends(get_db),
):
    from app.pujari_services import apply_for_service

    return apply_for_service(db, str(user["id"]), body.service_id)
