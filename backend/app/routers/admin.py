from datetime import datetime, timezone
from pathlib import Path
import time

from decimal import Decimal

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app import gst
from app.booking_attention import booking_queue_counts
from app.db import get_db
from app.deps import require_roles
from app.domain import row_dict
from app.rbac import (
    has_permission,
    is_super_admin,
    require_admin,
    require_any_permission,
    require_permission,
    require_super_admin,
)
from app.schemas import (
    AdminCustomerUpdateIn,
    AdminUserIn,
    BlockIn,
    LegalPolicyTranslationIn,
    LegalPolicyUpdateIn,
    PricingIn,
    PujariLevelIn,
    PujariRoleIn,
    PujariRoleUpdateIn,
    ServiceCategoryIn,
    ServiceIn,
    VerifyPujariIn,
)
from app.security import hash_password
from app.storage import content_type_for, delete_object, file_response, upload_bytes

router = APIRouter(prefix="/admin", tags=["admin"])


def _apply_virtual_prices(db: Session, service_id: str, body: ServiceIn) -> None:
    domestic = body.virtual_domestic_price_paise
    international = body.virtual_international_price_paise
    nri = body.online_nri_price_paise
    if domestic is None:
        domestic = nri
    if international is None:
        international = nri
    db.execute(
        text(
            """
            UPDATE services SET
              virtual_domestic_price_paise = :d,
              virtual_international_price_paise = :i,
              online_nri_price_paise = :nri
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"d": domestic, "i": international, "nri": international if international is not None else nri, "id": service_id},
    )

_CUSTOMER_LOCATION_SQL = """
COALESCE(
  NULLIF(TRIM(cp.location_label), ''),
  NULLIF(TRIM(CONCAT_WS(', ',
    NULLIF(TRIM(cp.city), ''),
    NULLIF(TRIM(cp.district), ''),
    NULLIF(TRIM(cp.state), '')
  )), '')
)"""

_PUJARI_LOCATION_SQL = """
COALESCE(
  NULLIF(TRIM(p.location_label), ''),
  NULLIF(TRIM(CONCAT_WS(', ',
    NULLIF(TRIM(p.city), ''),
    NULLIF(TRIM(p.district), ''),
    NULLIF(TRIM(p.state), '')
  )), '')
)"""

_USER_SORT_COLUMNS = {
    "id": "u.public_id",
    "public_id": "u.public_id",
    "name": "LOWER(u.name)",
    "email": "LOWER(u.email)",
    "phone": "u.phone",
    "location": f"LOWER({_CUSTOMER_LOCATION_SQL})",
    "language": "u.preferred_language",
    "status": "u.blocked",
    "created_at": "u.created_at",
}

_PUJARI_SORT_COLUMNS = {
    "id": "u.public_id",
    "public_id": "u.public_id",
    "name": "LOWER(u.name)",
    "email": "LOWER(u.email)",
    "phone": "u.phone",
    "location": f"LOWER({_PUJARI_LOCATION_SQL})",
    "approved_level": "p.approved_level",
    "experience": "p.experience_years",
    "services": "(SELECT COUNT(*) FROM pujari_verified_services vs WHERE vs.pujari_id = u.id)",
    "verification": "p.verification_status",
    "account": "u.blocked",
    "created_at": "u.created_at",
}


def _sql_order(sort_by: str | None, sort_dir: str | None, columns: dict[str, str], default: str) -> str:
    col = columns.get((sort_by or "").strip().lower(), default)
    direction = "DESC" if str(sort_dir or "desc").strip().lower() == "desc" else "ASC"
    return f"ORDER BY {col} {direction} NULLS LAST, {default} DESC"


@router.get("/stats")
def stats(user=Depends(require_super_admin), db: Session = Depends(get_db)):
    customers = db.execute(text("SELECT COUNT(*) FROM users WHERE role = 'customer'")).scalar() or 0
    # Active Pujaris = approved + not blocked (aligns with Approved list / ?status=approved)
    approved_active = db.execute(
        text(
            """
            SELECT COUNT(*)
            FROM pujari_profiles pp
            JOIN users u ON u.id = pp.user_id
            WHERE pp.verification_status = 'approved'
              AND u.role IN ('pujari', 'head_pujari')
              AND u.blocked = FALSE
            """
        )
    ).scalar() or 0
    bookings = db.execute(text("SELECT COUNT(*) FROM bookings")).scalar() or 0
    revenue = db.execute(text("SELECT COALESCE(SUM(total_paise),0) FROM bookings WHERE status <> 'cancelled'")).scalar() or 0
    pending_v = db.execute(text("SELECT COUNT(*) FROM pujari_profiles WHERE verification_status IN ('pending','under_review')")).scalar() or 0
    correction = db.execute(text("SELECT COUNT(*) FROM pujari_profiles WHERE verification_status = 'correction_required'")).scalar() or 0
    rejected = db.execute(text("SELECT COUNT(*) FROM pujari_profiles WHERE verification_status = 'rejected'")).scalar() or 0
    blocked_p = db.execute(text("SELECT COUNT(*) FROM users WHERE role IN ('pujari', 'head_pujari') AND blocked = TRUE")).scalar() or 0
    approved = db.execute(text("SELECT COUNT(*) FROM pujari_profiles WHERE verification_status = 'approved'")).scalar() or 0
    return {
        "totalCustomers": int(customers),
        "activePriests": int(approved_active),
        "totalBookings": int(bookings),
        "monthlyRevenue": int(revenue),
        "pujariStatus": {
            "active": int(approved),
            "pendingVerification": int(pending_v),
            "correctionRequired": int(correction),
            "rejected": int(rejected),
            "blocked": int(blocked_p),
        },
    }


@router.get("/stats/overview")
def stats_overview(user=Depends(require_super_admin), db: Session = Depends(get_db)):
    """Read-only operational snapshot for the admin dashboard (IST calendar days)."""
    q = lambda sql, **p: db.execute(text(sql), p)
    today = "(now() AT TIME ZONE 'Asia/Kolkata')::date"
    live = "status NOT IN ('cancelled','rejected')"

    def scalar(sql: str) -> int:
        return int(q(sql).scalar() or 0)

    revenue_month = scalar(
        f"SELECT COALESCE(SUM(total_paise),0) FROM bookings WHERE {live} "
        f"AND date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', {today}::timestamp)"
    )
    revenue_last_month = scalar(
        f"SELECT COALESCE(SUM(total_paise),0) FROM bookings WHERE {live} "
        f"AND date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', {today}::timestamp - interval '1 month')"
    )
    bookings_month = scalar(
        "SELECT COUNT(*) FROM bookings WHERE "
        f"date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', {today}::timestamp)"
    )
    bookings_last_month = scalar(
        "SELECT COUNT(*) FROM bookings WHERE "
        f"date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', {today}::timestamp - interval '1 month')"
    )
    new_customers_month = scalar(
        "SELECT COUNT(*) FROM users WHERE role = 'customer' AND "
        f"date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', {today}::timestamp)"
    )

    queues = booking_queue_counts(db)
    attention = {
        "waitingPujari": queues["waiting_pujari"],
        "needsAssignment": queues["needs_assignment"],
        "datePassed": queues["date_passed"],
        "notCompleted": queues["not_completed"],
        "inProgress": scalar("SELECT COUNT(*) FROM bookings WHERE status = 'in_progress'"),
        "openTickets": scalar("SELECT COUNT(*) FROM support_tickets WHERE status NOT IN ('resolved','closed')"),
        "overdueTickets": scalar(
            "SELECT COUNT(*) FROM support_tickets WHERE status NOT IN ('resolved','closed') AND sla_due_at IS NOT NULL AND sla_due_at < now()"
        ),
        "pendingVerification": scalar(
            "SELECT COUNT(*) FROM pujari_profiles p JOIN users u ON u.id = p.user_id "
            "WHERE u.blocked = FALSE AND p.verification_status IN ('pending','under_review')"
        ),
        "correctionRequired": scalar(
            "SELECT COUNT(*) FROM pujari_profiles p JOIN users u ON u.id = p.user_id "
            "WHERE u.blocked = FALSE AND p.verification_status = 'correction_required'"
        ),
        "pendingSettlements": scalar("SELECT COUNT(*) FROM bookings WHERE settlement_status = 'pending' AND status = 'completed'"),
    }

    trend_rows = q(
        f"""
        SELECT d::date AS day, COUNT(b.id) AS n
        FROM generate_series({today} - 6, {today}, interval '1 day') d
        LEFT JOIN bookings b ON (b.created_at AT TIME ZONE 'Asia/Kolkata')::date = d::date
        GROUP BY d ORDER BY d
        """
    ).mappings().all()
    todays = q(
        f"""
        SELECT b.id, b.booking_number, b.start_time, b.status, b.mode, b.location_label,
               s.name AS service_name, c.name AS customer_name, p.name AS pujari_name
        FROM bookings b
        LEFT JOIN services s ON s.id = b.service_id
        LEFT JOIN users c ON c.id = b.customer_id
        LEFT JOIN users p ON p.id = b.pujari_id
        WHERE b.booking_date = {today} AND b.{live}
        ORDER BY b.start_time NULLS LAST
        LIMIT 8
        """
    ).mappings().all()
    recent = q(
        """
        SELECT b.id, b.booking_number, b.booking_date, b.status, b.total_paise, b.created_at,
               s.name AS service_name, c.name AS customer_name
        FROM bookings b
        LEFT JOIN services s ON s.id = b.service_id
        LEFT JOIN users c ON c.id = b.customer_id
        ORDER BY b.created_at DESC
        LIMIT 6
        """
    ).mappings().all()
    top = q(
        f"""
        SELECT s.name, COUNT(*) AS n, COALESCE(SUM(b.total_paise),0) AS revenue
        FROM bookings b JOIN services s ON s.id = b.service_id
        WHERE b.created_at >= now() - interval '30 days' AND b.{live}
        GROUP BY s.name ORDER BY n DESC LIMIT 5
        """
    ).mappings().all()

    return {
        "todayBookings": scalar(f"SELECT COUNT(*) FROM bookings WHERE booking_date = {today} AND {live}"),
        "month": {
            "revenue": revenue_month,
            "revenueLastMonth": revenue_last_month,
            "bookings": bookings_month,
            "bookingsLastMonth": bookings_last_month,
            "newCustomers": new_customers_month,
        },
        "attention": attention,
        "lifecycle": queues,
        "last7Days": [{"day": str(r["day"]), "count": int(r["n"])} for r in trend_rows],
        "todaySchedule": [row_dict(r) for r in todays],
        "recentBookings": [row_dict(r) for r in recent],
        "topServices": [{"name": r["name"], "count": int(r["n"]), "revenue": int(r["revenue"])} for r in top],
    }


@router.get("/dashboard/ops")
def ops_dashboard(user=Depends(require_admin), db: Session = Depends(get_db)):
    """Operational dashboard for normal Admins (Super Admins may call it too).

    Every section is computed only when the caller holds the matching permission, and the
    response never contains money: no revenue, fees, payouts, settlements or amounts.
    """
    q = lambda sql, **p: db.execute(text(sql), p)
    scalar = lambda sql, **p: int(q(sql, **p).scalar() or 0)
    can = lambda *perms: has_permission(db, user, *perms)
    today = "(now() AT TIME ZONE 'Asia/Kolkata')::date"
    month = f"date_trunc('month', {today}::timestamp)"
    live = "status NOT IN ('cancelled','rejected')"
    out: dict = {"role": user["role"], "sections": []}

    if can("view_customers"):
        out["customers"] = {
            "total": scalar("SELECT COUNT(*) FROM users WHERE role = 'customer'"),
            "new_this_month": scalar(
                f"SELECT COUNT(*) FROM users WHERE role = 'customer' AND (created_at AT TIME ZONE 'Asia/Kolkata') >= {month}"
            ),
            "new_last_7_days": scalar(
                "SELECT COUNT(*) FROM users WHERE role = 'customer' AND created_at >= now() - interval '7 days'"
            ),
            "recent": [row_dict(r) for r in q(
                """
                SELECT u.id, u.name, u.created_at, cp.city
                FROM users u LEFT JOIN customer_profiles cp ON cp.user_id = u.id
                WHERE u.role = 'customer' ORDER BY u.created_at DESC LIMIT 5
                """
            ).mappings().all()],
        }
        out["sections"].append("customers")

    if can("view_pujaris", "verify_pujaris"):
        by_status = {r["s"]: int(r["n"]) for r in q(
            "SELECT COALESCE(verification_status, 'pending') AS s, COUNT(*) AS n FROM pujari_profiles GROUP BY 1"
        ).mappings().all()}
        out["pujaris"] = {
            "total": sum(by_status.values()),
            "approved": by_status.get("approved", 0),
            "pending_verification": by_status.get("pending", 0) + by_status.get("under_review", 0),
            "correction_required": by_status.get("correction_required", 0),
            "recent": [row_dict(r) for r in q(
                """
                SELECT u.id, u.name, pp.verification_status, pp.city, u.created_at
                FROM pujari_profiles pp JOIN users u ON u.id = pp.user_id
                ORDER BY u.created_at DESC LIMIT 5
                """
            ).mappings().all()],
        }
        out["sections"].append("pujaris")

    if can("view_bookings"):
        out["bookings"] = {
            "today": scalar(f"SELECT COUNT(*) FROM bookings WHERE booking_date = {today} AND {live}"),
            "upcoming": scalar(
                f"SELECT COUNT(*) FROM bookings WHERE booking_date > {today} AND status IN ('pending','pending_acceptance','confirmed')"
            ),
            "queues": booking_queue_counts(db),
            "in_progress": scalar("SELECT COUNT(*) FROM bookings WHERE status = 'in_progress'"),
            "completed_this_month": scalar(
                f"SELECT COUNT(*) FROM bookings WHERE status = 'completed' AND booking_date >= {month}::date"
            ),
            "cancelled_this_month": scalar(
                f"SELECT COUNT(*) FROM bookings WHERE status IN ('cancelled','rejected') AND (updated_at AT TIME ZONE 'Asia/Kolkata') >= {month}"
            ),
            "status_breakdown": {r["status"]: int(r["n"]) for r in q(
                "SELECT status, COUNT(*) AS n FROM bookings GROUP BY status"
            ).mappings().all()},
            "last_7_days": [{"day": str(r["day"]), "count": int(r["n"])} for r in q(
                f"""
                SELECT d::date AS day, COUNT(b.id) AS n
                FROM generate_series({today} - 6, {today}, interval '1 day') d
                LEFT JOIN bookings b ON (b.created_at AT TIME ZONE 'Asia/Kolkata')::date = d::date
                GROUP BY d ORDER BY d
                """
            ).mappings().all()],
            "today_schedule": [row_dict(r) for r in q(
                f"""
                SELECT b.id, b.booking_number, b.start_time, b.status, b.mode, b.location_label,
                       s.name AS service_name, c.name AS customer_name, p.name AS pujari_name
                FROM bookings b
                LEFT JOIN services s ON s.id = b.service_id
                LEFT JOIN users c ON c.id = b.customer_id
                LEFT JOIN users p ON p.id = b.pujari_id
                WHERE b.booking_date = {today} AND b.{live}
                ORDER BY b.start_time NULLS LAST LIMIT 8
                """
            ).mappings().all()],
            "recent": [row_dict(r) for r in q(
                """
                SELECT b.id, b.booking_number, b.booking_date, b.status, b.mode, b.created_at,
                       s.name AS service_name, c.name AS customer_name
                FROM bookings b
                LEFT JOIN services s ON s.id = b.service_id
                LEFT JOIN users c ON c.id = b.customer_id
                ORDER BY b.created_at DESC LIMIT 6
                """
            ).mappings().all()],
        }
        out["sections"].append("bookings")

    if can("view_bookings", "view_services"):
        # Popularity only: booking counts, never revenue.
        out["top_services"] = [{"name": r["name"], "count": int(r["n"])} for r in q(
            f"""
            SELECT s.name, COUNT(*) AS n
            FROM bookings b JOIN services s ON s.id = b.service_id
            WHERE b.created_at >= now() - interval '30 days' AND b.{live}
            GROUP BY s.name ORDER BY n DESC LIMIT 5
            """
        ).mappings().all()]
        out["sections"].append("top_services")

    if can("view_virtual_puja"):
        out["virtual_puja"] = {
            "today": scalar(f"SELECT COUNT(*) FROM bookings WHERE mode = 'virtual' AND booking_date = {today} AND {live}"),
            "upcoming": scalar(
                f"SELECT COUNT(*) FROM bookings WHERE mode = 'virtual' AND booking_date >= {today} AND status IN ('pending','pending_acceptance','confirmed')"
            ),
            "unassigned": scalar(
                "SELECT COUNT(*) FROM bookings WHERE mode = 'virtual' AND pujari_id IS NULL AND status IN ('pending','pending_acceptance','confirmed')"
            ),
        }
        out["sections"].append("virtual_puja")

    if can("view_services"):
        out["services"] = {
            "active": scalar("SELECT COUNT(*) FROM services WHERE COALESCE(active, TRUE) = TRUE"),
            "inactive": scalar("SELECT COUNT(*) FROM services WHERE COALESCE(active, TRUE) = FALSE"),
        }
        out["sections"].append("services")

    if can("view_reviews", "manage_reviews"):
        out["reviews"] = {
            # Same population the moderation page lists: customer reviews, not skipped, NULL = approved.
            "pending": scalar(
                "SELECT COUNT(*) FROM ratings WHERE role_from = 'customer' AND COALESCE(skipped, FALSE) = FALSE "
                "AND COALESCE(moderation_status, 'approved') = 'pending'"
            ),
        }
        out["sections"].append("reviews")

    if can("view_muhurtham", "manage_muhurtham"):
        out["muhurtham"] = {
            "requested": scalar("SELECT COUNT(*) FROM muhurta_consultations WHERE status = 'requested'"),
            "in_progress": scalar(
                "SELECT COUNT(*) FROM muhurta_consultations WHERE status NOT IN ('requested','completed','cancelled')"
            ),
        }
        out["sections"].append("muhurtham")

    if can("view_seva_events", "manage_seva_events"):
        out["seva_events"] = {
            "upcoming": scalar(
                "SELECT COUNT(*) FROM seva_events WHERE start_at >= now() AND COALESCE(status, '') NOT IN ('cancelled','completed')"
            ),
        }
        out["sections"].append("seva_events")

    if can("manage_support"):
        out["support"] = {
            "open": scalar("SELECT COUNT(*) FROM support_tickets WHERE status NOT IN ('resolved','closed')"),
            "overdue": scalar(
                "SELECT COUNT(*) FROM support_tickets WHERE status NOT IN ('resolved','closed') AND sla_due_at IS NOT NULL AND sla_due_at < now()"
            ),
        }
        out["sections"].append("support")

    return out


# Which permission an admin needs to see / change a user of each role. Admin accounts are
# Super Admin territory only.
_ROLE_VIEW_PERMISSION = {"customer": "view_customers", "pujari": "view_pujaris", "head_pujari": "view_pujaris"}
_ROLE_EDIT_PERMISSION = {"customer": "edit_customers", "pujari": "edit_pujaris", "head_pujari": "edit_pujaris"}
_ROLE_BLOCK_PERMISSION = {"customer": "edit_customers", "pujari": "block_pujaris", "head_pujari": "block_pujaris"}


def _ensure_can_act_on(db: Session, admin: dict, target_role: str, mapping: dict[str, str]) -> None:
    if is_super_admin(admin):
        return
    perm = mapping.get(target_role)
    if not perm or not has_permission(db, admin, perm):
        raise HTTPException(403, "You do not have permission to manage this account")


@router.get("/users")
def list_users(
    role: str | None = None,
    blocked: bool | None = None,
    q: str | None = None,
    app_version: str | None = None,
    sort_by: str | None = Query(None, alias="sort"),
    sort_dir: str | None = Query(None, alias="dir"),
    page: int = Query(1, ge=1),
    page_size: int = Query(10, ge=1, le=100),
    user=Depends(require_any_permission("view_customers", "view_pujaris", "manage_admins")),
    db: Session = Depends(get_db),
):
    sql = f"""
        SELECT u.id, u.public_id, u.name, u.email, u.phone, u.role, u.blocked, u.blocked_at, u.block_reason,
               u.created_at, u.preferred_language, cp.city, cp.district, cp.state, cp.location_label,
               {_CUSTOMER_LOCATION_SQL} AS location
        FROM users u
        LEFT JOIN customer_profiles cp ON cp.user_id = u.id
        WHERE 1=1
    """
    count_sql = """
        SELECT COUNT(*) FROM users u
        LEFT JOIN customer_profiles cp ON cp.user_id = u.id
        WHERE 1=1
    """
    params: dict = {}
    if not is_super_admin(user):
        visible = [r for r, perm in _ROLE_VIEW_PERMISSION.items() if has_permission(db, user, perm)]
        if role and role not in visible:
            raise HTTPException(403, "You do not have permission to view these accounts")
        if not role:
            sql += " AND u.role = ANY(:visible_roles)"
            count_sql += " AND u.role = ANY(:visible_roles)"
            params["visible_roles"] = visible
    if role:
        sql += " AND u.role = :role"
        count_sql += " AND u.role = :role"
        params["role"] = role
    if blocked is not None:
        sql += " AND u.blocked = :blocked"
        count_sql += " AND u.blocked = :blocked"
        params["blocked"] = blocked
    if q:
        like = " AND (u.name ILIKE :q OR u.email ILIKE :q OR u.phone ILIKE :q OR u.public_id ILIKE :q OR cp.location_label ILIKE :q OR cp.city ILIKE :q)"
        sql += like
        count_sql += like
        params["q"] = f"%{q}%"
    from app.app_version_users import attach_app_versions, filter_sql

    on_version = filter_sql(db, app_version, params)
    sql += on_version
    count_sql += on_version
    total = int(db.execute(text(count_sql), params).scalar() or 0)
    params["lim"] = page_size
    params["off"] = (page - 1) * page_size
    order = _sql_order(sort_by, sort_dir, _USER_SORT_COLUMNS, "u.created_at")
    sql += f" {order} LIMIT :lim OFFSET :off"
    items = [row_dict(r) for r in db.execute(text(sql), params).mappings().all()]
    if role in ("customer", "pujari", "head_pujari"):
        from app.referrals_admin import attach_referral_summary

        attach_referral_summary(db, items, "customer" if role == "customer" else "pujari")
    attach_app_versions(db, items)
    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "pages": max(1, (total + page_size - 1) // page_size) if total else 1,
    }


@router.get("/users/{user_id}/referrals")
def user_referrals(
    user_id: str,
    user=Depends(require_any_permission("view_customers", "view_pujaris")),
    db: Session = Depends(get_db),
):
    """Who referred this customer or pujari, and whom they referred (same side only)."""
    from app.booking_access import is_uuid
    from app.referrals_admin import referral_details

    if not is_uuid(user_id):
        raise HTTPException(404, "User not found")
    target = db.execute(text("SELECT role FROM users WHERE id = CAST(:id AS uuid)"), {"id": user_id}).first()
    if not target or target[0] not in _ROLE_VIEW_PERMISSION:
        raise HTTPException(404, "User not found")
    if not is_super_admin(user) and not has_permission(db, user, _ROLE_VIEW_PERMISSION[target[0]]):
        raise HTTPException(403, "You do not have permission to view this account")
    return referral_details(db, user_id, "customer" if target[0] == "customer" else "pujari")


@router.post("/users/{user_id}/block")
def block_user(user_id: str, body: BlockIn, admin=Depends(require_any_permission("block_pujaris", "edit_customers")), db: Session = Depends(get_db)):
    if str(admin["id"]) == user_id:
        raise HTTPException(400, "You cannot block your own account")
    target = db.execute(text("SELECT role FROM users WHERE id = CAST(:id AS uuid)"), {"id": user_id}).first()
    if not target:
        raise HTTPException(404, "User not found")
    _ensure_can_act_on(db, admin, target[0], _ROLE_BLOCK_PERMISSION)
    db.execute(
        text(
            """
            UPDATE users SET blocked = :b, blocked_at = :at, blocked_by = :by, block_reason = :reason
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {
            "b": body.blocked,
            "at": datetime.now(timezone.utc) if body.blocked else None,
            "by": admin["id"] if body.blocked else None,
            "reason": body.reason if body.blocked else None,
            "id": user_id,
        },
    )
    db.execute(
        text("INSERT INTO audit_logs (actor_id, action, entity_type, entity_id) VALUES (:a, :act, 'user', :e)"),
        {"a": admin["id"], "act": "block" if body.blocked else "unblock", "e": user_id},
    )
    db.commit()
    return {"ok": True}


@router.post("/users")
def create_user(body: AdminUserIn, admin=Depends(require_any_permission("create_customers", "create_pujaris")), db: Session = Depends(get_db)):
    from uuid import uuid4

    needed = {"customer": "create_customers", "pujari": "create_pujaris"}[body.role]
    if not has_permission(db, admin, needed):
        raise HTTPException(403, f"Missing permission: {needed}")

    existing = db.execute(
        text("SELECT id FROM users WHERE email = :e OR phone = :p"),
        {"e": str(body.email), "p": body.phone},
    ).first()
    if existing:
        raise HTTPException(400, "Email or phone already registered")
    user_id = str(uuid4())
    db.execute(
        text(
            """
            INSERT INTO users (id, name, email, phone, password_hash, role, preferred_language, calendar_preference, phone_verified)
            VALUES (CAST(:id AS uuid), :name, :email, :phone, :pw, :role, 'en', 'solar', TRUE)
            """
        ),
        {
            "id": user_id,
            "name": body.name,
            "email": str(body.email),
            "phone": body.phone,
            "pw": hash_password(body.password),
            "role": body.role,
        },
    )
    db.execute(text("INSERT INTO wallets (user_id) VALUES (CAST(:id AS uuid))"), {"id": user_id})
    if body.role == "customer":
        db.execute(
            text("INSERT INTO customer_profiles (user_id, location_label) VALUES (CAST(:id AS uuid), :loc)"),
            {"id": user_id, "loc": body.location},
        )
    else:
        # Complete later → pending + incomplete. Complete now → under_review for admin to finish & verify.
        vstatus = "under_review" if body.complete_profile_now else "pending"
        db.execute(
            text(
                """
                INSERT INTO pujari_profiles (
                  user_id, requested_level, approved_level, verification_status,
                  location_label, full_name, mobile_number, profile_complete, available
                )
                VALUES (
                  CAST(:id AS uuid), :lvl, NULL, :st,
                  :loc, :name, :phone, FALSE, FALSE
                )
                """
            ),
            {
                "id": user_id,
                "lvl": body.requested_level or 2,
                "st": vstatus,
                "loc": body.location,
                "name": body.name,
                "phone": body.phone,
            },
        )
    from app.public_ids import ensure_public_id

    ensure_public_id(db, user_id)
    if body.role == "pujari":
        from app.routers.notifications import notify_head_pujaris

        notify_head_pujaris(db, pujari_id=user_id, pujari_name=body.name)
    db.commit()
    return {
        "ok": True,
        "id": user_id,
        "complete_profile_now": bool(body.complete_profile_now) if body.role == "pujari" else None,
        "profile_incomplete": body.role == "pujari",
    }


@router.put("/users/{user_id}/customer")
def update_customer(
    user_id: str,
    body: AdminCustomerUpdateIn,
    admin=Depends(require_permission("edit_customers")),
    db: Session = Depends(get_db),
):
    row = db.execute(
        text("SELECT role FROM users WHERE id = CAST(:id AS uuid)"),
        {"id": user_id},
    ).first()
    if not row or row[0] != "customer":
        raise HTTPException(404, "Customer not found")
    if body.email:
        clash = db.execute(
            text("SELECT id FROM users WHERE email = :e AND id <> CAST(:id AS uuid)"),
            {"e": str(body.email), "id": user_id},
        ).first()
        if clash:
            raise HTTPException(400, "Email already in use")
    if body.phone:
        clash = db.execute(
            text("SELECT id FROM users WHERE phone = :p AND id <> CAST(:id AS uuid)"),
            {"p": body.phone, "id": user_id},
        ).first()
        if clash:
            raise HTTPException(400, "Phone already in use")
    db.execute(
        text(
            """
            UPDATE users SET
              name = COALESCE(:name, name),
              email = COALESCE(:email, email),
              phone = COALESCE(:phone, phone),
              preferred_language = COALESCE(:lang, preferred_language)
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {
            "name": body.name,
            "email": str(body.email) if body.email else None,
            "phone": body.phone,
            "lang": body.preferred_language,
            "id": user_id,
        },
    )
    if body.preferred_language:
        db.execute(
            text(
                """
                UPDATE customer_profiles SET preferred_language = :lang
                WHERE user_id = CAST(:id AS uuid)
                """
            ),
            {"lang": body.preferred_language, "id": user_id},
        )
    if body.location is not None:
        db.execute(
            text(
                """
                UPDATE customer_profiles SET location_label = :loc
                WHERE user_id = CAST(:id AS uuid)
                """
            ),
            {"loc": body.location, "id": user_id},
        )
    db.commit()
    return {"ok": True}


@router.delete("/users/{user_id}")
def delete_user(user_id: str, admin=Depends(require_any_permission("edit_customers", "edit_pujaris")), db: Session = Depends(get_db)):
    if str(admin["id"]) == user_id:
        raise HTTPException(400, "You cannot delete your own account")
    row = db.execute(text("SELECT role FROM users WHERE id = CAST(:id AS uuid)"), {"id": user_id}).first()
    if not row:
        raise HTTPException(404, "User not found")
    if row[0] in ("admin", "super_admin"):
        raise HTTPException(400, "Cannot delete an admin account")
    _ensure_can_act_on(db, admin, row[0], _ROLE_EDIT_PERMISSION)
    n = db.execute(text("SELECT COUNT(*) FROM bookings WHERE customer_id = CAST(:id AS uuid)"), {"id": user_id}).scalar() or 0
    if n:
        raise HTTPException(400, "This customer has bookings. Block the account instead of deleting.")
    db.execute(text("UPDATE users SET blocked_by = NULL WHERE blocked_by = CAST(:id AS uuid)"), {"id": user_id})
    db.execute(text("UPDATE bookings SET pujari_id = NULL WHERE pujari_id = CAST(:id AS uuid)"), {"id": user_id})
    db.execute(text("DELETE FROM users WHERE id = CAST(:id AS uuid)"), {"id": user_id})
    db.commit()
    return {"ok": True}


@router.get("/pujaris")
def list_pujaris(
    status: str | None = None,
    blocked: bool | None = None,
    q: str | None = None,
    app_version: str | None = None,
    sort_by: str | None = Query(None, alias="sort"),
    sort_dir: str | None = Query(None, alias="dir"),
    page: int = Query(1, ge=1),
    page_size: int = Query(10, ge=1, le=100),
    user=Depends(require_any_permission("view_pujaris", "verify_pujaris")),
    db: Session = Depends(get_db),
):
    base_where = " WHERE u.role IN ('pujari', 'head_pujari') "
    params: dict = {}
    st = (status or "").strip().lower()
    if st in ("blocked",):
        base_where += " AND u.blocked = TRUE"
    elif st in ("approved", "active"):
        base_where += " AND u.blocked = FALSE AND p.verification_status = 'approved'"
    elif st in ("pending", "pending_verification"):
        base_where += " AND u.blocked = FALSE AND p.verification_status IN ('pending', 'under_review')"
    elif st in ("correction_required", "correction"):
        base_where += " AND u.blocked = FALSE AND p.verification_status = 'correction_required'"
    elif st == "rejected":
        base_where += " AND u.blocked = FALSE AND p.verification_status = 'rejected'"
    elif st == "head_pujari":
        base_where += " AND u.blocked = FALSE AND (u.role = 'head_pujari' OR COALESCE(p.is_head_pujari, FALSE))"
    elif blocked is not None:
        base_where += " AND u.blocked = :blocked"
        params["blocked"] = blocked
    if q:
        base_where += " AND (u.name ILIKE :q OR u.email ILIKE :q OR u.phone ILIKE :q OR u.public_id ILIKE :q OR p.location_label ILIKE :q OR p.city ILIKE :q)"
        params["q"] = f"%{q}%"
    from app.app_version_users import attach_app_versions, filter_sql

    base_where += filter_sql(db, app_version, params)
    total = int(
        db.execute(
            text(f"SELECT COUNT(*) FROM users u JOIN pujari_profiles p ON p.user_id = u.id {base_where}"),
            params,
        ).scalar()
        or 0
    )
    params["lim"] = page_size
    params["off"] = (page - 1) * page_size
    order = _sql_order(sort_by, sort_dir, _PUJARI_SORT_COLUMNS, "u.created_at")
    sql = f"""
            SELECT u.id, u.public_id, u.name, u.email, u.phone, u.role, u.blocked, u.blocked_at, u.block_reason,
                   p.requested_level, p.approved_level, p.verification_status, p.available, p.location_label,
                   p.city, p.district, p.state, p.experience_years, p.specializations, p.pravara, p.joining_fee_status,
                   {_PUJARI_LOCATION_SQL} AS location,
                   COALESCE(p.is_head_pujari, FALSE) AS is_head_pujari,
                   COALESCE(p.profile_complete, FALSE) AS profile_complete,
                   COALESCE(p.profile_completion_percentage, 0) AS profile_completion_percentage
            FROM users u JOIN pujari_profiles p ON p.user_id = u.id
            {base_where}
            {order}
            LIMIT :lim OFFSET :off
            """
    rows = db.execute(text(sql), params).mappings().all()
    from app.pujari_services import enrich_pujari_rows_with_service_counts

    items = enrich_pujari_rows_with_service_counts(db, [row_dict(r) for r in rows])
    from app.referrals_admin import attach_referral_summary

    attach_referral_summary(db, items, "pujari")
    if user["role"] != "head_pujari":
        attach_app_versions(db, items)
    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "pages": max(1, (total + page_size - 1) // page_size) if total else 1,
    }


@router.post("/pujaris/{pujari_id}/verify")
def verify_pujari(pujari_id: str, body: VerifyPujariIn, admin=Depends(require_permission("verify_pujaris")), db: Session = Depends(get_db)):
    exists = db.execute(
        text(
            "SELECT profile_complete, verification_status, licence_type FROM pujari_profiles WHERE user_id = CAST(:id AS uuid)"
        ),
        {"id": pujari_id},
    ).mappings().first()
    if not exists:
        raise HTTPException(404, "Pujari not found")
    if body.verification_status == "approved":
        # Never approve without the required documents (Aadhaar; the driving licence when they have one).
        from app.profile_utils import MISSING_DOCUMENT_MESSAGES, pujari_missing_documents

        missing_docs = pujari_missing_documents(db, pujari_id, exists.get("licence_type"))
        if missing_docs:
            raise HTTPException(400, MISSING_DOCUMENT_MESSAGES[missing_docs[0]])
    if body.verification_status == "approved" and not exists.get("profile_complete"):
        raise HTTPException(400, "Cannot approve — pujari profile is incomplete")
    db.execute(
        text(
            """
            UPDATE pujari_profiles
            SET verification_status = :st,
                approved_level = COALESCE(:lvl, approved_level),
                rejection_reason = COALESCE(:rr, rejection_reason),
                available = CASE WHEN :st = 'approved' THEN TRUE ELSE available END
            WHERE user_id = CAST(:id AS uuid)
            """
        ),
        {
            "st": body.verification_status,
            "lvl": body.approved_level,
            "rr": body.rejection_reason,
            "id": pujari_id,
        },
    )
    db.execute(
        text("INSERT INTO audit_logs (actor_id, action, entity_type, entity_id) VALUES (:a, :act, 'pujari', :e)"),
        {"a": admin["id"], "act": f"verify_pujari:{body.verification_status}", "e": pujari_id},
    )
    db.commit()
    return {"ok": True}


@router.post("/pujaris/{pujari_id}/level")
def set_pujari_level(pujari_id: str, body: PujariLevelIn, admin=Depends(require_any_permission("approve_pujaris", "verify_pujaris", "edit_pujaris")), db: Session = Depends(get_db)):
    result = db.execute(
        text(
            """
            UPDATE pujari_profiles
            SET approved_level = :lvl
            WHERE user_id = CAST(:id AS uuid)
            """
        ),
        {"lvl": body.approved_level, "id": pujari_id},
    )
    if result.rowcount == 0:
        raise HTTPException(404, "Pujari not found")
    db.execute(
        text("INSERT INTO audit_logs (actor_id, action, entity_type, entity_id) VALUES (:a, 'set_pujari_level', 'pujari', :e)"),
        {"a": admin["id"], "e": pujari_id},
    )
    db.commit()
    return {"ok": True, "approved_level": body.approved_level}


@router.get("/services")
def admin_services(user=Depends(require_any_permission("view_services", "manage_services", "view_seva_events", "manage_seva_events")), db: Session = Depends(get_db)):
    from app.catalog import enrich_service

    # Available (priced + active) first, then Upcoming / Coming Soon
    rows = db.execute(
        text(
            """
            SELECT * FROM services
            ORDER BY
              CASE
                WHEN COALESCE(active, FALSE) = TRUE
                 AND COALESCE(pricing_status, 'awaiting_pricing') = 'priced'
                 AND standard_price_paise IS NOT NULL
                THEN 0
                ELSE 1
              END,
              homepage_rank NULLS LAST,
              display_order NULLS LAST,
              name
            """
        )
    ).mappings().all()
    try:
        items = [enrich_service(db, r, include_inactive_meta=True) for r in rows]
    except Exception:
        items = [row_dict(r) for r in rows]
    counts = {
        str(sid): int(n)
        for sid, n in db.execute(text("SELECT service_id, COUNT(*) FROM bookings GROUP BY service_id")).all()
    }
    for item in items:
        item["booking_count"] = counts.get(str(item.get("id") or ""), 0)
    return items


@router.patch("/services/{service_id}/availability")
def set_service_availability(
    service_id: str,
    body: dict,
    user=Depends(require_permission("manage_services")),
    db: Session = Depends(get_db),
):
    """Toggle Available ↔ Coming Soon. Featured pujas may remain Coming Soon on Home."""
    available = bool(body.get("available"))
    row = db.execute(
        text(
            """
            SELECT id, name, active, pricing_status, standard_price_paise,
                   is_featured_home, homepage_rank
            FROM services WHERE id = CAST(:id AS uuid)
            """
        ),
        {"id": service_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Service not found")

    if available:
        if row.get("standard_price_paise") is None:
            raise HTTPException(400, "Set a standard price before marking Available")
        db.execute(
            text(
                """
                UPDATE services
                SET active = TRUE, pricing_status = 'priced', updated_at = NOW()
                WHERE id = CAST(:id AS uuid)
                """
            ),
            {"id": service_id},
        )
    else:
        db.execute(
            text(
                """
                UPDATE services
                SET active = FALSE, pricing_status = 'awaiting_pricing', updated_at = NOW()
                WHERE id = CAST(:id AS uuid)
                """
            ),
            {"id": service_id},
        )
    db.commit()
    return {"ok": True, "available": available}


def _sync_service_categories(db: Session, service_id: str, category_slugs: list[str] | None) -> None:
    if category_slugs is None:
        return
    db.execute(
        text("DELETE FROM service_category_map WHERE service_id = CAST(:id AS uuid)"),
        {"id": service_id},
    )
    for slug in category_slugs:
        row = db.execute(
            text("SELECT id FROM service_categories WHERE slug = :s"),
            {"s": slug},
        ).first()
        if not row:
            continue
        db.execute(
            text(
                """
                INSERT INTO service_category_map (service_id, category_id)
                VALUES (CAST(:sid AS uuid), CAST(:cid AS uuid))
                ON CONFLICT DO NOTHING
                """
            ),
            {"sid": service_id, "cid": str(row[0])},
        )


def _pricing_status(body: ServiceIn) -> str:
    if body.pricing_status:
        return body.pricing_status
    if body.standard_price_paise is None:
        return "awaiting_pricing"
    return "priced"


def _ensure_dakshina_column(db: Session) -> None:
    try:
        db.execute(
            text(
                "ALTER TABLE services ADD COLUMN IF NOT EXISTS dakshina_share_percent NUMERIC NOT NULL DEFAULT 85"
            )
        )
        db.execute(text("ALTER TABLE services ADD COLUMN IF NOT EXISTS dakshina_amount_paise INTEGER"))
        db.execute(text("ALTER TABLE services ADD COLUMN IF NOT EXISTS premium_dakshina_amount_paise INTEGER"))
        db.execute(text("ALTER TABLE services ADD COLUMN IF NOT EXISTS premium_dakshina_share_percent NUMERIC"))
    except Exception:
        db.rollback()


@router.post("/services")
def create_service(body: ServiceIn, user=Depends(require_permission("manage_services")), db: Session = Depends(get_db)):
    import json
    from uuid import uuid4

    _ensure_dakshina_column(db)

    main = body.main_puja_price_paise
    if main is None:
        main = body.standard_price_paise
    pst = _pricing_status(body)
    active = bool(body.active) and pst == "priced" and body.standard_price_paise is not None
    sid = str(uuid4())
    db.execute(
        text(
            """
            INSERT INTO services (
              id, name, slug, description, short_description, full_description, benefits, local_name,
              spiritual_meaning, common_occasions, deity, tradition_notes, location_notes,
              whats_included, admin_notes, process_steps, priests_min, priests_max,
              homa_included, prasadam_included, sankalpa_required, languages, online_nri_price_paise,
              category, service_type, required_level,
              standard_price_paise, premium_price_paise, basic_price_paise, main_puja_price_paise,
              samagri_price_paise, alankaram_price_paise, food_price_paise,
              samagri_provider, alankaram_provider, food_provider,
              dakshina_share_percent, dakshina_amount_paise, premium_dakshina_amount_paise, premium_dakshina_share_percent,
              muhurta_consultation_enabled, muhurta_fee_paise, requires_muhurta,
              duration_minutes, premium_duration_minutes, pujaris_required,
              basic_pujaris_required, standard_pujaris_required, premium_pujaris_required,
              virtual_available, active,
              samagri_available, samagri_kit_addon_enabled, alankaram_available, food_available,
              image_path, image_url, search_aliases,
              is_popular, is_featured_home, is_seasonal, display_order, homepage_rank, pricing_status
            ) VALUES (
              CAST(:id AS uuid), :name, :slug, :desc, :short, :full, :ben, :local,
              :spirit, :occasions, :deity, :trad, :locn,
              :wincl, :anotes, CAST(:steps AS jsonb), :pmin, :pmax,
              :homa, :pras, :sank, CAST(:langs AS jsonb), :nri,
              :cat, :stype, :lvl,
              :std, :prm, :basic, :main,
              :sam, :alan, :food,
              :samp, :alanp, :foodp,
              :dak, :dak_amt, :dak_prm, :dak_prm_pct,
              :muh_en, :muh_fee, :req_muh,
              :dur, :dur_prm, :pujn, :pujn_basic, :pujn_std, :pujn_prm, :virt, :act,
              :sam_av, :sam_kit, :alan_av, :food_av,
              :img_p, :img_u, CAST(:aliases AS jsonb),
              :pop, :feat, :season, :ord, :rank, :pst
            )
            """
        ),
        {
            "id": sid,
            "name": body.name,
            "slug": body.slug,
            "desc": body.description,
            "short": body.short_description,
            "full": body.full_description,
            "ben": body.benefits,
            "local": body.local_name,
            "spirit": body.spiritual_meaning,
            "occasions": body.common_occasions,
            "deity": body.deity,
            "trad": body.tradition_notes,
            "locn": body.location_notes,
            "wincl": body.whats_included,
            "anotes": body.admin_notes,
            "steps": json.dumps(body.process_steps or []),
            "pmin": body.priests_min,
            "pmax": body.priests_max,
            "homa": bool(body.homa_included),
            "pras": bool(body.prasadam_included) if body.prasadam_included is not None else True,
            "sank": bool(body.sankalpa_required) if body.sankalpa_required is not None else True,
            "langs": json.dumps(body.languages or ["en"]),
            "nri": body.online_nri_price_paise,
            "cat": body.category or "puja",
            "stype": body.service_type or "puja",
            "lvl": body.required_level,
            "std": body.standard_price_paise,
            "prm": body.premium_price_paise,
            "basic": body.basic_price_paise,
            "main": main,
            "sam": body.samagri_price_paise or 0,
            "alan": body.alankaram_price_paise or 0,
            "food": body.food_price_paise or 0,
            "samp": body.samagri_provider or "included",
            "alanp": body.alankaram_provider or "included",
            "foodp": body.food_provider or "included",
            "dak": 85.0 if body.dakshina_share_percent is None else max(0.0, min(100.0, float(body.dakshina_share_percent))),
            "dak_amt": int(body.dakshina_amount_paise) if body.dakshina_amount_paise else None,
            # A Premium amount only means something alongside a fixed Standard amount.
            "dak_prm": int(body.premium_dakshina_amount_paise)
            if body.dakshina_amount_paise and body.premium_dakshina_amount_paise
            else None,
            "dak_prm_pct": None
            if body.premium_dakshina_share_percent is None
            else max(0.0, min(100.0, float(body.premium_dakshina_share_percent))),
            "muh_en": bool(body.muhurta_consultation_enabled),
            "muh_fee": int(body.muhurta_fee_paise or 0),
            "req_muh": bool(body.requires_muhurta),
            "dur": body.duration_minutes,
            "dur_prm": body.premium_duration_minutes,
            "pujn": body.pujaris_required or 1,
            "pujn_basic": body.basic_pujaris_required,
            "pujn_std": body.standard_pujaris_required,
            "pujn_prm": body.premium_pujaris_required,
            "virt": body.virtual_available,
            "act": active,
            "sam_av": bool(body.samagri_available) if body.samagri_available is not None else True,
            "sam_kit": bool(body.samagri_kit_addon_enabled),
            "alan_av": bool(body.alankaram_available),
            "food_av": bool(body.food_available),
            "img_p": body.image_path,
            "img_u": body.image_url,
            "aliases": json.dumps(body.search_aliases or []),
            "pop": bool(body.is_popular),
            "feat": bool(body.is_featured_home),
            "season": bool(body.is_seasonal),
            "ord": body.display_order if body.display_order is not None else 1000,
            "rank": body.homepage_rank,
            "pst": pst,
        },
    )
    _apply_virtual_prices(db, sid, body)
    # Seed EN translation row for customer preferred-language lookups
    db.execute(
        text(
            """
            INSERT INTO service_translations (
              service_id, language_code, short_description, full_description,
              spiritual_meaning, common_occasions, benefits, whats_included
            ) VALUES (
              CAST(:sid AS uuid), 'en', :short, :full,
              :spirit, :occasions, :ben, :wincl
            )
            ON CONFLICT (service_id, language_code) DO UPDATE SET
              short_description = EXCLUDED.short_description,
              full_description = EXCLUDED.full_description,
              spiritual_meaning = EXCLUDED.spiritual_meaning,
              common_occasions = EXCLUDED.common_occasions,
              benefits = EXCLUDED.benefits,
              whats_included = EXCLUDED.whats_included,
              updated_at = NOW()
            """
        ),
        {
            "sid": sid,
            "short": body.short_description,
            "full": body.full_description,
            "spirit": body.spiritual_meaning,
            "occasions": body.common_occasions,
            "ben": body.benefits,
            "wincl": body.whats_included,
        },
    )
    _sync_service_categories(db, sid, body.category_slugs)
    db.commit()
    return {"ok": True, "id": sid}


@router.put("/services/{service_id}")
def update_service(service_id: str, body: ServiceIn, user=Depends(require_permission("manage_services")), db: Session = Depends(get_db)):
    import json

    _ensure_dakshina_column(db)
    main = body.main_puja_price_paise
    if main is None:
        main = body.standard_price_paise
    pst = _pricing_status(body)
    # Admin can activate only when priced
    active = bool(body.active)
    if active and (body.standard_price_paise is None or pst == "awaiting_pricing"):
        raise HTTPException(400, "Set pricing before activating this service")
    # Featured / Top pujas may be Coming Soon (awaiting pricing) — still shown on Home
    if bool(body.is_featured_home) and body.homepage_rank is None:
        # optional: keep rank if already set
        pass
    result = db.execute(
        text(
            """
            UPDATE services SET name=:name, slug=:slug, description=:desc,
              short_description=:short, full_description=:full, benefits=:ben, local_name=:local,
              spiritual_meaning=:spirit, common_occasions=:occasions, deity=:deity,
              tradition_notes=:trad, location_notes=:locn, whats_included=:wincl, admin_notes=:anotes,
              process_steps=CAST(:steps AS jsonb),
              priests_min=:pmin, priests_max=:pmax,
              homa_included=:homa, prasadam_included=:pras, sankalpa_required=:sank,
              languages=CAST(:langs AS jsonb), online_nri_price_paise=:nri,
              category=:cat, service_type=:stype, required_level=:lvl,
              standard_price_paise=:std, premium_price_paise=:prm, basic_price_paise=:basic, main_puja_price_paise=:main,
              samagri_price_paise=:sam, alankaram_price_paise=:alan, food_price_paise=:food,
              samagri_provider=:samp, alankaram_provider=:alanp, food_provider=:foodp,
              dakshina_share_percent=:dak, dakshina_amount_paise=:dak_amt, premium_dakshina_amount_paise=:dak_prm,
              premium_dakshina_share_percent=:dak_prm_pct,
              muhurta_consultation_enabled=:muh_en, muhurta_fee_paise=:muh_fee, requires_muhurta=:req_muh,
              duration_minutes=:dur, pujaris_required=:pujn,
              premium_duration_minutes=CASE WHEN :dur_prm_sent THEN CAST(:dur_prm AS integer) ELSE premium_duration_minutes END,
              basic_pujaris_required=:pujn_basic, standard_pujaris_required=:pujn_std,
              premium_pujaris_required=:pujn_prm,
              virtual_available=:virt, active=:act,
              samagri_available=:sam_av, alankaram_available=:alan_av, food_available=:food_av,
              samagri_kit_addon_enabled=COALESCE(CAST(:sam_kit AS boolean), samagri_kit_addon_enabled),
              image_path=:img_p, image_url=:img_u, search_aliases=CAST(:aliases AS jsonb),
              is_popular=:pop, is_featured_home=:feat, is_seasonal=:season,
              display_order=:ord, homepage_rank=:rank, pricing_status=:pst,
              samagri_review_status=COALESCE(:srev, samagri_review_status),
              updated_at=NOW()
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {
            "name": body.name,
            "slug": body.slug,
            "desc": body.description,
            "short": body.short_description,
            "full": body.full_description,
            "ben": body.benefits,
            "local": body.local_name,
            "spirit": body.spiritual_meaning,
            "occasions": body.common_occasions,
            "deity": body.deity,
            "trad": body.tradition_notes,
            "locn": body.location_notes,
            "wincl": body.whats_included,
            "anotes": body.admin_notes,
            "steps": json.dumps(body.process_steps or []),
            "pmin": body.priests_min,
            "pmax": body.priests_max,
            "homa": bool(body.homa_included),
            "pras": True if body.prasadam_included is None else bool(body.prasadam_included),
            "sank": True if body.sankalpa_required is None else bool(body.sankalpa_required),
            "langs": json.dumps(body.languages or ["en", "hi", "te"]),
            "nri": body.online_nri_price_paise,
            "cat": body.category or "puja",
            "stype": body.service_type or "puja",
            "lvl": body.required_level,
            "std": body.standard_price_paise,
            "prm": body.premium_price_paise,
            "basic": body.basic_price_paise,
            "main": main,
            "sam": body.samagri_price_paise or 0,
            "alan": body.alankaram_price_paise or 0,
            "food": body.food_price_paise or 0,
            "samp": body.samagri_provider or "included",
            "alanp": body.alankaram_provider or "included",
            "foodp": body.food_provider or "included",
            "dak": 85.0 if body.dakshina_share_percent is None else max(0.0, min(100.0, float(body.dakshina_share_percent))),
            "dak_amt": int(body.dakshina_amount_paise) if body.dakshina_amount_paise else None,
            # A Premium amount only means something alongside a fixed Standard amount.
            "dak_prm": int(body.premium_dakshina_amount_paise)
            if body.dakshina_amount_paise and body.premium_dakshina_amount_paise
            else None,
            "dak_prm_pct": None
            if body.premium_dakshina_share_percent is None
            else max(0.0, min(100.0, float(body.premium_dakshina_share_percent))),
            "muh_en": bool(body.muhurta_consultation_enabled),
            "muh_fee": int(body.muhurta_fee_paise or 0),
            "req_muh": bool(body.requires_muhurta),
            "dur": body.duration_minutes,
            "dur_prm": body.premium_duration_minutes,
            "dur_prm_sent": "premium_duration_minutes" in body.model_fields_set,
            "pujn": body.pujaris_required or 1,
            "pujn_basic": body.basic_pujaris_required,
            "pujn_std": body.standard_pujaris_required,
            "pujn_prm": body.premium_pujaris_required,
            "virt": body.virtual_available,
            "act": active,
            "sam_av": bool(body.samagri_available) if body.samagri_available is not None else True,
            "sam_kit": body.samagri_kit_addon_enabled,
            "alan_av": bool(body.alankaram_available),
            "food_av": bool(body.food_available),
            "img_p": body.image_path,
            "img_u": body.image_url,
            "aliases": json.dumps(body.search_aliases or []),
            "pop": bool(body.is_popular),
            "feat": bool(body.is_featured_home),
            "season": bool(body.is_seasonal),
            "ord": body.display_order if body.display_order is not None else 1000,
            "rank": body.homepage_rank,
            "pst": pst,
            "srev": body.samagri_review_status,
            "id": service_id,
        },
    )
    if result.rowcount == 0:
        raise HTTPException(404, "Service not found")
    _apply_virtual_prices(db, service_id, body)
    _sync_service_categories(db, service_id, body.category_slugs)
    # Upsert EN translation defaults from primary fields
    try:
        db.execute(
            text(
                """
                INSERT INTO service_translations (
                  service_id, language_code, short_description, full_description,
                  spiritual_meaning, common_occasions, benefits, whats_included
                ) VALUES (
                  CAST(:id AS uuid), 'en', :short, :full, :spirit, :occasions, :ben, :wincl
                )
                ON CONFLICT (service_id, language_code) DO UPDATE SET
                  short_description = EXCLUDED.short_description,
                  full_description = EXCLUDED.full_description,
                  spiritual_meaning = EXCLUDED.spiritual_meaning,
                  common_occasions = EXCLUDED.common_occasions,
                  benefits = EXCLUDED.benefits,
                  whats_included = EXCLUDED.whats_included,
                  updated_at = NOW()
                """
            ),
            {
                "id": service_id,
                "short": body.short_description,
                "full": body.full_description,
                "spirit": body.spiritual_meaning,
                "occasions": body.common_occasions,
                "ben": body.benefits,
                "wincl": body.whats_included,
            },
        )
    except Exception:
        pass
    db.commit()
    return {"ok": True}


class ServiceLeadHoursIn(BaseModel):
    lead_hours: int = Field(ge=1, le=720)
    mpin: str = Field(min_length=4, max_length=12)


@router.put("/services/{service_id}/lead-hours")
def set_service_lead_hours(
    service_id: str,
    body: ServiceLeadHoursIn,
    request: Request,
    user=Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Minimum booking notice for one puja (hours before the puja starts). Super Admin only, needs the MPIN;
    every change is in the security audit log. The normal puja save never changes this value."""
    from app import rate_limit
    from app import sensitive_auth as sa

    row = db.execute(
        text("SELECT slug, booking_lead_hours FROM services WHERE id = CAST(:id AS uuid)"),
        {"id": service_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Service not found")
    sa.check_mpin(db, user, body.mpin, "service_lead_hours_change")
    before = int(row["booking_lead_hours"] or 48)
    db.execute(
        text("UPDATE services SET booking_lead_hours = :h, updated_at = NOW() WHERE id = CAST(:id AS uuid)"),
        {"h": body.lead_hours, "id": service_id},
    )
    sa.log_event(
        db,
        user,
        "service_lead_hours_change",
        "success",
        reference=str(row["slug"]),
        reason=f"{row['slug']}: {before}h -> {body.lead_hours}h",
        ip=rate_limit.client_ip(request),
    )
    sa.clear_mpin_failures(db, str(user["id"]))
    db.commit()
    return {"ok": True, "booking_lead_hours": body.lead_hours, "previous": before}


@router.post("/services/{service_id}/image")
async def upload_service_image(
    service_id: str,
    file: UploadFile = File(...),
    user=Depends(require_permission("manage_services")),
    db: Session = Depends(get_db),
):
    row = db.execute(
        text("SELECT id, slug, image_path FROM services WHERE id = CAST(:id AS uuid)"),
        {"id": service_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Service not found")
    data = await file.read()
    if not data:
        raise HTTPException(400, "Empty file")
    if len(data) > 8 * 1024 * 1024:
        raise HTTPException(400, "Image must be under 8MB")
    name = file.filename or "cover.jpg"
    ext = Path(name).suffix.lower() or ".jpg"
    if ext not in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
        raise HTTPException(400, "Use jpg, png, webp, or gif")
    rel = f"services/{service_id}/cover{ext}"
    # Drop previous storage objects for this service (any extension)
    prev = (row.get("image_path") or "").strip()
    if prev.startswith("services/"):
        try:
            delete_object(prev)
        except Exception:
            pass
    # Also try common cover extensions left from prior uploads
    for old_ext in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
        old = f"services/{service_id}/cover{old_ext}"
        if old != rel and old != prev:
            try:
                delete_object(old)
            except Exception:
                pass
    upload_bytes(rel, data, content_type_for(name))
    # Bust browser cache after replace
    public_url = f"/api/v1/services/{row['slug']}/image?v={int(time.time())}"
    db.execute(
        text(
            """
            UPDATE services
            SET image_path = :p, image_url = :u, updated_at = NOW()
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"p": rel, "u": f"/api/v1/services/{row['slug']}/image", "id": service_id},
    )
    db.commit()
    return {
        "ok": True,
        "image_path": rel,
        "image_url": f"/api/v1/services/{row['slug']}/image",
        "preview_url": public_url,
    }


@router.delete("/services/{service_id}/image")
def remove_service_image(
    service_id: str,
    user=Depends(require_permission("manage_services")),
    db: Session = Depends(get_db),
):
    row = db.execute(
        text("SELECT image_path FROM services WHERE id = CAST(:id AS uuid)"),
        {"id": service_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Service not found")
    prev = (row.get("image_path") or "").strip()
    if prev.startswith("services/"):
        try:
            delete_object(prev)
        except Exception:
            pass
    db.execute(
        text(
            """
            UPDATE services
            SET image_path = NULL, image_url = NULL, updated_at = NOW()
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"id": service_id},
    )
    db.commit()
    return {"ok": True}


@router.get("/service-categories")
def admin_list_categories(user=Depends(require_any_permission("view_services", "manage_services")), db: Session = Depends(get_db)):
    rows = db.execute(
        text("SELECT * FROM service_categories ORDER BY sort_order, name")
    ).mappings().all()
    return [row_dict(r) for r in rows]


@router.post("/service-categories")
def admin_create_category(
    body: ServiceCategoryIn,
    user=Depends(require_permission("manage_services")),
    db: Session = Depends(get_db),
):
    db.execute(
        text(
            """
            INSERT INTO service_categories (slug, name, description, sort_order, active)
            VALUES (:slug, :name, :desc, :ord, :act)
            """
        ),
        {
            "slug": body.slug,
            "name": body.name,
            "desc": body.description,
            "ord": body.sort_order,
            "act": body.active,
        },
    )
    db.commit()
    return {"ok": True}


@router.put("/service-categories/{category_id}")
def admin_update_category(
    category_id: str,
    body: ServiceCategoryIn,
    user=Depends(require_permission("manage_services")),
    db: Session = Depends(get_db),
):
    result = db.execute(
        text(
            """
            UPDATE service_categories SET
              slug=:slug, name=:name, description=:desc, sort_order=:ord, active=:act, updated_at=NOW()
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {
            "slug": body.slug,
            "name": body.name,
            "desc": body.description,
            "ord": body.sort_order,
            "act": body.active,
            "id": category_id,
        },
    )
    if result.rowcount == 0:
        raise HTTPException(404, "Category not found")
    db.commit()
    return {"ok": True}


@router.delete("/services/{service_id}")
def delete_service(service_id: str, user=Depends(require_permission("manage_services")), db: Session = Depends(get_db)):
    n = db.execute(text("SELECT COUNT(*) FROM bookings WHERE service_id = CAST(:id AS uuid)"), {"id": service_id}).scalar() or 0
    if n:
        db.execute(text("UPDATE services SET active = FALSE WHERE id = CAST(:id AS uuid)"), {"id": service_id})
        db.commit()
        return {"ok": True, "deactivated": True}
    db.execute(text("DELETE FROM services WHERE id = CAST(:id AS uuid)"), {"id": service_id})
    db.commit()
    return {"ok": True}


@router.get("/pricing")
def get_pricing(user=Depends(require_permission("manage_config")), db: Session = Depends(get_db)):
    return row_dict(db.execute(text("SELECT * FROM pricing_config WHERE id = 1")).mappings().one())


@router.put("/pricing")
def update_pricing(body: PricingIn, user=Depends(require_permission("manage_config")), db: Session = Depends(get_db)):
    if Decimal(str(body.gst_percent)) not in gst.OFFICIAL_RATES:
        raise HTTPException(400, "Enter a GST rate notified under GST, such as 0, 5, 12 or 18")
    db.execute(
        text("UPDATE pricing_config SET gst_percent = :g, peak_day_fee_paise = 0, updated_at = NOW() WHERE id = 1"),
        {"g": body.gst_percent},
    )
    db.commit()
    return {"ok": True}


def _serialize_pujari_role(row) -> dict:
    data = row_dict(row)
    examples = data.get("examples") or []
    if isinstance(examples, str):
        import json

        examples = json.loads(examples)
    data["examples"] = examples
    return data


@router.get("/pujari-roles")
def list_pujari_roles_admin(user=Depends(require_permission("manage_config")), db: Session = Depends(get_db)):
    rows = db.execute(text("SELECT * FROM pujari_roles ORDER BY level ASC")).mappings().all()
    out = []
    for r in rows:
        data = _serialize_pujari_role(r)
        lvl = data.get("level")
        pujari_n = int(
            db.execute(
                text(
                    """
                    SELECT COUNT(*) FROM pujari_profiles
                    WHERE approved_level = :lvl OR requested_level = :lvl
                    """
                ),
                {"lvl": lvl},
            ).scalar()
            or 0
        )
        svc_n = int(
            db.execute(text("SELECT COUNT(*) FROM services WHERE required_level = :lvl"), {"lvl": lvl}).scalar() or 0
        )
        data["pujari_count"] = pujari_n
        data["service_count"] = svc_n
        data["can_delete"] = pujari_n == 0 and svc_n == 0
        out.append(data)
    return out


@router.post("/pujari-roles")
def create_pujari_role(body: PujariRoleIn, user=Depends(require_permission("manage_config")), db: Session = Depends(get_db)):
    import json
    from uuid import uuid4

    next_level = db.execute(text("SELECT COALESCE(MAX(level), 0) + 1 FROM pujari_roles")).scalar() or 1
    role_id = str(uuid4())
    db.execute(
        text(
            """
            INSERT INTO pujari_roles (id, level, title, summary, examples)
            VALUES (CAST(:id AS uuid), :level, :title, :summary, CAST(:examples AS jsonb))
            """
        ),
        {
            "id": role_id,
            "level": next_level,
            "title": body.title,
            "summary": body.summary,
            "examples": json.dumps(body.examples or []),
        },
    )
    db.commit()
    row = db.execute(text("SELECT * FROM pujari_roles WHERE id = CAST(:id AS uuid)"), {"id": role_id}).mappings().one()
    return _serialize_pujari_role(row)


@router.put("/pujari-roles/{role_id}")
def update_pujari_role(role_id: str, body: PujariRoleUpdateIn, user=Depends(require_permission("manage_config")), db: Session = Depends(get_db)):
    import json

    existing = db.execute(text("SELECT * FROM pujari_roles WHERE id = CAST(:id AS uuid)"), {"id": role_id}).mappings().first()
    if not existing:
        raise HTTPException(404, "Role not found")
    title = body.title if body.title is not None else existing["title"]
    summary = body.summary if body.summary is not None else existing["summary"]
    examples = body.examples if body.examples is not None else (existing["examples"] or [])
    db.execute(
        text(
            """
            UPDATE pujari_roles
            SET title = :title, summary = :summary, examples = CAST(:examples AS jsonb), updated_at = NOW()
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"id": role_id, "title": title, "summary": summary, "examples": json.dumps(examples)},
    )
    db.commit()
    row = db.execute(text("SELECT * FROM pujari_roles WHERE id = CAST(:id AS uuid)"), {"id": role_id}).mappings().one()
    return _serialize_pujari_role(row)


@router.delete("/pujari-roles/{role_id}")
def delete_pujari_role(role_id: str, user=Depends(require_permission("manage_config")), db: Session = Depends(get_db)):
    row = db.execute(text("SELECT level FROM pujari_roles WHERE id = CAST(:id AS uuid)"), {"id": role_id}).mappings().first()
    if not row:
        raise HTTPException(404, "Role not found")
    level = row["level"]
    in_use = db.execute(
        text(
            """
            SELECT COUNT(*) FROM pujari_profiles
            WHERE approved_level = :lvl OR requested_level = :lvl
            """
        ),
        {"lvl": level},
    ).scalar() or 0
    if in_use:
        raise HTTPException(400, "Cannot delete — pujaris are assigned to this role level")
    svc_use = db.execute(text("SELECT COUNT(*) FROM services WHERE required_level = :lvl"), {"lvl": level}).scalar() or 0
    if svc_use:
        raise HTTPException(400, "Cannot delete — services require this role level")
    db.execute(text("DELETE FROM pujari_roles WHERE id = CAST(:id AS uuid)"), {"id": role_id})
    db.commit()
    return {"ok": True}


def _serialize_legal_policy(row) -> dict:
    data = row_dict(row)
    points = data.get("points") or []
    if isinstance(points, str):
        import json

        points = json.loads(points)
    data["points"] = points
    return data


@router.get("/legal")
def list_legal_policies(user=Depends(require_permission("manage_legal")), db: Session = Depends(get_db)):
    rows = db.execute(text("SELECT * FROM legal_policies ORDER BY sort_order ASC, title ASC")).mappings().all()
    return [_serialize_legal_policy(r) for r in rows]


@router.put("/legal/{slug}")
def update_legal_policy(slug: str, body: LegalPolicyUpdateIn, user=Depends(require_permission("manage_legal")), db: Session = Depends(get_db)):
    import json

    existing = db.execute(text("SELECT * FROM legal_policies WHERE slug = :slug"), {"slug": slug}).mappings().first()
    if not existing:
        raise HTTPException(404, "Policy not found")
    title = body.title if body.title is not None else existing["title"]
    version = body.version if body.version is not None else existing["version"]
    points = [{"title": p.title.strip(), "body": p.body.strip()} for p in body.points if p.body.strip()]
    db.execute(
        text(
            """
            UPDATE legal_policies
            SET title = :title, version = :version, points = CAST(:points AS jsonb), updated_at = NOW()
            WHERE slug = :slug
            """
        ),
        {"slug": slug, "title": title, "version": version, "points": json.dumps(points)},
    )
    db.commit()
    row = db.execute(text("SELECT * FROM legal_policies WHERE slug = :slug"), {"slug": slug}).mappings().one()
    return _serialize_legal_policy(row)


@router.get("/legal/{slug}/translations")
def list_legal_policy_translations(
    slug: str,
    user=Depends(require_permission("manage_legal")),
    db: Session = Depends(get_db),
):
    rows = db.execute(
        text(
            """
            SELECT t.language_code, t.title, t.points, t.updated_at
            FROM legal_policy_translations t
            JOIN legal_policies p ON p.id = t.policy_id
            WHERE p.slug = :slug
            ORDER BY t.language_code
            """
        ),
        {"slug": slug},
    ).mappings().all()
    return [_serialize_legal_policy(r) for r in rows]


@router.put("/legal/{slug}/translations")
def upsert_legal_policy_translation(
    slug: str,
    body: LegalPolicyTranslationIn,
    user=Depends(require_permission("manage_legal")),
    db: Session = Depends(get_db),
):
    import json

    points = [{"title": p.title.strip(), "body": p.body.strip()} for p in body.points if p.body.strip()]
    result = db.execute(
        text(
            """
            INSERT INTO legal_policy_translations (policy_id, language_code, title, points)
            SELECT id, :lang, :title, CAST(:points AS jsonb)
            FROM legal_policies WHERE slug = :slug
            ON CONFLICT (policy_id, language_code) DO UPDATE SET
              title = EXCLUDED.title, points = EXCLUDED.points, updated_at = NOW()
            """
        ),
        {
            "slug": slug,
            "lang": body.language_code,
            "title": body.title,
            "points": json.dumps(points),
        },
    )
    if result.rowcount == 0:
        raise HTTPException(404, "Policy not found")
    db.commit()
    return {"ok": True}


@router.post("/email/test-templates")
def admin_test_email_templates(
    to: str = Query("mybseva@gmail.com", max_length=200),
    user=Depends(require_permission("manage_config")),
    db: Session = Depends(get_db),
):
    """Admin-only: send all branded TEST templates with dummy data. Never uses live bookings."""
    import os

    from app.config import settings

    if settings.environment == "production" and os.getenv("ALLOW_EMAIL_TEST", "").strip() != "1":
        raise HTTPException(403, "Email test endpoint disabled in production (set ALLOW_EMAIL_TEST=1 to enable)")
    _ = db  # reserved for future audit logging
    from app.mail.test_send import send_all_test_templates

    report = send_all_test_templates(to=to.strip() or "mybseva@gmail.com")
    return report


@router.get("/email/smtp-status")
def admin_smtp_status(user=Depends(require_permission("manage_config"))):
    from app.mail.smtp_client import smtp_status

    return smtp_status()


@router.get("/documents/{pujari_id}")
def list_docs(pujari_id: str, user=Depends(require_any_permission("view_pujaris", "verify_pujaris", "edit_pujaris")), db: Session = Depends(get_db)):
    rows = db.execute(
        text("SELECT * FROM pujari_documents WHERE pujari_id = CAST(:id AS uuid) ORDER BY uploaded_at DESC"),
        {"id": pujari_id},
    ).mappings().all()
    return [row_dict(r) for r in rows]
