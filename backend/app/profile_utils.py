import json
from datetime import datetime, timezone

CURRENT_TERMS_VERSION = "2026-01"
CURRENT_PRIVACY_VERSION = "2026-01"

PUJARI_REQUIRED = (
    "first_name",
    "last_name",
    "mobile_number",
    "date_of_birth",
    "gotra",
    "pravara",
    "profile_photo_path",
    "address_line1",
    "city",
    "state",
    "pincode",
    "latitude",
    "longitude",
    "sampradaya",
)


# Documents are 10% of the profile completion: Aadhaar always, and the driving licence too when the pujari says
# they have one. The other 90% is the profile fields above. So a pujari can't reach 100% (and submit, or be
# auto-verified) without uploading them.
DOCUMENTS_WEIGHT = 10
LICENCE_TYPES_NEEDING_DOCUMENT = ("driving_licence", "cab_commercial")
DOCUMENT_MISSING_KEYS = {"identity": "identity_document", "driving_licence": "driving_licence_document"}


def pujari_required_documents(row: dict) -> list[str]:
    """Document types this pujari must upload: Aadhaar ("identity"), plus "driving_licence" if they have one."""
    docs = ["identity"]
    if str(row.get("licence_type") or "none").strip().lower() in LICENCE_TYPES_NEEDING_DOCUMENT:
        docs.append("driving_licence")
    return docs


def pujari_document_types(db, pujari_id: str) -> set[str]:
    """The document types this pujari has uploaded."""
    from sqlalchemy import text

    rows = db.execute(
        text("SELECT DISTINCT document_type FROM pujari_documents WHERE pujari_id = CAST(:id AS uuid)"),
        {"id": str(pujari_id)},
    ).all()
    return {r[0] for r in rows if r[0]}


def pujari_missing_documents(db, pujari_id: str, licence_type: str | None) -> list[str]:
    """Required document types this pujari hasn't uploaded (Aadhaar; the driving licence if they have one).
    Approving a pujari (admin Verify, or auto-verify on save) needs this to be empty."""
    have = pujari_document_types(db, pujari_id)
    return [d for d in pujari_required_documents({"licence_type": licence_type}) if d not in have]


MISSING_DOCUMENT_MESSAGES = {
    "identity": "Cannot approve: upload the pujari's Aadhaar (identity document) first.",
    "driving_licence": "Cannot approve: upload the pujari's driving licence first (they said they have one).",
}


def parse_json_list(raw) -> list:
    if not raw:
        return []
    if isinstance(raw, list):
        return raw
    try:
        data = json.loads(raw)
        return data if isinstance(data, list) else []
    except Exception:
        return [p.strip() for p in str(raw).split(",") if p.strip()]


def pujari_profile_missing_required(row: dict, doc_types: set[str] | None = None) -> list[str]:
    """Human-readable missing required fields for verification submit. With doc_types (the uploaded document
    types), missing required documents are listed too ("identity_document", "driving_licence_document")."""
    missing: list[str] = []
    quals = parse_json_list(row.get("qualifications"))
    langs = parse_json_list(row.get("languages"))
    for key in PUJARI_REQUIRED:
        val = quals if key == "qualifications" else row.get(key)
        if val in (None, "", [], False):
            missing.append(key)
    # Qualifications are optional; the year is only needed once one is ticked.
    if quals and row.get("qualification_year") in (None, ""):
        missing.append("qualification_year")
    exp = row.get("experience_years")
    if exp in (None, ""):
        missing.append("experience_years")
    if not langs:
        missing.append("languages")
    if doc_types is not None:
        for doc in pujari_required_documents(row):
            if doc not in doc_types:
                missing.append(DOCUMENT_MISSING_KEYS[doc])
    return missing


def pujari_completion(row: dict, doc_types: set[str] | None = None) -> int:
    """Profile completion %: the required fields are 90%, the required documents 10% (none uploaded when
    doc_types is None)."""
    quals = parse_json_list(row.get("qualifications"))
    filled = 0
    for key in PUJARI_REQUIRED:
        val = quals if key == "qualifications" else row.get(key)
        if val not in (None, "", [], False):
            filled += 1
    total = len(PUJARI_REQUIRED)
    if quals:
        total += 1
        if row.get("qualification_year") not in (None, ""):
            filled += 1
    needed = pujari_required_documents(row)
    have = sum(1 for d in needed if d in (doc_types or set()))
    return round((100 - DOCUMENTS_WEIGHT) * filled / total + DOCUMENTS_WEIGHT * have / len(needed))


def pujari_profile_status(row: dict, angikara_status: str | None = None) -> str:
    pct = int(row.get("profile_completion_percentage") or 0)
    submitted = row.get("profile_submitted_at")
    vstatus = row.get("verification_status") or "pending"
    # Admin-approved only counts as Verified when profile is submitted or 100% complete.
    # Seed/test accounts may be approved early — UI should not say Verified at 77%.
    if vstatus == "approved" and (submitted or pct >= 100):
        return "verified"
    if vstatus == "rejected":
        return "rejected"
    if vstatus == "under_review" or (submitted and vstatus == "pending"):
        return "under_review"
    if submitted:
        return "submitted"
    if pct >= 100:
        return "ready_for_submission"
    return "profile_incomplete"


def utcnow():
    return datetime.now(timezone.utc)
