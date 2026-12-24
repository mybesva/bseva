import logging
import hashlib
import json
from datetime import date, datetime, time, timedelta
from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import rate_limit
from app.audit import write_audit
from app.booking_attention import ASSIGNABLE_SQL, BOOKING_QUEUES, DATE_PASSED_SQL, NEEDS_ATTENTION_SQL, mark_open_offers
from app.db import get_db
from app.deps import current_user, require_roles
from app.rbac import ensure_admin_permission, ensure_booking_access, has_permission, is_admin_like, is_super_admin
from app.domain import (
    SERVICE_RADIUS_KM,
    apply_wallet,
    cancel_policy,
    hours_until,
    nearby_pujaris,
    pujari_covers_location,
    row_dict,
    service_available_near,
    slot_conflict,
)
from app.panchang import panchang_for, normalize_calendar_pref
from app.schemas import BookingCreateIn
from app.tax_config import save_booking_tax
from app.puja_duration import BOOKING_DURATION_SQL, package_duration_minutes

router = APIRouter(tags=["bookings"])
logger = logging.getLogger(__name__)


# Stable code for clients — map to a friendly consumer message; never show raw geo errors.
SERVICE_AREA_UNAVAILABLE = "SERVICE_AREA_UNAVAILABLE"
PUJA_UNAVAILABLE_AT_ADDRESS = "PUJA_UNAVAILABLE_AT_ADDRESS"


def _booking_idempotency(body: BookingCreateIn, request: Request) -> tuple[str | None, str | None]:
    header_key = (request.headers.get("Idempotency-Key") or "").strip()
    body_key = (body.idempotency_key or "").strip()
    if header_key and body_key and header_key != body_key:
        raise HTTPException(400, "Idempotency-Key header and body value must match")
    key = header_key or body_key or None
    if not key:
        return None, None
    if len(key) > 128:
        raise HTTPException(400, "Idempotency key must be 128 characters or fewer")
    payload = body.model_dump(mode="json", exclude={"idempotency_key"})
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    return key, digest


def _existing_idempotent_response(
    db: Session, customer_id: str, key: str, request_hash: str
) -> dict[str, Any] | None:
    row = db.execute(
        text(
            """
            SELECT b.id, b.booking_number, b.total_paise, b.status, b.payment_status, b.pujari_id,
                   b.needs_reassignment, b.idempotency_request_hash, b.idempotency_response,
                   (SELECT COUNT(*) FROM booking_pujari_offers o
                    WHERE o.booking_id = b.id) AS offers_sent
            FROM bookings b
            WHERE b.customer_id = CAST(:cid AS uuid) AND b.idempotency_key = :key
            """
        ),
        {"cid": customer_id, "key": key},
    ).mappings().first()
    if not row:
        return None
    if row.get("idempotency_request_hash") and row["idempotency_request_hash"] != request_hash:
        raise HTTPException(
            409,
            detail={
                "code": "IDEMPOTENCY_KEY_REUSED",
                "message": "This idempotency key was already used for a different booking request.",
            },
        )
    saved = row.get("idempotency_response")
    if isinstance(saved, str):
        saved = json.loads(saved)
    if saved:
        response = dict(saved)
        if response.get("payment_required"):
            # Online checkout: report where the payment is now; the client resumes it via /payments/.../checkout.
            response["status"] = row["status"]
            response["customer_display_status"] = "confirmed" if row["payment_status"] == "paid" else row["status"]
            response["payment_status"] = row["payment_status"]
            return {**response, "idempotent_replay": True}
        # Wallet bookings persist only a successful paid booking response.
        response["status"] = "confirmed"
        response["customer_display_status"] = "confirmed"
        return {**response, "idempotent_replay": True}
    assigned = row.get("pujari_id") is not None
    offers_sent = int(row.get("offers_sent") or 0)
    eligible = assigned or offers_sent > 0
    assignment_status = (
        "assigned" if assigned else ("offers_sent" if offers_sent else "admin_assignment_required")
    )
    return {
        "id": str(row["id"]),
        "booking_number": row["booking_number"],
        "total_paise": int(row.get("total_paise") or 0),
        "status": "confirmed",
        "customer_display_status": "confirmed",
        "awaiting_pujari_assignment": not assigned,
        "eligible_pujari_found": eligible,
        "admin_assignment_required": not eligible,
        "assignment_status": assignment_status,
        "offers_sent": offers_sent,
        "idempotent_replay": True,
    }


@router.get("/panchang")
def panchang(on: date = Query(..., alias="date"), calendar: str = "solar"):
    return panchang_for(on, normalize_calendar_pref(calendar))


@router.get("/service-categories")
def list_service_categories(request: Request, lang: str | None = None, db: Session = Depends(get_db)):
    from app.catalog import list_categories_public
    from app.i18n import resolve_request_lang

    try:
        return list_categories_public(db, resolve_request_lang(lang, request))
    except Exception:
        return []


@router.get("/services")
def list_services(
    request: Request,
    q: str | None = None,
    category: str | None = None,
    popular: bool | None = None,
    featured: bool | None = None,
    include_inactive: bool = False,
    lang: str | None = None,
    db: Session = Depends(get_db),
):
    """Catalog discovery. By default only active+priced (bookable) services.
    featured=1 returns homepage Top N (may include awaiting_pricing for display).
    category=popular is a virtual filter (is_popular).
    """
    from app.catalog import enrich_service, normalize_search
    from app.i18n import resolve_request_lang

    lang = resolve_request_lang(lang, request)

    params: dict = {}
    where = ["1=1"]
    if featured:
        where.append("s.is_featured_home = TRUE")
        # Featured home may include inactive drafts awaiting pricing
    elif not include_inactive:
        # Bookable services + draft catalog awaiting Admin pricing (Coming soon)
        where.append(
            """
            (
              (s.active = TRUE AND s.standard_price_paise IS NOT NULL
                AND COALESCE(s.pricing_status, 'priced') <> 'awaiting_pricing')
              OR COALESCE(s.pricing_status, 'priced') = 'awaiting_pricing'
            )
            """
        )

    if popular or (category and category.lower() == "popular"):
        where.append("s.is_popular = TRUE")

    if category and category.lower() not in ("all", "popular", ""):
        where.append(
            """
            EXISTS (
              SELECT 1 FROM service_category_map m
              JOIN service_categories c ON c.id = m.category_id
              WHERE m.service_id = s.id AND c.slug = :cat AND c.active = TRUE
            )
            """
        )
        params["cat"] = category

    nq = normalize_search(q or "")
    if nq:
        # Match canonical and translated customer-facing catalog text.
        where.append(
            """
            (
              s.name ILIKE :like
              OR s.slug ILIKE :like
              OR COALESCE(s.short_description, '') ILIKE :like
              OR COALESCE(s.description, '') ILIKE :like
              OR COALESCE(s.local_name, '') ILIKE :like
              OR CAST(COALESCE(s.search_aliases, '[]'::jsonb) AS text) ILIKE :like
              OR EXISTS (
                SELECT 1 FROM service_slug_aliases a
                WHERE a.service_id = s.id AND a.alias_slug ILIKE :like
              )
              OR EXISTS (
                SELECT 1 FROM service_translations st
                WHERE st.service_id = s.id
                  AND (
                    COALESCE(st.name, '') ILIKE :like
                    OR COALESCE(st.short_description, '') ILIKE :like
                    OR COALESCE(st.full_description, '') ILIKE :like
                    OR COALESCE(st.spiritual_meaning, '') ILIKE :like
                    OR COALESCE(st.common_occasions, '') ILIKE :like
                    OR COALESCE(st.benefits, '') ILIKE :like
                  )
              )
            )
            """
        )
        params["like"] = f"%{nq}%"
        # Also try original query tokens
        if q and q.strip().lower() != nq:
            where.append(
                """
                (
                  s.name ILIKE :like2
                  OR CAST(COALESCE(s.search_aliases, '[]'::jsonb) AS text) ILIKE :like2
                )
                """
            )
            params["like2"] = f"%{q.strip()}%"

    order = "s.homepage_rank NULLS LAST, s.display_order, s.name" if featured else "s.display_order, s.name"
    limit = " LIMIT 10" if featured else ""
    sql = f"SELECT s.* FROM services s WHERE {' AND '.join(where)} ORDER BY {order}{limit}"
    try:
        rows = db.execute(text(sql), params).mappings().all()
    except Exception:
        # Fallback for pre-migration DBs
        rows = db.execute(text("SELECT * FROM services WHERE active = TRUE ORDER BY name")).mappings().all()
    return [enrich_service(db, r, lang=lang) for r in rows]


@router.get("/services/{slug}")
def get_service(slug: str, request: Request, lang: str | None = None, db: Session = Depends(get_db)):
    from app.catalog import enrich_service, resolve_service_by_slug
    from app.i18n import coded_http, resolve_request_lang

    # Resolve alias; allow inactive for admin-style preview via active_only=False then gate bookable
    row = resolve_service_by_slug(db, slug, active_only=False)
    if not row:
        raise coded_http(404, "SERVICE_NOT_FOUND", "Service not found")
    data = enrich_service(db, row, lang=resolve_request_lang(lang, request))
    # Same visibility as the public catalog list, so a listed service can be opened.
    publicly_listed = (
        bool(row["active"])
        or bool(row.get("is_featured_home"))
        or str(row.get("pricing_status") or "") == "awaiting_pricing"
    )
    if not publicly_listed:
        raise HTTPException(404, "Service not found")
    # Canonical slug for client redirects
    data["canonical_slug"] = row["slug"]
    data["requested_slug"] = slug
    return data


# One day. The app adds ?v=<image path> to the URL, so a new photo uploaded in admin is fetched straight away.
SERVICE_IMAGE_CACHE = "public, max-age=86400"


@router.api_route("/services/{slug}/image", methods=["GET", "HEAD"])
def get_service_image(slug: str, db: Session = Depends(get_db)):
    """Public cover image: admin uploads in object storage, or catalog files under /images/services."""
    from pathlib import Path

    from fastapi.responses import FileResponse

    from app.catalog import resolve_service_by_slug
    from app.catalog_images import catalog_image_file, default_service_image, seva_type_default_image
    from app.storage import file_response

    row = resolve_service_by_slug(db, slug, active_only=False)
    if not row:
        raise HTTPException(404, "Service not found")
    # Public catalogue photos: let phones and browsers keep them for a day instead of downloading every photo
    # again on each visit (file_response's default is no-store, meant for private documents).
    cache = {"Cache-Control": SERVICE_IMAGE_CACHE}
    stored = (row.get("image_path") or "").strip()
    if stored.startswith("services/"):
        resp = file_response(stored, filename=Path(stored).name)
        resp.headers.update(cache)
        return resp
    types = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}
    local = catalog_image_file(row.get("slug") or slug, row.get("image_url"), row.get("image_path"))
    if local and local.is_file():
        return FileResponse(local, media_type=types.get(local.suffix.lower()), headers=cache)
    seva_default = seva_type_default_image(row.get("service_type"))
    if seva_default:
        return FileResponse(seva_default, media_type=types.get(seva_default.suffix.lower()), headers=cache)
    # Same default photo the website shows, so a puja never appears without a picture.
    fallback = default_service_image()
    if fallback:
        return FileResponse(fallback, media_type="image/jpeg", headers=cache)
    raise HTTPException(404, "No uploaded image")


@router.get("/pujari-roles")
def list_pujari_roles(db: Session = Depends(get_db)):
    rows = db.execute(text("SELECT id, level, title, summary, examples FROM pujari_roles ORDER BY level ASC")).mappings().all()
    out = []
    for r in rows:
        data = row_dict(r)
        examples = data.get("examples") or []
        if isinstance(examples, str):
            import json

            examples = json.loads(examples)
        data["examples"] = examples
        out.append(data)
    return out


# The booking stays live when a pujari cancels late (it goes back out to other pujaris), so customers are not
# promised a refund. Customers are not told about the pujari's own penalty. Overrides older stored text in every
# language. Translations need native-speaker review.
_UNDER_24H_CANCEL_BODY = {
    "en": "100% cancellation charge, no refund. If the pujari cancels in this window, your booking stays active and we arrange another pujari.",
    "hi": "100% रद्दीकरण शुल्क, कोई वापसी नहीं। इस अवधि में पुजारी रद्द करे तो आपकी बुकिंग जारी रहती है और हम दूसरे पुजारी की व्यवस्था करते हैं।",
    "te": "100% రద్దు రుసుము, వాపసు లేదు. ఈ సమయంలో పూజారి రద్దు చేస్తే, మీ బుకింగ్ కొనసాగుతుంది, మేము మరో పూజారిని ఏర్పాటు చేస్తాం.",
    "kn": "100% ರದ್ದತಿ ಶುಲ್ಕ, ಮರುಪಾವತಿ ಇಲ್ಲ. ಈ ಅವಧಿಯಲ್ಲಿ ಪೂಜಾರಿ ರದ್ದುಪಡಿಸಿದರೆ, ನಿಮ್ಮ ಬುಕಿಂಗ್ ಮುಂದುವರಿಯುತ್ತದೆ, ನಾವು ಬೇರೆ ಪೂಜಾರಿಯನ್ನು ವ್ಯವಸ್ಥೆ ಮಾಡುತ್ತೇವೆ.",
    "ta": "100% ரத்து கட்டணம், பணம் திருப்பித் தரப்படாது. இந்த நேரத்தில் பூசாரி ரத்து செய்தால், உங்கள் முன்பதிவு தொடரும், நாங்கள் வேறு பூசாரியை ஏற்பாடு செய்வோம்.",
    "mr": "100% रद्द शुल्क, परतावा नाही. या कालावधीत पुजारीने रद्द केल्यास तुमचे बुकिंग सुरू राहते आणि आम्ही दुसऱ्या पुजारीची व्यवस्था करतो.",
    "ml": "100% റദ്ദാക്കൽ നിരക്ക്, റീഫണ്ട് ഇല്ല. ഈ സമയത്ത് പൂജാരി റദ്ദാക്കിയാൽ, നിങ്ങളുടെ ബുക്കിംഗ് തുടരും, ഞങ്ങൾ മറ്റൊരു പൂജാരിയെ ഏർപ്പാടാക്കും.",
}


def _is_under_24h_point(item: dict) -> bool:
    title = str(item.get("title") or "")
    return "24" in title and "48" not in title


def _normalize_legal_points(slug: str, points, lang: str = "en"):
    out = []
    for raw in points or []:
        item = dict(raw)
        title = str(item.get("title") or "").lower()
        body = str(item.get("body") or "").lower()
        if "demo notice" in title or "demonstration application" in body:
            continue
        body = body.replace("demo total charged", "charged")
        if slug == "cancellation_policy" and _is_under_24h_point(item):
            item["body"] = _UNDER_24H_CANCEL_BODY.get(lang) or _UNDER_24H_CANCEL_BODY["en"]
        out.append(item)
    return out


@router.get("/legal")
def list_legal_public(request: Request, lang: str | None = None, db: Session = Depends(get_db)):
    from app.i18n import resolve_request_lang

    code = resolve_request_lang(lang, request)
    rows = db.execute(
        text(
            """
            SELECT p.slug, COALESCE(NULLIF(t.title, ''), p.title) AS title,
                   p.version, p.sort_order, COALESCE(t.points, p.points) AS points,
                   p.updated_at, :lang AS locale
            FROM legal_policies p
            LEFT JOIN legal_policy_translations t
              ON t.policy_id = p.id AND t.language_code = :lang
            ORDER BY p.sort_order ASC
            """
        ),
        {"lang": code},
    ).mappings().all()
    out = []
    for r in rows:
        data = row_dict(r)
        points = data.get("points") or []
        if isinstance(points, str):
            import json

            points = json.loads(points)
        data["points"] = _normalize_legal_points(str(data.get("slug") or ""), points, code)
        out.append(data)
    return out


@router.get("/legal/{slug}")
def get_legal_public(slug: str, request: Request, lang: str | None = None, db: Session = Depends(get_db)):
    from app.i18n import resolve_request_lang

    code = resolve_request_lang(lang, request)
    row = db.execute(
        text(
            """
            SELECT p.slug, COALESCE(NULLIF(t.title, ''), p.title) AS title,
                   p.version, p.sort_order, COALESCE(t.points, p.points) AS points,
                   p.updated_at, :lang AS locale
            FROM legal_policies p
            LEFT JOIN legal_policy_translations t
              ON t.policy_id = p.id AND t.language_code = :lang
            WHERE p.slug = :slug
            """
        ),
        {"slug": slug, "lang": code},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Policy not found")
    data = row_dict(row)
    points = data.get("points") or []
    if isinstance(points, str):
        import json

        points = json.loads(points)
    data["points"] = _normalize_legal_points(str(data.get("slug") or slug), points, code)
    return data


@router.get("/validate-booking-start")
def validate_booking_start_endpoint(
    service_id: UUID,
    booking_date: date,
    start_time: str = Query(..., min_length=4, max_length=12),
    mode: str = "in_person",
    timezone: str | None = None,
    db: Session = Depends(get_db),
    _user=Depends(require_roles("customer", "admin", "super_admin")),
):
    """True when start_time passes the same lead-time rule as POST /bookings (any minute, like web)."""
    from app.booking_slots import validate_booking_start

    svc = db.execute(
        text("SELECT * FROM services WHERE id = CAST(:id AS uuid) AND active = TRUE"),
        {"id": str(service_id)},
    ).mappings().first()
    if not svc:
        raise HTTPException(404, "Service not found")
    mode_norm = "virtual" if mode == "virtual" else "in_person"
    tz = timezone
    if mode_norm == "virtual":
        from app.timezones import validate_timezone

        try:
            tz = validate_timezone(timezone or "Asia/Kolkata")
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
    return validate_booking_start(
        db,
        service=dict(svc),
        booking_date=booking_date,
        start_time_raw=start_time,
        mode=mode_norm,
        timezone_name=tz,
    )


@router.get("/quote")
def quote(
    service_id: UUID,
    package_type: str = "standard",
    city: str | None = None,
    booking_date: str | None = None,
    include_samagri: bool = False,
    include_alankaram: bool = False,
    include_food: bool = False,
    mode: str | None = None,
    country: str | None = None,
    db: Session = Depends(get_db),
):
    from app.pricing import compute_quote, parse_booking_date

    svc = db.execute(
        text("SELECT * FROM services WHERE id = CAST(:id AS uuid) AND active = TRUE"),
        {"id": str(service_id)},
    ).mappings().first()
    if not svc:
        raise HTTPException(404, "Service not found")
    if svc.get("standard_price_paise") is None or svc.get("pricing_status") == "awaiting_pricing":
        raise HTTPException(400, "This service is not yet priced for booking")
    try:
        return compute_quote(
            db,
            service=svc,
            package_type=package_type,
            city=city,
            booking_date=parse_booking_date(booking_date),
            include_samagri=include_samagri,
            include_alankaram=include_alankaram,
            include_food=include_food,
            mode=mode,
            country=country,
        )
    except ValueError as e:
        raise HTTPException(400, str(e)) from e


@router.get("/pujaris")
def list_pujaris(db: Session = Depends(get_db), user=Depends(require_roles("customer", "admin"))):
    ensure_admin_permission(db, user, "view_pujaris", "manage_bookings", "manage_virtual_puja")
    rows = db.execute(
        text(
            """
            SELECT u.id, u.name, p.approved_level, p.verification_status, p.available,
                   p.location_label, p.experience_years, p.languages, p.specializations, p.city
            FROM pujari_profiles p
            JOIN users u ON u.id = p.user_id
            WHERE u.blocked = FALSE AND p.verification_status = 'approved' AND p.available = TRUE
            ORDER BY p.approved_level DESC
            """
        )
    ).mappings().all()
    return [row_dict(r) for r in rows]


@router.get("/service-availability")
def service_availability(
    request: Request,
    lat: float = Query(..., ge=-90, le=90),
    lng: float = Query(..., ge=-180, le=180),
    service_id: str | None = None,
    db: Session = Depends(get_db),
    user=Depends(require_roles("customer", "admin")),
):
    """Whether at least one eligible pujari is within the service radius of the given coordinates.

    Does not expose pujari identities, coordinates, or distances.
    """
    required = 1
    if service_id:
        row = db.execute(
            text("SELECT required_level FROM services WHERE id = CAST(:id AS uuid)"),
            {"id": service_id},
        ).first()
        if not row:
            raise HTTPException(404, "Service not found")
        required = int(row[0])
    try:
        available = service_available_near(db, lat, lng, required, SERVICE_RADIUS_KM, service_id=service_id)
    except Exception:
        raise HTTPException(503, "Unable to check service availability. Please try again.")
    out: dict[str, Any] = {"service_available": bool(available)}
    if service_id and not available:
        from app.i18n import customer_error_message, resolve_request_lang

        out["message"] = customer_error_message(PUJA_UNAVAILABLE_AT_ADDRESS, resolve_request_lang(request=request))
    return out


def _parse_booking_time(value: str | None) -> time | None:
    if not value or not str(value).strip():
        return None
    raw = str(value).strip()
    for fmt in ("%H:%M:%S", "%H:%M"):
        try:
            return datetime.strptime(raw, fmt).time()
        except ValueError:
            continue
    return None


@router.get("/pujaris/nearby")
def nearby(
    lat: float = Query(...),
    lng: float = Query(...),
    service_id: str | None = None,
    booking_date: date | None = None,
    start_time: str | None = None,
    db: Session = Depends(get_db),
    user=Depends(require_roles("customer", "admin")),
):
    ensure_admin_permission(db, user, "view_pujaris", "manage_bookings", "manage_virtual_puja")
    from app.domain import pujari_free_for_slot

    required = 1
    duration_minutes = 90
    if service_id:
        svc = db.execute(
            text("SELECT required_level, duration_minutes FROM services WHERE id = CAST(:id AS uuid)"),
            {"id": service_id},
        ).first()
        if not svc:
            raise HTTPException(404, "Service not found")
        required = int(svc[0])
        duration_minutes = int(svc[1] or 90)

    pujaris = nearby_pujaris(db, lat, lng, required)
    start_t = _parse_booking_time(start_time)
    if not booking_date or not start_t:
        return pujaris

    end_t = (datetime.combine(booking_date, start_t) + timedelta(minutes=duration_minutes)).time()
    available = []
    for p in pujaris:
        pid = p.get("id")
        if pid and pujari_free_for_slot(
            db, str(pid), booking_date, start_t, end_t, str(service_id) if service_id else None
        ):
            available.append(p)
    return available


@router.get("/pujaris/previous")
def previous_pujaris(user=Depends(require_roles("customer")), db: Session = Depends(get_db)):
    rows = db.execute(
        text(
            """
            SELECT DISTINCT ON (u.id) u.id, u.name, p.approved_level, p.verification_status, p.available, u.blocked
            FROM bookings b
            JOIN users u ON u.id = b.pujari_id
            JOIN pujari_profiles p ON p.user_id = u.id
            WHERE b.customer_id = :cid AND b.pujari_id IS NOT NULL
            ORDER BY u.id, b.created_at DESC
            """
        ),
        {"cid": user["id"]},
    ).mappings().all()
    return [row_dict(r) for r in rows if not r["blocked"] and r["verification_status"] == "approved" and r["available"]]


@router.post("/bookings/virtual-precheck")
def virtual_precheck(request: Request, user=Depends(require_roles("customer"))):
    """Server-side VPN/proxy check before the Virtual Puja booking form is submitted."""
    from app.vpn_check import VPN_MESSAGE, inspect_ip, client_ip

    info = inspect_ip(client_ip(request))
    if info.get("vpn_or_proxy"):
        return {"ok": False, "blocked": True, "message": VPN_MESSAGE, "country_code": info.get("country_code")}
    return {"ok": True, "blocked": False, "country_code": info.get("country_code")}



def lead_notice_message(lead_hours: int) -> str:
    """The exact notice the puja needs, worded like the apps (packages/config bookingLeadNotice): whole days from
    48 hours up, otherwise hours ("1 hour", "36 hours")."""
    h = max(1, int(lead_hours))
    if h >= 48 and h % 24 == 0:
        return f"This puja must be booked at least {h // 24} days in advance"
    return f"This puja must be booked at least {h} hour{'' if h == 1 else 's'} in advance"


@router.post("/bookings")
def create_booking(
    body: BookingCreateIn,
    request: Request,
    background_tasks: BackgroundTasks,
    user=Depends(require_roles("customer")),
    db: Session = Depends(get_db),
):
    from app.platform_config import get_setting

    idempotency_key, idempotency_hash = _booking_idempotency(body, request)
    if idempotency_key:
        # Serialize same-customer/same-key requests. The unique partial index is
        # the final guard; this lock avoids a concurrent transaction abort.
        db.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:scope, 0))"),
            {"scope": f"{user['id']}:{idempotency_key}"},
        )
        replay = _existing_idempotent_response(
            db, str(user["id"]), idempotency_key, str(idempotency_hash)
        )
        if replay:
            return replay

    # A retry with the same idempotency key returned above and is not counted.
    rate_limit.check_user_action(db, user, "booking")
    if not body.terms_accepted:
        raise HTTPException(400, "Please accept the Terms & Conditions and Cancellation Policy")
    svc = db.execute(
        text("SELECT * FROM services WHERE id = CAST(:id AS uuid)"),
        {"id": str(body.service_id)},
    ).mappings().first()
    if not svc:
        raise HTTPException(404, "Service not found")
    if not svc.get("active"):
        raise HTTPException(400, "This service is not available for booking")
    if svc.get("standard_price_paise") is None or svc.get("pricing_status") == "awaiting_pricing":
        raise HTTPException(400, "This service is not yet available for booking")
    if body.mode == "virtual" and not bool(get_setting(db, "virtual_puja_enabled", False)):
        raise HTTPException(400, "Virtual Puja is currently disabled by Admin")
    if body.mode == "virtual":
        from app.timezones import ist_date_time, to_utc, validate_timezone
        from app.vpn_check import assert_not_vpn

        assert_not_vpn(request)
        if not (body.customer_timezone or "").strip():
            raise HTTPException(400, "Timezone is required for Virtual Puja")
        if not (body.customer_country or "").strip():
            raise HTTPException(400, "Country is required for Virtual Puja")
        try:
            validate_timezone(body.customer_timezone or "")
        except ValueError as e:
            raise HTTPException(400, str(e)) from e

    # Service-area gate: booking location must have an eligible pujari within radius.
    # Virtual Puja is assigned by schedule (India time), not by 10 km radius.
    if body.mode != "virtual":
        if body.latitude is None or body.longitude is None:
            raise HTTPException(400, "Booking location coordinates are required")
        try:
            area_ok = service_available_near(
                db,
                float(body.latitude),
                float(body.longitude),
                int(svc["required_level"] or 1),
                SERVICE_RADIUS_KM,
                service_id=str(body.service_id),
            )
        except Exception:
            raise HTTPException(503, "Unable to verify service availability. Please try again.")
        if not area_ok:
            from app.i18n import coded_http, customer_error_message, resolve_request_lang

            raise coded_http(
                400,
                PUJA_UNAVAILABLE_AT_ADDRESS,
                customer_error_message(PUJA_UNAVAILABLE_AT_ADDRESS, resolve_request_lang(request=request)),
            )

    # Per-puja minimum booking notice (default 48h / 2 days)
    lead_hours = int(svc.get("booking_lead_hours") if svc.get("booking_lead_hours") is not None else 48)
    if lead_hours < 1:
        lead_hours = 48

    duration = package_duration_minutes(svc, body.package_type)
    start_at_utc = None
    ist_date = body.booking_date
    start = body.start_time
    if body.mode == "virtual":
        from app.timezones import ist_date_time, to_utc

        start_at_utc = to_utc(body.booking_date, body.start_time, body.customer_timezone or "Asia/Kolkata")
        ist_date, start = ist_date_time(body.booking_date, body.start_time, body.customer_timezone or "Asia/Kolkata")
        end = (datetime.combine(ist_date, start) + timedelta(minutes=duration)).time()
        booking_start = start_at_utc.replace(tzinfo=None)
        earliest_allowed = datetime.utcnow() + timedelta(hours=lead_hours)
    else:
        end = (datetime.combine(body.booking_date, start) + timedelta(minutes=duration)).time()
        booking_start = datetime.combine(body.booking_date, body.start_time)
        earliest_allowed = datetime.now() + timedelta(hours=lead_hours)

    if booking_start < earliest_allowed:
        raise HTTPException(400, lead_notice_message(lead_hours))

    if body.mode == "virtual" and not svc["virtual_available"]:
        raise HTTPException(400, "This service is not available as a virtual puja")

    has_pujari = body.pujari_id is not None
    if not has_pujari:
        if body.recurring and body.recurring != "none":
            raise HTTPException(400, "Recurring series can be set up after admin assigns a pujari.")
        if body.mode != "virtual":
            from app.booking_offers import eligible_pujaris_for_booking

            if body.latitude is None or body.longitude is None:
                raise HTTPException(400, "Booking location coordinates are required")
            slot_candidates = eligible_pujaris_for_booking(
                db,
                latitude=float(body.latitude),
                longitude=float(body.longitude),
                required_level=int(svc["required_level"] or 1),
                booking_date=ist_date,
                start_time=start,
                end_time=end,
                service_id=str(body.service_id),
            )
            if not slot_candidates:
                # A verified pujari covers this address but is busy at this time.
                # Still take payment — admin assigns or cron refreshes offers.
                logger.warning(
                    "booking_no_slot_candidates customer=%s service=%s date=%s time=%s",
                    user["id"],
                    body.service_id,
                    ist_date,
                    start,
                )

    pujari = None
    if has_pujari:
        pujari = db.execute(
            text(
                """
                SELECT u.id, u.blocked, p.approved_level, p.verification_status, p.available
                FROM users u JOIN pujari_profiles p ON p.user_id = u.id
                WHERE u.id = CAST(:id AS uuid)
                """
            ),
            {"id": str(body.pujari_id)},
        ).mappings().first()
        if not pujari or pujari["blocked"] or pujari["verification_status"] != "approved" or not pujari["available"]:
            raise HTTPException(400, "This pujari is not available")
        if body.mode != "virtual":
            if body.latitude is None or body.longitude is None:
                raise HTTPException(400, "Booking location coordinates are required")
            if not pujari_covers_location(
                db, str(body.pujari_id), float(body.latitude), float(body.longitude), SERVICE_RADIUS_KM
            ):
                from app.i18n import coded_http, customer_error_message, resolve_request_lang

                raise coded_http(
                    400,
                    SERVICE_AREA_UNAVAILABLE,
                    customer_error_message(SERVICE_AREA_UNAVAILABLE, resolve_request_lang(request=request)),
                )

        from app.domain import pujari_blocked_on_slot

        if pujari_blocked_on_slot(db, str(body.pujari_id), ist_date, start, end):
            raise HTTPException(400, "This pujari is not available on the selected date")
        from app.pujari_levels import dispatch_level_ok

        if not dispatch_level_ok(pujari["approved_level"], int(svc["required_level"] or 1)):
            raise HTTPException(400, "Pujari is not eligible for this service")
        from app.pujari_services import pujari_has_verified_service

        if not pujari_has_verified_service(db, str(body.pujari_id), str(body.service_id)):
            raise HTTPException(400, "This pujari is not verified for this service")
        if slot_conflict(
            db, str(body.pujari_id), ist_date, start, end, str(body.service_id)
        ):
            raise HTTPException(409, "This time slot is already booked")

    from app.service_categories import service_is_death_related

    if body.include_samagri:
        from app.service_addons import customer_samagri_price_paise

        if svc.get("samagri_available") is False:
            raise HTTPException(400, "Samagri is not offered for this service")
        if customer_samagri_price_paise(db, dict(svc)) <= 0:
            raise HTTPException(400, "Samagri is not priced for this service")

    if body.include_alankaram:
        if service_is_death_related(db, str(body.service_id)):
            raise HTTPException(400, "Alankaram is not available for this type of service")
        if not svc.get("alankaram_available"):
            raise HTTPException(400, "Alankaram is not offered for this service")
        if int(svc.get("alankaram_price_paise") or 0) <= 0:
            raise HTTPException(400, "Alankaram is not priced for this service")

    from app.pricing import compute_quote

    city = body.city or (body.location_label.split(",")[-1].strip() if body.location_label else None)
    try:
        bill = compute_quote(
            db,
            service=svc,
            package_type=body.package_type,
            city=city,
            booking_date=ist_date,
            include_samagri=bool(body.include_samagri),
            include_alankaram=bool(body.include_alankaram),
            include_food=bool(body.include_food),
            mode=body.mode,
            country=body.customer_country,
        )
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    base = int(bill["basePrice"]) + int(bill["locationAdjustment"])
    platform_fee = int(bill["platformFee"])
    payable = int(bill["pujariShare"])
    peak = int(bill["peakFee"])
    gst_pct = float(bill["gstPercent"])
    gst_amt = int(bill["gstAmount"])
    total = int(bill["totalAmount"])
    pay_online = body.payment_method == "cashfree"
    if not pay_online:
        from app.customer_wallet import require_customer_wallet

        require_customer_wallet(db)
    if pay_online:
        from app.payments.providers import active_gateway

        if not active_gateway() or active_gateway().name != body.payment_method:
            raise HTTPException(503, "Online payment is not available right now. Please try again later.")
    else:
        wallet = db.execute(text("SELECT balance_paise FROM wallets WHERE user_id = :id"), {"id": user["id"]}).first()
        if not wallet or wallet[0] < total:
            raise HTTPException(400, "Insufficient wallet balance")

    from app.pujari_team import pujaris_required_for_package

    team_size = pujaris_required_for_package(dict(svc), body.package_type)

    booking_id = str(uuid4())
    number = f"BSV-{datetime.utcnow().strftime('%y%m%d')}-{booking_id[:8].upper()}"
    meeting = None
    public_invite = None
    # An online-paid booking waits for a verified payment before any pujari sees it.
    initial_status = "awaiting_payment" if pay_online else "pending_acceptance"
    needs_reassignment = False
    # Paid bookings: with pujari → that pujari accepts; without → broadcast offers within 10 km
    try:
        # The advisory lock is the fast path. The savepoint is the final guard
        # for deployments/proxies where concurrent sessions still reach INSERT.
        with db.begin_nested():
            db.execute(
                text(
                    """
            INSERT INTO bookings (
              id, booking_number, customer_id, pujari_id, service_id, package_type, mode, booking_kind,
              booking_date, start_time, end_time, location_label, address, latitude, longitude,
              meeting_url, status, payment_status, settlement_status, rating_status,
              base_price_paise, peak_fee_paise, platform_fee_paise, pujari_payable_paise,
              customer_platform_fee_paise, gateway_fee_paise, gateway_fee_percent, gateway_name,
              gst_percent, gst_amount_paise, total_paise, terms_accepted, special_instructions,
              main_puja_charge_paise, samagri_charge_paise, alankaram_charge_paise, food_charge_paise,
              pujari_reimbursement_paise, samagri_requested, alankaram_requested, food_requested,
              needs_reassignment, pujaris_required,
              customer_timezone, customer_country, start_at_utc, virtual_price_tier,
              idempotency_key, idempotency_request_hash
            ) VALUES (
              CAST(:id AS uuid), :num, :cid, CAST(:pid AS uuid), CAST(:sid AS uuid), :pkg, :mode, 'puja',
              :d, :st, :et, :loc, :addr, :lat, :lng, :meet, :bstatus, :pstatus, 'pending', 'not_applicable',
              :base, :peak, :plat, :payable, :cpfee, :gwfee, :gwpct, :gwname, :gstp, :gsta, :total, TRUE, :instr,
              :mainc, :samc, :alanc, :foodc, :reimb, :samreq, :alanreq, :foodreq,
              :needs_reassign, :team,
              :ctz, :ccountry, :start_utc, :vtier, :ikey, :ihash
            )
                    """
                ),
                {
            "id": booking_id,
            "num": number,
            "cid": user["id"],
            "pid": str(body.pujari_id) if body.pujari_id else None,
            "bstatus": initial_status,
            "pstatus": "pending" if pay_online else "paid",
            "needs_reassign": needs_reassignment,
            "sid": str(body.service_id),
            "pkg": body.package_type,
            "mode": body.mode,
            "d": ist_date,
            "st": start,
            "et": end,
            "loc": body.location_label,
            "addr": body.address,
            "lat": body.latitude,
            "lng": body.longitude,
            "meet": meeting,
            "base": base,
            "cpfee": int(bill["customerPlatformFee"]),
            "gwfee": int(bill["gatewayFee"]),
            "gwpct": bill["gatewayFeePercent"],
            "gwname": bill["gatewayName"],
            "peak": peak,
            "plat": platform_fee,
            "payable": payable,
            "gstp": gst_pct,
            "gsta": gst_amt,
            "total": total,
            "instr": body.special_instructions,
            "mainc": int(bill.get("mainPuja") or bill["basePrice"]),
            "samc": int(bill.get("samagri") or 0),
            "alanc": int(bill.get("alankaram") or 0),
            "foodc": int(bill.get("foodPrasadam") or 0),
            "reimb": int(bill.get("pujariReimbursement") or 0),
            "samreq": bool(body.include_samagri or bill.get("samagriIncludedInPremium")),
            "alanreq": bool(body.include_alankaram),
            "foodreq": bool(body.include_food),
            "team": team_size,
            "ctz": body.customer_timezone if body.mode == "virtual" else None,
            "ccountry": (body.customer_country or "").upper() if body.mode == "virtual" else None,
            "start_utc": start_at_utc,
            "vtier": bill.get("virtualPriceTier"),
            "ikey": idempotency_key,
                    "ihash": idempotency_hash,
                },
            )
    except IntegrityError:
        if not idempotency_key:
            raise
        replay = _existing_idempotent_response(
            db, str(user["id"]), idempotency_key, str(idempotency_hash)
        )
        if replay:
            return replay
        raise
    if not pay_online:
        try:
            apply_wallet(db, str(user["id"]), -total, "debit", f"Booking {number}", booking_id, number)
        except ValueError as e:
            db.rollback()
            raise HTTPException(400, str(e))
        db.execute(
            text(
                """
                INSERT INTO payments (booking_id, customer_id, amount_paise, status, provider, paid_at, verified_at)
                VALUES (CAST(:id AS uuid), CAST(:cid AS uuid), :amt, 'successful', 'wallet', NOW(), NOW())
                """
            ),
            {"id": booking_id, "cid": str(user["id"]), "amt": total},
        )
        db.execute(text("UPDATE bookings SET paid_at = NOW(), payment_provider = 'wallet' WHERE id = CAST(:id AS uuid)"), {"id": booking_id})
    save_booking_tax(
        db,
        booking_id,
        bill,
        str(user["id"]),
        {
            "mode": body.mode,
            "latitude": body.latitude,
            "longitude": body.longitude,
            "country": body.customer_country,
        },
    )
    # Recurring series (first occurrence is this booking; more dates recorded for follow-up)
    series_id = None
    next_dates: list[str] = []
    if has_pujari and body.recurring and body.recurring != "none":
        from datetime import timedelta as td
        from app.pricing import compute_quote

        try:
            dates: list = []
            if body.recurring == "selected_dates":
                dates = sorted({d for d in (body.selected_dates or []) if d != body.booking_date})
                if not dates:
                    raise HTTPException(400, "selected_dates required for selected_dates recurrence")
            else:
                count = int(body.recurring_count or (4 if body.recurring == "weekly" else 3))
                d = body.booking_date
                for _ in range(max(0, count - 1)):
                    if body.recurring == "weekly":
                        d = d + td(weeks=1)
                    else:
                        y, m = d.year, d.month + 1
                        if m > 12:
                            y, m = y + 1, 1
                        day = min(d.day, 28)
                        d = d.replace(year=y, month=m, day=day)
                    dates.append(d)

            series_id = str(uuid4())
            db.execute(
                text(
                    """
                    INSERT INTO recurring_series (
                      id, customer_id, pujari_id, service_id, package_type, mode, recurrence,
                      interval_count, selected_dates, start_date, start_time, location_label, address, city,
                      latitude, longitude, active
                    ) VALUES (
                      CAST(:id AS uuid), CAST(:c AS uuid), CAST(:p AS uuid), CAST(:s AS uuid),
                      :pkg, :mode, :rec, 1, CAST(:sdates AS jsonb), :sd, :st, :loc, :addr, :city, :lat, :lng, TRUE
                    )
                    """
                ),
                {
                    "id": series_id,
                    "c": user["id"],
                    "p": str(body.pujari_id),
                    "s": str(body.service_id),
                    "pkg": body.package_type,
                    "mode": body.mode,
                    "rec": body.recurring,
                    "sdates": json.dumps([x.isoformat() for x in dates]),
                    "sd": body.booking_date,
                    "st": start,
                    "loc": body.location_label,
                    "addr": body.address,
                    "city": city,
                    "lat": body.latitude,
                    "lng": body.longitude,
                },
            )
            db.execute(
                text("UPDATE bookings SET recurring_series_id = CAST(:sid AS uuid) WHERE id = CAST(:id AS uuid)"),
                {"sid": series_id, "id": booking_id},
            )
            skipped: list[str] = []
            for d in dates:
                child_bill = compute_quote(
                    db,
                    service=svc,
                    package_type=body.package_type,
                    city=city,
                    booking_date=d,
                    include_samagri=bool(body.include_samagri),
                    include_alankaram=bool(body.include_alankaram),
                    include_food=bool(body.include_food),
                    mode=body.mode,
                    country=body.customer_country,
                )
                c_base = int(child_bill["basePrice"])
                c_peak = int(child_bill["peakFee"])
                c_plat = int(child_bill["platformFee"])
                c_payable = int(child_bill["pujariShare"])
                c_gstp = float(child_bill["gstPercent"])
                c_gsta = int(child_bill["gstAmount"])
                c_total = int(child_bill["totalAmount"])
                if slot_conflict(db, str(body.pujari_id), d, start, end, str(body.service_id)):
                    skipped.append(d.isoformat())
                    continue
                next_dates.append(d.isoformat())
                nid = str(uuid4())
                nnum = f"BSV-{datetime.utcnow().strftime('%y%m%d')}-{nid[:8].upper()}"
                db.execute(
                    text(
                        """
                        INSERT INTO bookings (
                          id, booking_number, customer_id, pujari_id, service_id, package_type, mode,
                          booking_date, start_time, end_time, location_label, address, latitude, longitude,
                          status, payment_status, settlement_status, rating_status,
                          base_price_paise, peak_fee_paise, platform_fee_paise, pujari_payable_paise,
              customer_platform_fee_paise, gateway_fee_paise, gateway_fee_percent, gateway_name,
                          gst_percent, gst_amount_paise, total_paise, terms_accepted, recurring_series_id,
                          main_puja_charge_paise, samagri_charge_paise, alankaram_charge_paise, food_charge_paise,
                          pujari_reimbursement_paise, samagri_requested, alankaram_requested, food_requested,
                          pujaris_required, customer_timezone, customer_country, start_at_utc, virtual_price_tier
                        ) VALUES (
                          CAST(:id AS uuid), :num, :cid, CAST(:pid AS uuid), CAST(:sid AS uuid), :pkg, :mode,
                          :d, :st, :et, :loc, :addr, :lat, :lng,
                          'pending', 'pending', 'not_applicable', 'not_applicable',
                          :base, :peak, :plat, :payable, :cpfee, :gwfee, :gwpct, :gwname, :gstp, :gsta, :total, TRUE, CAST(:rs AS uuid),
                          :mainc, :samc, :alanc, :foodc, :reimb, :samreq, :alanreq, :foodreq, :team,
                          :ctz, :ccountry, :start_utc, :vtier
                        )
                        """
                    ),
                    {
                        "id": nid,
                        "num": nnum,
                        "cid": user["id"],
                        "pid": str(body.pujari_id),
                        "sid": str(body.service_id),
                        "pkg": body.package_type,
                        "mode": body.mode,
                        "d": d,
                        "st": start,
                        "et": end,
                        "loc": body.location_label,
                        "addr": body.address,
                        "lat": body.latitude,
                        "lng": body.longitude,
                        "base": c_base,
                        "cpfee": int(child_bill["customerPlatformFee"]),
                        "gwfee": int(child_bill["gatewayFee"]),
                        "gwpct": child_bill["gatewayFeePercent"],
                        "gwname": child_bill["gatewayName"],
                        "peak": c_peak,
                        "plat": c_plat,
                        "payable": c_payable,
                        "gstp": c_gstp,
                        "gsta": c_gsta,
                        "total": c_total,
                        "rs": series_id,
                        "mainc": int(child_bill.get("mainPuja") or child_bill["basePrice"]),
                        "samc": int(child_bill.get("samagri") or 0),
                        "alanc": int(child_bill.get("alankaram") or 0),
                        "foodc": int(child_bill.get("foodPrasadam") or 0),
                        "reimb": int(child_bill.get("pujariReimbursement") or 0),
                        "samreq": bool(body.include_samagri or child_bill.get("samagriIncludedInPremium")),
                        "alanreq": bool(body.include_alankaram),
                        "foodreq": bool(body.include_food),
                        "team": team_size,
                        "ctz": body.customer_timezone if body.mode == "virtual" else None,
                        "ccountry": (body.customer_country or "").upper() if body.mode == "virtual" else None,
                        "start_utc": start_at_utc,
                        "vtier": bill.get("virtualPriceTier"),
                    },
                )
                save_booking_tax(
                    db,
                    nid,
                    child_bill,
                    str(user["id"]),
                    {
                        "mode": body.mode,
                        "latitude": body.latitude,
                        "longitude": body.longitude,
                        "country": body.customer_country,
                    },
                )
            if skipped:
                db.execute(
                    text(
                        """
                        UPDATE recurring_series
                        SET selected_dates = CAST(:sd AS jsonb)
                        WHERE id = CAST(:id AS uuid)
                        """
                    ),
                    {
                        "id": series_id,
                        "sd": json.dumps({"created": next_dates, "skipped_conflicts": skipped}),
                    },
                )
        except HTTPException:
            raise
        except Exception:
            series_id = None
            next_dates = []
    if getattr(body, "referral_code", None):
        try:
            from app.referrals import apply_referral_code

            apply_referral_code(db, str(user["id"]), body.referral_code)
        except Exception:
            pass
    meeting = None
    public_invite = None
    invited_pujari_ids: list[str] = []
    email_queued = False
    checkout = None
    if pay_online:
        # Nothing is charged here: the booking waits for a verified gateway payment (app.payments.service).
        # Opened last, so a validation error above can never leave a payable order behind.
        from app.payments.service import checkout_payload, start_booking_checkout

        booking_row = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().one()
        checkout = checkout_payload(db, start_booking_checkout(db, dict(booking_row), user))
    else:
        from app.booking_finalize import finalize_paid_booking

        fin = finalize_paid_booking(db, booking_id) or {}
        meeting = fin.get("meeting_url")
        public_invite = fin.get("public_invite_url")
        invited_pujari_ids = fin.get("invited_pujari_ids") or []
        email_queued = bool(fin.get("email_queued"))
    response = {
        "id": booking_id,
        "booking_number": number,
        "total_paise": total,
        "meeting_url": meeting,
        "public_invite_url": public_invite,
        "status": "confirmed",
        "customer_display_status": "confirmed",
        "awaiting_pujari_assignment": not has_pujari,
        "eligible_pujari_found": bool(has_pujari or invited_pujari_ids),
        "admin_assignment_required": not has_pujari and not invited_pujari_ids,
        "assignment_status": (
            "assigned" if has_pujari else ("offers_sent" if invited_pujari_ids else "admin_assignment_required")
        ),
        "offers_sent": len(invited_pujari_ids) if not has_pujari else 0,
        "duration_minutes": duration,
        "recurring_series_id": series_id,
        "recurring_next_dates": next_dates,
        "breakdown": {
            "basePrice": bill["basePrice"],
            "locationAdjustment": bill["locationAdjustment"],
            "peakFee": peak,
            "platformFee": platform_fee,
            "customerPlatformFee": bill["customerPlatformFee"],
            "gatewayFee": bill["gatewayFee"],
            "gatewayName": bill["gatewayName"],
            "gstAmount": gst_amt,
            "totalAmount": total,
        },
        "recommended_list_email": "queued" if email_queued else "skipped",
    }
    if pay_online:
        response.update(
            {
                "status": "awaiting_payment",
                "customer_display_status": "awaiting_payment",
                "payment_status": "pending",
                "payment_required": True,
                "payment": checkout,
            }
        )
    if idempotency_key:
        db.execute(
            text(
                """
                UPDATE bookings SET idempotency_response = CAST(:response AS jsonb)
                WHERE id = CAST(:id AS uuid)
                """
            ),
            {"id": booking_id, "response": json.dumps(response, default=str)},
        )
    rate_limit.count_user_action(db, user, "booking")
    db.commit()
    if not pay_online:
        from app.booking_finalize import post_commit_side_effects

        background_tasks.add_task(post_commit_side_effects, booking_id)
    return response



def admin_booking_filters(
    *,
    mode: str | None = None,
    status: str | None = None,
    q: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    assignment: str | None = None,
    payment_status: str | None = None,
) -> tuple[str, dict]:
    """SQL AND-clauses + bind params for the admin booking list."""
    # Consultations live exclusively in muhurta_consultations. Every bookings
    # list represents a puja, including a physical puja linked to a consultation.
    extra = " AND COALESCE(b.booking_kind, 'puja') = 'puja' "
    params: dict = {}
    mode_n = (mode or "").strip().lower()
    if mode_n == "virtual":
        extra += " AND b.mode = 'virtual' "
    elif mode_n in ("physical", "in_person"):
        extra += " AND COALESCE(b.mode, 'in_person') <> 'virtual' "

    st = (status or "").strip().lower()
    if st in BOOKING_QUEUES:
        extra += f" AND {BOOKING_QUEUES[st]} "
    elif st == "needs_reassignment":
        extra += f" AND {NEEDS_ATTENTION_SQL} "
    elif st in {
        "pending",
        "pending_acceptance",
        "confirmed",
        "in_progress",
        "completed",
        "cancelled",
        "rejected",
        "awaiting_payment",
    }:
        extra += " AND b.status = :status "
        params["status"] = st

    assign = (assignment or "").strip().lower()
    if assign in ("unassigned", "needs_assignment"):
        # Only bookings a pujari can still be assigned to; cancelled, unpaid and past ones need no one.
        extra += f" AND b.pujari_id IS NULL AND {ASSIGNABLE_SQL} "
    elif assign == "assigned":
        extra += " AND b.pujari_id IS NOT NULL "

    pay = (payment_status or "").strip().lower()
    if pay in {"pending", "paid", "failed", "refund_pending", "refund_requested", "refunded"}:
        extra += " AND LOWER(COALESCE(b.payment_status, '')) = :payment_status "
        params["payment_status"] = pay

    if date_from:
        extra += " AND b.booking_date >= :date_from "
        params["date_from"] = date_from
    if date_to:
        extra += " AND b.booking_date <= :date_to "
        params["date_to"] = date_to

    query = (q or "").strip()
    if query:
        extra += """
          AND (
            b.booking_number ILIKE :q
            OR cu.name ILIKE :q
            OR COALESCE(cu.email, '') ILIKE :q
            OR COALESCE(pu.name, '') ILIKE :q
            OR s.name ILIKE :q
          )
        """
        params["q"] = f"%{query}%"
    return extra, params


@router.get("/bookings")
def list_bookings(
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
    mode: str | None = Query(None, description="virtual | physical | all"),
    status: str | None = Query(None),
    q: str | None = Query(None),
    date_from: date | None = Query(None),
    date_to: date | None = Query(None),
    assignment: str | None = Query(None, description="unassigned | assigned"),
    payment_status: str | None = Query(None),
    stats: bool = Query(False),
    bucket: str | None = Query(None, description="history — past and completed customer bookings"),
    user=Depends(current_user),
    db: Session = Depends(get_db),
):
    from app.booking_visibility import booking_for_role
    from app.timezones import display_pair

    offset = (page - 1) * limit
    mode_n = (mode or "").strip().lower()
    payment_stats = None

    if user["role"] in ("admin", "super_admin"):
        if not has_permission(db, user, "view_bookings", "manage_bookings"):
            if not has_permission(db, user, "view_virtual_puja", "manage_virtual_puja"):
                raise HTTPException(403, "You do not have permission to view bookings")
            mode_n = "virtual"
        if (status or "").strip().lower() in BOOKING_QUEUES:
            from app.booking_offers import ensure_offers_table

            ensure_offers_table(db)
        extra, filter_params = admin_booking_filters(
            mode=mode_n,
            status=status,
            q=q,
            date_from=date_from,
            date_to=date_to,
            assignment=assignment,
            payment_status=payment_status,
        )
        total = int(
            db.execute(
                text(
                    f"""
                    SELECT COUNT(*) FROM bookings b
                    JOIN users cu ON cu.id = b.customer_id
                    LEFT JOIN users pu ON pu.id = b.pujari_id
                    JOIN services s ON s.id = b.service_id
                    WHERE 1=1 {extra}
                    """
                ),
                filter_params,
            ).scalar()
            or 0
        )
        params: dict = {"lim": limit, "off": offset, **filter_params}
        rows = db.execute(
            text(
                f"""
                SELECT b.*, cu.name AS customer_name, pu.name AS pujari_name, s.name AS service_name,
                       {BOOKING_DURATION_SQL} AS duration_minutes, cu.email AS customer_email,
                       cu.public_id AS customer_public_id, pu.public_id AS pujari_public_id,
                       {ASSIGNABLE_SQL} AS can_assign, {NEEDS_ATTENTION_SQL} AS needs_attention,
                       {DATE_PASSED_SQL} AS date_passed,
                       (SELECT h.name FROM users h
                        WHERE b.assignment_history->-1->>'by_role' = 'head_pujari'
                          AND b.assignment_history->-1->>'to' = b.pujari_id::text
                          AND h.id::text = b.assignment_history->-1->>'by') AS assigned_by_head_name
                FROM bookings b
                JOIN users cu ON cu.id = b.customer_id
                LEFT JOIN users pu ON pu.id = b.pujari_id
                JOIN services s ON s.id = b.service_id
                WHERE 1=1 {extra}
                ORDER BY
                  CASE WHEN {NEEDS_ATTENTION_SQL} THEN 0 ELSE 1 END,
                  b.created_at DESC
                LIMIT :lim OFFSET :off
                """
            ),
            params,
        ).mappings().all()
        items = [row_dict(r) for r in rows]
        from app.pujari_team import enrich_booking_pujari_team

        for item in items:
            enrich_booking_pujari_team(item)
            utc = item.get("start_at_utc")
            item["schedule_display"] = display_pair(utc, item.get("customer_timezone"))
        mark_open_offers(db, items)
        if stats and is_super_admin(user):
            pay = db.execute(
                text(
                    f"""
                    SELECT
                      COALESCE(SUM(b.total_paise) FILTER (
                        WHERE LOWER(COALESCE(b.payment_status, '')) = 'paid'
                      ), 0) AS paid_total_paise,
                      COALESCE(SUM(b.platform_fee_paise) FILTER (
                        WHERE LOWER(COALESCE(b.payment_status, '')) = 'paid'
                      ), 0) AS platform_fee_paise,
                      COALESCE(SUM(COALESCE(b.pujari_payable_paise, 0)) FILTER (
                        WHERE LOWER(COALESCE(b.payment_status, '')) = 'paid'
                      ), 0) AS pujari_payable_paise
                    FROM bookings b
                    JOIN users cu ON cu.id = b.customer_id
                    LEFT JOIN users pu ON pu.id = b.pujari_id
                    JOIN services s ON s.id = b.service_id
                    WHERE 1=1 {extra}
                    """
                ),
                filter_params,
            ).mappings().first()
            payment_stats = {
                "paid_total_paise": int((pay or {}).get("paid_total_paise") or 0),
                "platform_fee_paise": int((pay or {}).get("platform_fee_paise") or 0),
                "pujari_payable_paise": int((pay or {}).get("pujari_payable_paise") or 0),
            }
    elif user["role"] in ("pujari", "head_pujari"):
        from app.booking_offers import ensure_offers_table

        ensure_offers_table(db)
        pid = user["id"]
        total = int(
            db.execute(
                text(
                    """
                    SELECT COUNT(DISTINCT b.id)
                    FROM bookings b
                    LEFT JOIN booking_pujari_offers o
                      ON o.booking_id = b.id AND o.pujari_id = CAST(:id AS uuid) AND o.status = 'invited'
                    WHERE COALESCE(b.booking_kind, 'puja') = 'puja' AND b.status <> 'awaiting_payment'
                      AND (
                        b.pujari_id = CAST(:id AS uuid)
                        OR (
                         b.pujari_id IS NULL
                         AND o.id IS NOT NULL
                         AND b.status IN ('pending', 'pending_acceptance')
                         AND b.payment_status = 'paid'
                        )
                      )
                    """
                ),
                {"id": pid},
            ).scalar()
            or 0
        )
        rows = db.execute(
            text(
                f"""
                SELECT b.*, cu.name AS customer_name, s.name AS service_name, {BOOKING_DURATION_SQL} AS duration_minutes,
                       o.status AS offer_status, o.distance_km AS offer_distance_km
                FROM bookings b
                JOIN users cu ON cu.id = b.customer_id
                JOIN services s ON s.id = b.service_id
                LEFT JOIN booking_pujari_offers o
                  ON o.booking_id = b.id AND o.pujari_id = CAST(:id AS uuid) AND o.status = 'invited'
                WHERE COALESCE(b.booking_kind, 'puja') = 'puja' AND b.status <> 'awaiting_payment'
                  AND (
                    b.pujari_id = CAST(:id AS uuid)
                    OR (
                     b.pujari_id IS NULL
                     AND o.id IS NOT NULL
                     AND b.status IN ('pending', 'pending_acceptance')
                     AND b.payment_status = 'paid'
                    )
                  )
                ORDER BY
                  -- Live and upcoming pujas first (soonest first), then past ones (most recent first): the app asks
                  -- for one page, so oldest-first left a busy pujari without their upcoming pujas and this month.
                  CASE WHEN b.status = 'in_progress' OR b.booking_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                       THEN 0 ELSE 1 END,
                  CASE WHEN b.status = 'in_progress' OR b.booking_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                       THEN b.booking_date END ASC,
                  CASE WHEN b.status = 'in_progress' OR b.booking_date >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date
                       THEN b.start_time END ASC NULLS LAST,
                  b.booking_date DESC, b.start_time DESC NULLS LAST, b.created_at DESC
                LIMIT :lim OFFSET :off
                """
            ),
            {"id": pid, "lim": limit, "off": offset},
        ).mappings().all()
        items = [booking_for_role(db, dict(r), user) for r in rows]
        from app.catalog import localized_service_name
        from app.i18n import user_preferred_lang

        user_lang = user_preferred_lang(db, str(user["id"]))
        for item in items:
            item["service_name"] = localized_service_name(
                db, str(item["service_id"]), user_lang, str(item.get("service_name") or "Puja")
            )
            item["schedule_display"] = display_pair(item.get("start_at_utc"), item.get("customer_timezone"))
    elif user["role"] == "customer":
        history_sql = ""
        history_order = "b.created_at DESC"
        if (bucket or "").strip().lower() == "history":
            # Past days include bookings nobody accepted: the customer sees those as "Date passed".
            history_sql = """
                  AND (
                    lower(COALESCE(b.status, '')) IN ('completed', 'cancelled', 'rejected', 'refunded')
                    OR (
                      b.booking_date < (timezone('Asia/Kolkata', now()))::date
                      AND lower(COALESCE(b.status, '')) IN ('pending', 'pending_acceptance', 'confirmed', 'in_progress')
                    )
                  )
            """
            history_order = "b.booking_date DESC NULLS LAST, b.start_time DESC NULLS LAST, b.created_at DESC"
        customer_id = str(user["id"])
        total = int(
            db.execute(
                text(
                    f"""
                    SELECT COUNT(*) FROM bookings b
                    WHERE b.customer_id = CAST(:id AS uuid)
                      AND COALESCE(b.booking_kind, 'puja') = 'puja'
                      {history_sql}
                    """
                ),
                {"id": customer_id},
            ).scalar()
            or 0
        )
        rows = db.execute(
            text(
                f"""
                SELECT b.*, pu.name AS pujari_name, s.name AS service_name, {BOOKING_DURATION_SQL} AS duration_minutes
                FROM bookings b
                LEFT JOIN users pu ON pu.id = b.pujari_id
                JOIN services s ON s.id = b.service_id
                WHERE b.customer_id = CAST(:id AS uuid)
                  AND COALESCE(b.booking_kind, 'puja') = 'puja'
                  {history_sql}
                ORDER BY {history_order}
                LIMIT :lim OFFSET :off
                """
            ),
            {"id": customer_id, "lim": limit, "off": offset},
        ).mappings().all()
        items = [
            booking_for_role(db, dict(r), user)
            for r in rows
            if str(r.get("customer_id") or "") == customer_id
        ]
        from app.catalog import localized_service_name
        from app.i18n import user_preferred_lang

        user_lang = user_preferred_lang(db, customer_id)
        for item in items:
            item["service_name"] = localized_service_name(
                db, str(item["service_id"]), user_lang, str(item.get("service_name") or "Puja")
            )
            item["schedule_display"] = display_pair(item.get("start_at_utc"), item.get("customer_timezone"))
    else:
        raise HTTPException(403, "Not allowed")

    out = {
        "items": items,
        "total": total,
        "page": page,
        "limit": limit,
        "pages": max(1, (total + limit - 1) // limit) if total else 1,
    }
    if payment_stats is not None:
        out["payment_stats"] = payment_stats
    return out


# Statuses the admin rescue endpoint may set. Everything with money or lifecycle side effects goes
# through its own endpoint: cancel (refund + penalty), reject, start/complete OTP (settlement).
ADMIN_RESCUE_STATUSES = {"pending_acceptance", "confirmed"}


@router.patch("/bookings/{booking_id}/status")
def update_status(booking_id: str, status: str = Query(...), user=Depends(require_roles("admin")), db: Session = Depends(get_db)):
    """Admin rescue only (re-open for reassignment / re-confirm). Pujaris use accept, reject and cancel."""
    from app.booking_state import set_booking_status

    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    ensure_booking_access(db, user, booking_id, "manage")
    if status not in ADMIN_RESCUE_STATUSES:
        raise HTTPException(
            400,
            "Use the cancel endpoint to cancel (applies refunds), and the start / complete OTP flow or admin "
            "override to start or complete a puja.",
        )
    set_booking_status(db, booking_id, status, actor_id=str(user["id"]))
    db.commit()
    return {"ok": True}


def _cancel_actor(user: dict, booking: dict) -> str:
    role = user.get("role") or ""
    if role in ("admin", "super_admin"):
        return "customer"  # admin cancel uses customer fee schedule for refund math
    if str(booking.get("customer_id")) == str(user.get("id")):
        return "customer"
    if role in ("pujari", "head_pujari") and str(booking.get("pujari_id")) == str(user.get("id")):
        return "pujari"
    raise HTTPException(403, "Not allowed")


CANCEL_AFTER_START = (
    "This puja's start time has passed, so it can no longer be cancelled here. "
    "Please raise a ticket and B-Seva support will help with this booking."
)
PUJARI_CANCEL_AFTER_DATE = (
    "This puja's date has passed, so it can no longer be cancelled here. "
    "Please contact B-Seva support about this booking."
)


def _cancel_closed_reason(user: dict, booking, actor: str) -> str | None:
    """Past bookings are handled by the B-Seva team (admin "date passed" / "not completed" queues): a customer
    cannot cancel once the puja's start time has passed, nor a pujari once its day is over. Admins always can."""
    from app.booking_attention import puja_day_over, start_has_passed

    if is_admin_like(user):
        return None
    if actor == "customer" and start_has_passed(booking.get("booking_date"), booking.get("start_time")):
        return CANCEL_AFTER_START
    if actor == "pujari" and puja_day_over(booking.get("booking_date")):
        return PUJARI_CANCEL_AFTER_DATE
    return None


def _cancel_fee_and_refund(db, booking, policy: dict, actor: str, total: int, paid: bool) -> tuple[int, int]:
    """Customer fee is % of booking total. Pujari under-24h / 100% is no-show (100% of puja cost)."""
    if actor == "pujari":
        # No customer refund: the booking stays live and goes back out to pujaris.
        if policy.get("late") or int(policy.get("fee_percent") or 0) >= 100:
            from app.no_show import penalty_paise_for_booking

            return penalty_paise_for_booking(db, booking), 0
        fee = int(round(total * int(policy.get("fee_percent") or 0) / 100)) if paid else 0
        return fee, 0
    if not paid:
        return 0, 0
    fee = min(total, int(round(total * int(policy.get("fee_percent") or 0) / 100)))
    # The refund is what the fee leaves, so fee + refund is always the amount paid (rounding each share
    # separately lost a paisa on odd totals, e.g. ₹7,332.85 → ₹733.28 + ₹6,599.56).
    return fee, max(0, total - fee)


PUJARI_CANCEL_WALLET_BLOCKED = (
    "Your wallet is zero or negative, that's why you can't cancel this booking. Please contact admin."
)


def _pujari_cancel_wallet_allowed(db, pujari_id: str, fee: int) -> bool:
    """Admin settings decide whether a pujari short of funds may still cancel an accepted booking."""
    from app.platform_config import get_setting

    balance = int(
        db.execute(
            text("SELECT balance_paise FROM wallets WHERE user_id = CAST(:id AS uuid)"),
            {"id": pujari_id},
        ).scalar()
        or 0
    )
    if not get_setting(db, "pujari_cancel_low_wallet_enabled", True):
        return balance > 0 and balance >= fee
    limit = max(0, int(get_setting(db, "pujari_cancel_wallet_negative_limit_paise", 300000) or 0))
    return balance - fee >= -limit


def _pujari_cancel_release(db, b, booking_id: str, user: dict, reason: str, fee: int, policy: dict) -> dict:
    """Take the pujari off the booking, charge their penalty and send it back out to pujaris."""
    from app.booking_state import set_booking_status

    prev = str(b["pujari_id"])
    hist = b.get("assignment_history") or []
    if isinstance(hist, str):
        try:
            hist = json.loads(hist)
        except Exception:
            hist = []
    if not isinstance(hist, list):
        hist = []
    hist.append(
        {
            "from": prev,
            "to": None,
            "by": str(user["id"]),
            "at": date.today().isoformat(),
            "prev_status": b.get("status"),
            "reason": "pujari_cancelled",
        }
    )
    db.execute(
        text(
            """
            UPDATE bookings SET
              pujari_id = NULL,
              accepted_at = NULL,
              assignment_history = CAST(:hist AS jsonb),
              needs_reassignment = FALSE,
              rejection_reason = NULL
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"hist": json.dumps(hist), "id": booking_id},
    )
    if b["status"] != "pending_acceptance":
        set_booking_status(db, booking_id, "pending_acceptance", actor_id=str(user["id"]))
    if fee > 0:
        try:
            apply_wallet(
                db,
                prev,
                -fee,
                "debit",
                f"Cancel penalty {b['booking_number']}",
                booking_id,
                allow_overdraft=True,
            )
        except ValueError as e:
            db.rollback()
            raise HTTPException(400, f"Pujari cancel fee could not be deducted: {e}") from e
    write_audit(db, str(user["id"]), f"pujari_cancel_released:{reason}", "booking", booking_id)

    invited: list[str] = []
    if b.get("mode") != "virtual":
        from app.booking_offers import create_offers_for_booking

        invited = create_offers_for_booking(db, booking_id, reinvite=True)
    num = str(b.get("booking_number") or booking_id[:8])
    try:
        from app.booking_offers import notify_pujaris_new_offer
        from app.routers.notifications import create_notification, customer_booking_link, notify_ops_staff

        svc_name = db.execute(
            text("SELECT name FROM services WHERE id = CAST(:id AS uuid)"), {"id": str(b["service_id"])}
        ).scalar()
        create_notification(
            db,
            user_id=str(b["customer_id"]),
            title="Finding Another Pujari",
            body=f"The pujari for booking {num} is no longer available. We are arranging another pujari for you.",
            category="booking",
            link=customer_booking_link(booking_id),
            extra_data={"booking_id": booking_id},
        )
        if invited:
            notify_pujaris_new_offer(
                db,
                pujari_ids=invited,
                booking_id=booking_id,
                booking_number=num,
                service_name=str(svc_name or "Puja"),
                service_id=str(b["service_id"]),
            )
        notify_ops_staff(
            db,
            title="Pujari Cancelled a Booking",
            body=(
                f"{num} was cancelled by the pujari and sent to {len(invited)} pujari(s)."
                if invited
                else f"{num} was cancelled by the pujari. No eligible pujari available — assign manually."
            ),
            category="ops",
            link="/admin/bookings?status=waiting_pujari" if invited else "/admin/bookings?status=needs_assignment",
        )
        from app.head_bookings import notify_heads_need_pujari

        notify_heads_need_pujari(db, dict(b), skip=prev, invited=invited)
    except Exception:
        logger.exception("pujari_cancel_notifications_failed booking=%s", booking_id)
    db.commit()
    return {
        "ok": True,
        "actor": "pujari",
        "fee_paise": fee,
        "refund_paise": 0,
        "policy": policy["policy"],
        "status": "pending_acceptance",
        "offers_sent": len(invited),
    }


class RescheduleIn(BaseModel):
    new_date: date
    new_start_time: time
    expected_fee_paise: int | None = None


@router.get("/bookings/{booking_id}/reschedule")
def reschedule_preview(booking_id: UUID, user=Depends(current_user), db: Session = Depends(get_db)):
    from app.booking_reschedule import reschedule_summary

    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": str(booking_id)}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    if str(b["customer_id"]) != str(user["id"]) and not is_admin_like(user):
        raise HTTPException(403, "Not allowed")
    return reschedule_summary(db, dict(b))


@router.post("/bookings/{booking_id}/reschedule")
def reschedule(
    booking_id: UUID,
    body: RescheduleIn,
    user=Depends(require_roles("customer")),
    db: Session = Depends(get_db),
):
    from app.booking_reschedule import reschedule_booking

    return reschedule_booking(db, str(booking_id), user, body.new_date, body.new_start_time, body.expected_fee_paise)


@router.get("/bookings/{booking_id}/cancel-preview")
def cancel_preview(booking_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    ensure_booking_access(db, user, booking_id, "view")
    actor = _cancel_actor(user, b)
    if b["status"] not in ("pending", "pending_acceptance", "confirmed"):
        raise HTTPException(400, f"Cannot cancel a booking in status {b['status']}")
    closed = _cancel_closed_reason(user, b, actor)
    if closed:
        raise HTTPException(400, closed)
    hours = hours_until(b["booking_date"], b["start_time"])
    policy = cancel_policy(hours, db=db, actor=actor)
    total = int(b["total_paise"] or 0)
    paid = b["payment_status"] == "paid"
    fee, refund = _cancel_fee_and_refund(db, b, policy, actor, total, paid)
    wallet_ok = actor != "pujari" or _pujari_cancel_wallet_allowed(db, str(b["pujari_id"]), fee)
    return {
        "ok": True,
        "actor": actor,
        "allowed": wallet_ok,
        "policy": policy["policy"],
        "hours_until": policy.get("hours"),
        "min_hours": policy.get("min_hours"),
        "fee_percent": policy["fee_percent"],
        "refund_percent": policy["refund_percent"] if actor == "customer" else 0,
        "fee_paise": fee,
        "refund_paise": refund,
        "total_paise": total,
        "payment_status": b["payment_status"],
        "message": None if wallet_ok else PUJARI_CANCEL_WALLET_BLOCKED,
    }


@router.post("/bookings/{booking_id}/cancel")
def cancel_booking(booking_id: str, reason: str | None = None, user=Depends(current_user), db: Session = Depends(get_db)):
    from app.validation_rules import validate_cancel_reason

    # Row lock: a concurrent second cancel waits here, then sees status='cancelled' (no double refund).
    b = db.execute(
        text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid) FOR UPDATE"), {"id": booking_id}
    ).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    ensure_booking_access(db, user, booking_id, "manage")
    actor = _cancel_actor(user, b)
    if b["status"] == "cancelled":
        raise HTTPException(400, "Already cancelled")
    if b["status"] not in ("pending", "pending_acceptance", "confirmed"):
        raise HTTPException(400, f"Cannot cancel a booking in status {b['status']}")
    closed = _cancel_closed_reason(user, b, actor)
    if closed:
        raise HTTPException(400, closed)
    policy = cancel_policy(hours_until(b["booking_date"], b["start_time"]), db=db, actor=actor)
    total = int(b["total_paise"] or 0)
    paid = b["payment_status"] == "paid"
    fee, refund = _cancel_fee_and_refund(db, b, policy, actor, total, paid)
    # Reason required when cancelling (meaningful text)
    reason_clean = validate_cancel_reason(reason, required=True)
    reason_full = reason_clean
    if actor == "pujari":
        if not _pujari_cancel_wallet_allowed(db, str(b["pujari_id"]), fee):
            raise HTTPException(400, PUJARI_CANCEL_WALLET_BLOCKED)
        return _pujari_cancel_release(db, b, booking_id, user, reason_clean, fee, policy)
    updated = db.execute(
        text(
            """
            UPDATE bookings SET status = 'cancelled', cancelled_at = NOW(), cancel_policy = :p,
              cancel_fee_paise = :fee, refund_paise = :ref, cancel_reason = :reason
            WHERE id = CAST(:id AS uuid) AND status IN ('pending', 'pending_acceptance', 'confirmed')
            RETURNING id
            """
        ),
        {"p": f"{actor}:{policy['policy']}", "fee": fee, "ref": refund, "reason": reason_full, "id": booking_id},
    ).first()
    if not updated:
        db.rollback()
        raise HTTPException(409, "Booking was already cancelled or changed. Please refresh.")
    db.execute(
        text(
            """
            INSERT INTO cancellations (booking_id, policy, percentage, fee_paise, refund_paise, reason)
            VALUES (CAST(:id AS uuid), :pol, :pct, :fee, :ref, :reason)
            """
        ),
        {
            "id": booking_id,
            "pol": f"{actor}:{policy['policy']}",
            "pct": policy["fee_percent"],
            "fee": fee,
            "ref": refund,
            "reason": reason_full,
        },
    )
    refund_result: dict[str, Any] = {"method": None}
    if refund:
        from app.payments.service import refund_booking_payment

        # Back to where the money came from: wallet bookings to the wallet, gateway bookings to the card/UPI/bank.
        refund_result = refund_booking_payment(
            db, dict(b), refund, reason=f"Cancellation {b['booking_number']}", initiated_by=str(user["id"])
        )
    refund_to_wallet = refund_result.get("method") == "wallet"
    try:
        from app.routers.notifications import (
            create_notification,
            customer_booking_link,
            notify_ops_staff,
            pujari_booking_link,
        )

        num = str(b.get("booking_number") or booking_id[:8])
        refund_note = ""
        # Exact rupees and paise: the same amount the cancel preview, refund and credit note show.
        if refund and refund_to_wallet:
            refund_note = f" A refund of ₹{int(refund) / 100:,.2f} was credited to your wallet."
        elif refund:
            refund_note = f" A refund of ₹{int(refund) / 100:,.2f} has been sent to your original payment method."
        create_notification(
            db,
            user_id=str(b["customer_id"]),
            title="Booking Cancelled",
            body=f"Booking {num} was cancelled.{refund_note}",
            category="booking",
            link=customer_booking_link(booking_id),
            extra_data={"booking_id": booking_id, "refund_paise": refund or 0},
            message_key="cancelled",
            message_vars={"number": num},
        )
        from app.whatsapp import msg91

        msg91.notify(db, "booking_cancelled", booking_id, b["customer_id"])
        if b.get("pujari_id"):
            msg91.notify(db, "pujari_booking_cancelled", booking_id, b["pujari_id"])
            create_notification(
                db,
                user_id=str(b["pujari_id"]),
                title="Booking Cancelled",
                body=f"Booking {num} was cancelled.",
                category="booking",
                link=pujari_booking_link(booking_id),
                extra_data={"booking_id": booking_id},
                message_key="cancelled",
                message_vars={"number": num},
            )
    except Exception:
        pass
    db.commit()
    # Emails after commit — never roll back booking/payment on mail failure
    try:
        from app.mail.booking_payload import booking_email_data_from_row, load_customer_email_context, load_service_name
        from app.mail.senders import send_booking_cancellation_email, send_refund_confirmation_email

        ctx = load_customer_email_context(db, str(b["customer_id"]))
        if ctx.get("email"):
            svc_name = load_service_name(db, str(b["service_id"]), ctx["language"])
            data = booking_email_data_from_row(
                dict(b),
                customer_name=ctx["name"],
                service_name=svc_name,
                language=ctx["language"],
                extra={"status": "cancelled"},
            )
            send_booking_cancellation_email(to=ctx["email"], data=data, reason=reason_full or "")
            if refund:
                send_refund_confirmation_email(
                    to=ctx["email"],
                    data=data,
                    refund_paise=refund,
                    refund_method="Wallet credit" if refund_to_wallet else "Original payment method",
                )
    except Exception:
        pass
    if refund and refund_result.get("refund_id"):
        from app.payments.service import submit_open_refunds

        try:
            # Best effort now; the payments reconciler retries with the same refund id if this fails.
            submit_open_refunds(db)
        except Exception:
            db.rollback()
            logger.exception("refund_submit_after_cancel_failed booking=%s", booking_id)
    if refund:
        try:
            from app.invoice_docs import create_credit_note, existing_customer_invoice

            orig = existing_customer_invoice(db, booking_id)
            if orig:
                create_credit_note(db, booking=dict(b), original=orig, refund_paise=int(refund))
                db.commit()
        except Exception:
            try:
                db.rollback()
            except Exception:
                pass
    return {
        "ok": True,
        "actor": actor,
        "fee_paise": fee,
        "refund_paise": refund,
        "refund_method": refund_result.get("method"),
        "policy": policy["policy"],
    }


@router.post("/recurring/{series_id}/cancel")
def cancel_recurring_series(series_id: str, reason: str | None = None, user=Depends(current_user), db: Session = Depends(get_db)):
    series = db.execute(
        text("SELECT * FROM recurring_series WHERE id = CAST(:id AS uuid)"),
        {"id": series_id},
    ).mappings().first()
    if not series:
        raise HTTPException(404, "Series not found")
    if user["role"] not in ("admin", "super_admin") and str(series["customer_id"]) != str(user["id"]):
        raise HTTPException(403, "Not allowed")
    ensure_admin_permission(db, user, "manage_bookings")
    db.execute(
        text("UPDATE recurring_series SET active = FALSE WHERE id = CAST(:id AS uuid)"),
        {"id": series_id},
    )
    rows = db.execute(
        text(
            """
            SELECT id FROM bookings
            WHERE recurring_series_id = CAST(:sid AS uuid)
              AND status IN ('pending', 'pending_acceptance', 'confirmed')
              AND payment_status = 'pending'
            """
        ),
        {"sid": series_id},
    ).mappings().all()
    cancelled = []
    for r in rows:
        db.execute(
            text(
                """
                UPDATE bookings SET status = 'cancelled', cancelled_at = NOW(),
                  cancel_reason = :reason, cancel_policy = 'series_cancel', refund_paise = 0
                WHERE id = CAST(:id AS uuid)
                """
            ),
            {"id": str(r["id"]), "reason": reason or "Series cancelled"},
        )
        cancelled.append(str(r["id"]))
    db.commit()
    return {"ok": True, "cancelled_pending_bookings": cancelled, "series_active": False}


@router.post("/bookings/{booking_id}/pay")
def pay_pending_booking(booking_id: str, user=Depends(require_roles("customer")), db: Session = Depends(get_db)):
    """Pay a booking created unpaid (later dates of a recurring booking). From the wallet, or online through the
    payment gateway when the customer wallet is off ({"payment_required": True, "checkout": ...})."""
    from app.customer_wallet import online_charges_required

    # Row lock so two concurrent pay requests cannot both debit the wallet.
    b = db.execute(
        text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid) FOR UPDATE"), {"id": booking_id}
    ).mappings().first()
    if not b:
        raise HTTPException(404, "Booking not found")
    if str(b["customer_id"]) != str(user["id"]):
        raise HTTPException(403, "Not allowed")
    if b["payment_status"] == "paid":
        raise HTTPException(400, "Already paid")
    if b["status"] == "cancelled":
        raise HTTPException(400, "Booking cancelled")
    if b["status"] == "awaiting_payment":
        raise HTTPException(409, "This booking is waiting for its online payment")
    total = int(b["total_paise"])
    if online_charges_required(db):
        from app.payments import charges

        open_charge = charges.open_charge_for(db, "booking_payment", booking_id)
        if open_charge:
            checkout = charges.resume_charge(db, str(open_charge["id"]), user)
        else:
            checkout = charges.start_charge(
                db, purpose="booking_payment", customer=user, amount_paise=total, subject_id=booking_id,
                reference=str(b["booking_number"]), booking_id=booking_id,
            )
        db.commit()
        return {"ok": False, "payment_required": True, "total_paise": total, "checkout": checkout}
    try:
        apply_wallet(db, str(user["id"]), -total, "debit", f"Pay booking {b['booking_number']}", booking_id)
    except ValueError as e:
        raise HTTPException(400, str(e))
    db.execute(
        text(
            """
            UPDATE bookings SET payment_status = 'paid', status = CASE
              WHEN status = 'pending' THEN 'pending_acceptance' ELSE status END
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"id": booking_id},
    )
    db.execute(
        text("INSERT INTO payments (booking_id, amount_paise, status, provider) VALUES (CAST(:id AS uuid), :amt, 'successful', 'wallet')"),
        {"id": booking_id, "amt": total},
    )
    try:
        from app.routers.notifications import create_notification, customer_booking_link

        create_notification(
            db,
            user_id=str(user["id"]),
            title="Payment Received",
            body=f"Payment for booking {b.get('booking_number') or booking_id[:8]} was successful.",
            category="payment",
            link=customer_booking_link(booking_id),
            extra_data={"booking_id": booking_id},
            message_key="paymentOk",
            message_vars={"number": str(b.get("booking_number") or booking_id[:8])},
        )
    except Exception:
        pass
    db.commit()
    after_pending_booking_paid(db, booking_id, str(user["id"]), method="Wallet", transaction_id=str(b.get("booking_number") or booking_id))
    return {"ok": True, "payment_status": "paid", "total_paise": total}


def after_pending_booking_paid(db: Session, booking_id: str, customer_id: str, *, method: str, transaction_id: str) -> None:
    """After a pending booking's payment is committed: the payment email and the invoice. Never raises."""
    b = db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": booking_id}).mappings().first()
    if not b:
        return
    try:
        from app.mail.booking_payload import booking_email_data_from_row, load_customer_email_context, load_service_name
        from app.mail.senders import send_payment_confirmation_email

        ctx = load_customer_email_context(db, customer_id)
        if ctx.get("email"):
            svc_name = load_service_name(db, str(b["service_id"]), ctx["language"])
            data = booking_email_data_from_row(
                dict(b),
                customer_name=ctx["name"],
                service_name=svc_name,
                language=ctx["language"],
                extra={"payment_status": "paid"},
            )
            send_payment_confirmation_email(to=ctx["email"], data=data, method=method, transaction_id=transaction_id)
    except Exception:
        pass
    try:
        from app.invoice_docs import issue_paid_booking_invoice

        issue_paid_booking_invoice(db, dict(b))
    except Exception:
        pass


@router.get("/pujaris/{pujari_id}/public")
def public_pujari_profile(pujari_id: str, db: Session = Depends(get_db)):
    from app.booking_visibility import public_pujari

    row = db.execute(
        text(
            """
            SELECT u.id, u.name, p.approved_level, p.verification_status, p.available,
                   p.city, p.experience_years, p.languages, p.specializations,
                   p.location_label
            FROM pujari_profiles p
            JOIN users u ON u.id = p.user_id
            WHERE u.id = CAST(:id AS uuid) AND u.blocked = FALSE
              AND p.verification_status = 'approved'
              AND COALESCE(p.website_publication_consent, FALSE) = TRUE
            """
        ),
        {"id": pujari_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Pujari not found")
    data = public_pujari(row_dict(row))
    ratings = db.execute(
        text(
            """
            SELECT COALESCE(AVG(stars),0) AS avg_stars, COUNT(*) AS rating_count
            FROM ratings WHERE to_user_id = CAST(:id AS uuid) AND skipped = FALSE AND role_from = 'customer'
              AND COALESCE(moderation_status, 'approved') = 'approved'
            """
        ),
        {"id": pujari_id},
    ).mappings().first()
    data["avg_stars"] = float(ratings["avg_stars"] or 0) if ratings else 0
    data["rating_count"] = int(ratings["rating_count"] or 0) if ratings else 0
    return data
