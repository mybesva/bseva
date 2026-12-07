"""Super Admin "Insights": business statistics with location / date / service filters, cached in Postgres.

Location rules:
  * Customers and their bookings use the CUSTOMER's location: customer_profiles first, then the most
    recent customer_addresses row (field by field). Bookings carry no city of their own.
  * Pujari counts use pujari_profiles' location.
  * Comparisons are case-insensitive and trimmed.

All money is in paise. "Bookings" never include unfinished online checkouts (status 'awaiting_payment').
GMV / earnings use the same "paid" rule as the Reports page (payment_status paid, not cancelled/rejected).
"""
from __future__ import annotations

import hashlib
import json
import logging
import uuid
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.insights_website import website_visitor_stats
from app.routers.reports import RANGE_KEYS, _pct_change, period_bounds
from app.timezones import IST_ZONE

logger = logging.getLogger("bseva.insights")

CACHE_TTL_SECONDS = 900
LOC_FIELDS = ("country", "state", "district", "city", "pincode")
MAX_CUSTOM_DAYS = 366 * 5
IST = ZoneInfo(IST_ZONE)

LIVE = "b.status NOT IN ('cancelled', 'rejected', 'awaiting_payment')"
PAID = "COALESCE(b.payment_status, 'paid') = 'paid' AND b.status NOT IN ('cancelled', 'rejected', 'awaiting_payment')"
PAYMENT_OK = "p.status IN ('successful', 'paid', 'completed')"
PUJARI_ROLES = "u.role IN ('pujari', 'head_pujari')"

# One row per customer with a resolved location (profile first, latest saved address second).
CUST_LOC_SQL = """
SELECT u.id AS user_id, u.created_at, u.deleted_at,
       COALESCE(NULLIF(TRIM(cp.country), ''), NULLIF(TRIM(ca.country), '')) AS country,
       COALESCE(NULLIF(TRIM(cp.state), ''), NULLIF(TRIM(ca.state), '')) AS state,
       COALESCE(NULLIF(TRIM(cp.district), ''), NULLIF(TRIM(ca.district), '')) AS district,
       COALESCE(NULLIF(TRIM(cp.city), ''), NULLIF(TRIM(ca.city), '')) AS city,
       COALESCE(NULLIF(TRIM(cp.pincode), ''), NULLIF(TRIM(ca.pincode), '')) AS pincode
FROM users u
LEFT JOIN customer_profiles cp ON cp.user_id = u.id
LEFT JOIN LATERAL (
  SELECT a.country, a.state, a.district, a.city, a.pincode
  FROM customer_addresses a
  WHERE a.user_id = u.id
  ORDER BY a.updated_at DESC NULLS LAST, a.created_at DESC NULLS LAST
  LIMIT 1
) ca ON TRUE
WHERE u.role = 'customer'
"""

PUJARI_LOC_SQL = """
SELECT pp.user_id,
       NULLIF(TRIM(pp.country), '') AS country,
       NULLIF(TRIM(pp.state), '') AS state,
       NULLIF(TRIM(pp.district), '') AS district,
       NULLIF(TRIM(pp.city), '') AS city,
       NULLIF(TRIM(pp.pincode), '') AS pincode
FROM pujari_profiles pp
JOIN users u ON u.id = pp.user_id
WHERE u.role IN ('pujari', 'head_pujari')
"""

LEVEL_LABELS = {1: "Level 1", 2: "Level 2", 3: "Level 3", 4: "Level 4", 5: "Chava Seva", 6: "Pravachana Seva"}


# --------------------------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------------------------
def _clean_str(v: Any) -> str | None:
    s = str(v or "").strip()
    return s or None


def _num(v: Any) -> Any:
    if isinstance(v, Decimal):
        return int(v) if v == v.to_integral_value() else float(round(v, 2))
    return v


def _i(v: Any) -> int:
    try:
        return int(v or 0)
    except (TypeError, ValueError):
        return 0


def _f(v: Any, nd: int = 2) -> float | None:
    if v is None:
        return None
    try:
        return round(float(v), nd)
    except (TypeError, ValueError):
        return None


def _pct(part: float, whole: float) -> float:
    return round(part * 100.0 / whole, 1) if whole else 0.0


def _metric(key: str, label: str, value: Any, previous: Any = None, fmt: str = "number") -> dict[str, Any]:
    change = None
    if previous is not None and value is not None:
        change = _pct_change(float(value), float(previous))
    return {"key": key, "label": label, "value": value, "previous": previous, "change_pct": change, "format": fmt}


def _title(s: Any) -> str:
    return str(s or "").replace("_", " ").strip().title() or "Unknown"


def _span_label(start: date, end: date) -> str:
    if start == end:
        return f"{start.day} {start:%b %Y}"
    if start.year == end.year:
        return f"{start.day} {start:%b} – {end.day} {end:%b %Y}"
    return f"{start.day} {start:%b %Y} – {end.day} {end:%b %Y}"


_RANGE_NAMES = {
    "today": "Today",
    "last_7_days": "Last 7 days",
    "last_30_days": "Last 30 days",
    "last_90_days": "Last 90 days",
    "this_year": "This year",
    "custom": "Custom range",
}


def _ist_midnight(d: date) -> datetime:
    return datetime.combine(d, time(0), IST)


# --------------------------------------------------------------------------------------------
# Request normalisation + cache key
# --------------------------------------------------------------------------------------------
def normalise_request(
    range_key: str | None,
    date_from: str | None,
    date_to: str | None,
    filters: dict[str, Any],
    *,
    today: date | None = None,
) -> dict[str, Any]:
    key = (range_key or "last_30_days").strip().lower()
    if key not in RANGE_KEYS:
        key = "last_30_days"
    start, end, _ = period_bounds(key, date_from, date_to, today=today)
    if (end - start).days + 1 > MAX_CUSTOM_DAYS:
        raise HTTPException(400, "Date range is too long (5 years at most)")
    days = (end - start).days + 1
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=days - 1)
    clean = {f: _clean_str(filters.get(f)) for f in LOC_FIELDS}
    service_id = _clean_str(filters.get("service_id"))
    if service_id:
        try:
            service_id = str(uuid.UUID(service_id))
        except ValueError as e:
            raise HTTPException(400, "service_id must be a UUID") from e
    clean["service_id"] = service_id
    return {
        "range": key,
        "from": date_from[:10] if key == "custom" and date_from else None,
        "to": date_to[:10] if key == "custom" and date_to else None,
        "start": start,
        "end": end,
        "prev_start": prev_start,
        "prev_end": prev_end,
        "filters": clean,
    }


def cache_key(req: dict[str, Any]) -> str:
    basis = {
        "v": 1,
        "range": req["range"],
        "from": req["from"],
        "to": req["to"],
        "start": req["start"].isoformat(),
        "end": req["end"].isoformat(),
        "filters": {k: (v.lower() if isinstance(v, str) else v) for k, v in req["filters"].items()},
    }
    return hashlib.sha256(json.dumps(basis, sort_keys=True).encode()).hexdigest()


_cache_table_ready = False


def _ensure_cache_table(db: Session) -> bool:
    global _cache_table_ready
    if _cache_table_ready:
        return True
    try:
        db.execute(
            text(
                """
                CREATE TABLE IF NOT EXISTS insights_cache (
                  cache_key TEXT PRIMARY KEY,
                  payload JSONB NOT NULL,
                  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
                """
            )
        )
        db.commit()
        _cache_table_ready = True
    except Exception as exc:  # e.g. no CREATE privilege: serve uncached rather than fail.
        db.rollback()
        logger.warning("insights_cache unavailable: %s", exc)
    return _cache_table_ready


def read_cache(db: Session, key: str) -> dict[str, Any] | None:
    if not _ensure_cache_table(db):
        return None
    try:
        row = db.execute(
            text(
                """
                SELECT payload FROM insights_cache
                WHERE cache_key = :k AND generated_at > NOW() - make_interval(secs => :ttl)
                """
            ),
            {"k": key, "ttl": CACHE_TTL_SECONDS},
        ).first()
    except Exception as exc:
        db.rollback()
        logger.warning("insights cache read failed: %s", exc)
        return None
    if not row:
        return None
    payload = row[0]
    if isinstance(payload, str):
        payload = json.loads(payload)
    return payload


def write_cache(db: Session, key: str, payload: dict[str, Any]) -> None:
    if not _ensure_cache_table(db):
        return
    try:
        db.execute(
            text(
                """
                INSERT INTO insights_cache (cache_key, payload, generated_at)
                VALUES (:k, CAST(:p AS jsonb), NOW())
                ON CONFLICT (cache_key) DO UPDATE SET payload = EXCLUDED.payload, generated_at = EXCLUDED.generated_at
                """
            ),
            {"k": key, "p": json.dumps(payload, default=str)},
        )
        db.execute(text("DELETE FROM insights_cache WHERE generated_at < NOW() - INTERVAL '7 days'"))
        db.commit()
    except Exception as exc:
        db.rollback()
        logger.warning("insights cache write failed: %s", exc)


def get_insights(db: Session, req: dict[str, Any], *, refresh: bool = False) -> dict[str, Any]:
    """Cached payload when fresh, else compute + store. `cached` says which."""
    key = cache_key(req)
    if not refresh:
        hit = read_cache(db, key)
        if hit is not None:
            hit["cached"] = True
            return hit
    payload = compute_insights(db, req)
    write_cache(db, key, payload)
    payload["cached"] = False
    return payload


# --------------------------------------------------------------------------------------------
# Computation
# --------------------------------------------------------------------------------------------
class _Ctx:
    def __init__(self, db: Session, req: dict[str, Any]):
        self.db = db
        self.req = req
        self.filters = req["filters"]
        self.loc = {f: v.lower() for f in LOC_FIELDS if (v := self.filters.get(f))}
        self.service_id = self.filters.get("service_id")
        start, end = req["start"], req["end"]
        pstart, pend = req["prev_start"], req["prev_end"]
        self.params: dict[str, Any] = {
            "start": start,
            "end": end,
            "pstart": pstart,
            "pend": pend,
            "cf": _ist_midnight(start),
            "ct": _ist_midnight(end + timedelta(days=1)),
            "pf": _ist_midnight(pstart),
            "pt": _ist_midnight(pend + timedelta(days=1)),
            "inactive_from": _ist_midnight(end - timedelta(days=89)),
        }
        for f, v in self.loc.items():
            self.params[f"loc_{f}"] = v
        if self.service_id:
            self.params["service_id"] = self.service_id

    # --- SQL fragments -------------------------------------------------------------------
    @staticmethod
    def cur(col: str) -> str:
        return f"({col} >= :cf AND {col} < :ct)"

    @staticmethod
    def prev(col: str) -> str:
        return f"({col} >= :pf AND {col} < :pt)"

    @staticmethod
    def span(col: str) -> str:
        return f"({col} >= :pf AND {col} < :ct)"

    def loc_conds(self, alias: str) -> str:
        return "".join(f" AND lower({alias}.{f}) = :loc_{f}" for f in self.loc)

    def cust_in(self, col: str) -> str:
        """AND <col> is a customer in the selected location ('' without location filters)."""
        if not self.loc:
            return ""
        return f" AND {col} IN (SELECT cl.user_id FROM ({CUST_LOC_SQL}) cl WHERE TRUE{self.loc_conds('cl')})"

    def pujari_in(self, col: str) -> str:
        if not self.loc:
            return ""
        return f" AND {col} IN (SELECT pl.user_id FROM ({PUJARI_LOC_SQL}) pl WHERE TRUE{self.loc_conds('pl')})"

    def person_in(self, col: str) -> str:
        """Customer OR pujari in the selected location (tickets, reports)."""
        if not self.loc:
            return ""
        return (
            f" AND ({col} IN (SELECT cl.user_id FROM ({CUST_LOC_SQL}) cl WHERE TRUE{self.loc_conds('cl')})"
            f" OR {col} IN (SELECT pl.user_id FROM ({PUJARI_LOC_SQL}) pl WHERE TRUE{self.loc_conds('pl')}))"
        )

    def svc(self, alias: str = "b") -> str:
        return f" AND {alias}.service_id = CAST(:service_id AS uuid)" if self.service_id else ""

    def bk(self, alias: str = "b") -> str:
        """Booking filters: customer location + service, never unfinished checkouts."""
        return f" AND {alias}.status <> 'awaiting_payment'{self.cust_in(f'{alias}.customer_id')}{self.svc(alias)}"

    # --- execution -----------------------------------------------------------------------
    def rows(self, sql: str) -> list[dict[str, Any]]:
        return [{k: _num(v) for k, v in dict(r).items()} for r in self.db.execute(text(sql), self.params).mappings().all()]

    def one(self, sql: str) -> dict[str, Any]:
        r = self.db.execute(text(sql), self.params).mappings().first()
        return {k: _num(v) for k, v in dict(r or {}).items()}

    def table_exists(self, name: str) -> bool:
        return bool(self.db.execute(text("SELECT to_regclass(:n) IS NOT NULL"), {"n": f"public.{name}"}).scalar())


def _bucket_unit(req: dict[str, Any]) -> str:
    days = (req["end"] - req["start"]).days + 1
    if req["range"] == "this_year" or days > 366:
        return "month"
    if days > 60:
        return "week"
    return "day"


def _bucket_start(d: date, unit: str) -> date:
    if unit == "month":
        return d.replace(day=1)
    if unit == "week":
        return d - timedelta(days=d.weekday())
    return d


def _buckets(start: date, end: date, unit: str) -> list[date]:
    out: list[date] = []
    d = _bucket_start(start, unit)
    while d <= end:
        out.append(d)
        if unit == "month":
            d = (d.replace(day=28) + timedelta(days=4)).replace(day=1)
        elif unit == "week":
            d += timedelta(days=7)
        else:
            d += timedelta(days=1)
    return out


def _bucket_label(d: date, unit: str) -> str:
    if unit == "month":
        return f"{d:%b %Y}"
    if unit == "week":
        return f"Week of {d.day} {d:%b}"
    return f"{d.day} {d:%b}"


def _series(ctx: _Ctx, table_sql: str, col: str, unit: str) -> dict[date, int]:
    sql = f"""
        SELECT date_trunc('{unit}', ({col} AT TIME ZONE 'Asia/Kolkata'))::date AS bucket, COUNT(*) AS n
        FROM {table_sql}
        GROUP BY 1
    """
    return {r["bucket"]: _i(r["n"]) for r in ctx.rows(sql)}


def compute_insights(db: Session, req: dict[str, Any]) -> dict[str, Any]:
    ctx = _Ctx(db, req)
    try:
        db.execute(text("SET LOCAL statement_timeout = '30s'"))
    except Exception:
        db.rollback()
    start, end = req["start"], req["end"]
    has_loc = bool(ctx.loc)

    # ---------------- bookings aggregate (current + previous in one pass) ----------------
    b = ctx.one(
        f"""
        SELECT
          COUNT(*) FILTER (WHERE {ctx.cur('b.created_at')}) AS bookings,
          COUNT(*) FILTER (WHERE {ctx.prev('b.created_at')}) AS bookings_prev,
          COUNT(*) FILTER (WHERE {ctx.cur('b.created_at')} AND b.status = 'completed') AS completed,
          COUNT(*) FILTER (WHERE {ctx.prev('b.created_at')} AND b.status = 'completed') AS completed_prev,
          COUNT(*) FILTER (WHERE {ctx.cur('b.created_at')} AND b.status = 'cancelled') AS cancelled,
          COUNT(*) FILTER (WHERE {ctx.prev('b.created_at')} AND b.status = 'cancelled') AS cancelled_prev,
          COUNT(*) FILTER (WHERE {ctx.cur('b.created_at')} AND {PAID}) AS paid_count,
          COUNT(*) FILTER (WHERE {ctx.prev('b.created_at')} AND {PAID}) AS paid_count_prev,
          COALESCE(SUM(b.total_paise) FILTER (WHERE {ctx.cur('b.created_at')} AND {PAID}), 0) AS gmv,
          COALESCE(SUM(b.total_paise) FILTER (WHERE {ctx.prev('b.created_at')} AND {PAID}), 0) AS gmv_prev,
          COALESCE(SUM(COALESCE(b.platform_fee_paise, 0) + COALESCE(b.customer_platform_fee_paise, 0))
                   FILTER (WHERE {ctx.cur('b.created_at')} AND {PAID}), 0) AS platform,
          COALESCE(SUM(COALESCE(b.platform_fee_paise, 0) + COALESCE(b.customer_platform_fee_paise, 0))
                   FILTER (WHERE {ctx.prev('b.created_at')} AND {PAID}), 0) AS platform_prev,
          COALESCE(SUM(b.gst_amount_paise) FILTER (WHERE {ctx.cur('b.created_at')} AND {PAID}), 0) AS gst,
          COALESCE(SUM(b.gst_amount_paise) FILTER (WHERE {ctx.prev('b.created_at')} AND {PAID}), 0) AS gst_prev,
          COUNT(DISTINCT b.customer_id) FILTER (WHERE {ctx.cur('b.created_at')} AND {LIVE}) AS active_customers,
          COUNT(DISTINCT b.customer_id) FILTER (WHERE {ctx.prev('b.created_at')} AND {LIVE}) AS active_customers_prev,
          COUNT(DISTINCT b.customer_id) FILTER (WHERE {ctx.cur('b.created_at')} AND {PAID}) AS paying_customers,
          COUNT(DISTINCT b.customer_id) FILTER (WHERE {ctx.prev('b.created_at')} AND {PAID}) AS paying_customers_prev,
          AVG(b.booking_date - (b.created_at AT TIME ZONE 'Asia/Kolkata')::date)
              FILTER (WHERE {ctx.cur('b.created_at')} AND {LIVE} AND b.booking_date IS NOT NULL) AS lead_days,
          AVG(b.booking_date - (b.created_at AT TIME ZONE 'Asia/Kolkata')::date)
              FILTER (WHERE {ctx.prev('b.created_at')} AND {LIVE} AND b.booking_date IS NOT NULL) AS lead_days_prev
        FROM bookings b
        WHERE {ctx.span('b.created_at')}{ctx.bk()}
        """
    )
    bookings, bookings_prev = _i(b.get("bookings")), _i(b.get("bookings_prev"))
    gmv, gmv_prev = _i(b.get("gmv")), _i(b.get("gmv_prev"))
    platform, platform_prev = _i(b.get("platform")), _i(b.get("platform_prev"))
    paid_count, paid_count_prev = _i(b.get("paid_count")), _i(b.get("paid_count_prev"))
    completed, completed_prev = _i(b.get("completed")), _i(b.get("completed_prev"))
    cancelled, cancelled_prev = _i(b.get("cancelled")), _i(b.get("cancelled_prev"))

    # ---------------- customers ----------------
    c = ctx.one(
        f"""
        SELECT
          COUNT(*) FILTER (WHERE u.created_at < :ct) AS total,
          COUNT(*) FILTER (WHERE u.created_at < :pt) AS total_prev,
          COUNT(*) FILTER (WHERE {ctx.cur('u.created_at')}) AS new,
          COUNT(*) FILTER (WHERE {ctx.prev('u.created_at')}) AS new_prev
        FROM users u
        WHERE u.role = 'customer' AND u.deleted_at IS NULL{ctx.cust_in('u.id')}
        """
    )
    total_customers, total_customers_prev = _i(c.get("total")), _i(c.get("total_prev"))
    new_customers, new_customers_prev = _i(c.get("new")), _i(c.get("new_prev"))

    def repeat_rate(window: str, upto: str) -> float:
        r = ctx.one(
            f"""
            WITH act AS (
              SELECT DISTINCT b.customer_id FROM bookings b
              WHERE {window} AND {LIVE}{ctx.bk()}
            ),
            life AS (
              SELECT b.customer_id, COUNT(*) AS n FROM bookings b
              WHERE b.created_at < {upto} AND {LIVE}{ctx.bk()}
                AND b.customer_id IN (SELECT customer_id FROM act)
              GROUP BY 1
            )
            SELECT COUNT(*) FILTER (WHERE n >= 2) AS repeaters, COUNT(*) AS active FROM life
            """
        )
        return _pct(_i(r.get("repeaters")), _i(r.get("active")))

    repeat_pct = repeat_rate(ctx.cur("b.created_at"), ":ct")
    repeat_pct_prev = repeat_rate(ctx.prev("b.created_at"), ":pt")

    inactive = _i(
        ctx.one(
            f"""
            SELECT COUNT(*) AS n FROM users u
            WHERE u.role = 'customer' AND u.deleted_at IS NULL AND u.created_at < :ct{ctx.cust_in('u.id')}
              AND NOT EXISTS (
                SELECT 1 FROM bookings b
                WHERE b.customer_id = u.id AND {LIVE} AND b.created_at >= :inactive_from AND b.created_at < :ct
              )
            """
        ).get("n")
    )
    avg_spend = round(gmv / b["paying_customers"]) if _i(b.get("paying_customers")) else 0
    avg_spend_prev = round(gmv_prev / b["paying_customers_prev"]) if _i(b.get("paying_customers_prev")) else 0

    top_customers = ctx.rows(
        f"""
        SELECT COALESCE(NULLIF(TRIM(u.name), ''), 'Customer') AS name,
               COALESCE(cl.city, '—') AS city,
               COUNT(b.id) AS bookings,
               COALESCE(SUM(b.total_paise) FILTER (WHERE {PAID}), 0) AS spend_paise
        FROM bookings b
        JOIN users u ON u.id = b.customer_id
        LEFT JOIN ({CUST_LOC_SQL}) cl ON cl.user_id = b.customer_id
        WHERE {ctx.cur('b.created_at')}{ctx.bk()}
        GROUP BY u.id, u.name, cl.city
        ORDER BY spend_paise DESC, bookings DESC
        LIMIT 10
        """
    )

    # ---------------- pujaris ----------------
    p = ctx.one(
        f"""
        SELECT
          COUNT(*) AS total,
          COUNT(*) FILTER (WHERE pp.verification_status = 'approved') AS approved,
          COUNT(*) FILTER (WHERE pp.verification_status = 'approved' AND u.created_at < :pt) AS approved_prev,
          COUNT(*) FILTER (WHERE COALESCE(pp.verification_status, 'pending') NOT IN ('approved', 'rejected')) AS pending,
          COUNT(*) FILTER (WHERE pp.verification_status = 'rejected') AS rejected,
          COUNT(*) FILTER (WHERE pp.verification_status = 'approved' AND COALESCE(pp.available, TRUE)
                           AND COALESCE(u.blocked, FALSE) = FALSE) AS available_now,
          COUNT(*) FILTER (WHERE {ctx.cur('u.created_at')}) AS new,
          COUNT(*) FILTER (WHERE {ctx.prev('u.created_at')}) AS new_prev
        FROM pujari_profiles pp
        JOIN users u ON u.id = pp.user_id
        WHERE {PUJARI_ROLES} AND u.deleted_at IS NULL AND u.created_at < :ct{ctx.pujari_in('pp.user_id')}
        """
    )
    approved, approved_prev = _i(p.get("approved")), _i(p.get("approved_prev"))

    pa = ctx.one(
        f"""
        SELECT COUNT(DISTINCT b.pujari_id) FILTER (WHERE {ctx.cur('b.created_at')}) AS active,
               COUNT(DISTINCT b.pujari_id) FILTER (WHERE {ctx.prev('b.created_at')}) AS active_prev
        FROM bookings b
        WHERE {ctx.span('b.created_at')} AND b.pujari_id IS NOT NULL AND {LIVE}{ctx.svc()}{ctx.pujari_in('b.pujari_id')}
        """
    )

    by_level = ctx.rows(
        f"""
        SELECT pp.approved_level AS level, COUNT(*) AS n
        FROM pujari_profiles pp JOIN users u ON u.id = pp.user_id
        WHERE {PUJARI_ROLES} AND u.deleted_at IS NULL AND pp.verification_status = 'approved'{ctx.pujari_in('pp.user_id')}
        GROUP BY 1 ORDER BY 1 NULLS LAST
        """
    )

    top_pujaris = ctx.rows(
        f"""
        SELECT COALESCE(NULLIF(TRIM(pp.full_name), ''), NULLIF(TRIM(u.name), ''), 'Pujari') AS name,
               COALESCE(NULLIF(TRIM(pp.city), ''), '—') AS city,
               COUNT(b.id) FILTER (WHERE b.status = 'completed') AS completed,
               rt.rating AS rating,
               COALESCE(SUM(COALESCE(b.pujari_payable_paise, 0)) FILTER (WHERE b.status = 'completed'), 0) AS earnings_paise
        FROM bookings b
        JOIN users u ON u.id = b.pujari_id
        JOIN pujari_profiles pp ON pp.user_id = u.id
        LEFT JOIN (
          SELECT r.to_user_id, ROUND(AVG(r.stars)::numeric, 1) AS rating
          FROM ratings r
          WHERE r.role_from = 'customer' AND COALESCE(r.skipped, FALSE) = FALSE AND r.stars > 0
            AND COALESCE(r.moderation_status, 'approved') = 'approved'
          GROUP BY r.to_user_id
        ) rt ON rt.to_user_id = u.id
        WHERE {ctx.cur('b.created_at')} AND {LIVE}{ctx.svc()}{ctx.pujari_in('b.pujari_id')}
        GROUP BY u.id, pp.full_name, u.name, pp.city, rt.rating
        ORDER BY completed DESC, earnings_paise DESC
        LIMIT 10
        """
    )

    # ---------------- bookings breakdowns ----------------
    by_status = ctx.rows(
        f"""
        SELECT b.status, COUNT(*) AS n FROM bookings b
        WHERE {ctx.cur('b.created_at')}{ctx.bk()}
        GROUP BY 1 ORDER BY 2 DESC
        """
    )
    by_mode = ctx.rows(
        f"""
        SELECT COALESCE(NULLIF(b.mode, ''), 'in_person') AS mode, COUNT(*) AS n,
               COALESCE(SUM(b.total_paise) FILTER (WHERE {PAID}), 0) AS gmv
        FROM bookings b
        WHERE {ctx.cur('b.created_at')}{ctx.bk()}
        GROUP BY 1 ORDER BY 2 DESC
        """
    )
    by_service = ctx.rows(
        f"""
        SELECT COALESCE(s.name, 'Unknown service') AS service,
               COUNT(b.id) AS bookings,
               COUNT(b.id) FILTER (WHERE b.status = 'completed') AS completed,
               COUNT(b.id) FILTER (WHERE b.status = 'cancelled') AS cancelled,
               COALESCE(SUM(b.total_paise) FILTER (WHERE {PAID}), 0) AS gmv_paise
        FROM bookings b
        LEFT JOIN services s ON s.id = b.service_id
        WHERE {ctx.cur('b.created_at')}{ctx.bk()}
        GROUP BY s.id, s.name
        ORDER BY bookings DESC, gmv_paise DESC
        LIMIT 10
        """
    )

    # ---------------- revenue ----------------
    if ctx.table_exists("refunds"):
        join = f" JOIN bookings b ON b.id = r.booking_id{ctx.bk()}" if (has_loc or ctx.service_id) else ""
        rf = ctx.one(
            f"""
            SELECT COALESCE(SUM(r.amount_paise) FILTER (WHERE {ctx.cur('COALESCE(r.processed_at, r.created_at)')}), 0) AS cur,
                   COALESCE(SUM(r.amount_paise) FILTER (WHERE {ctx.prev('COALESCE(r.processed_at, r.created_at)')}), 0) AS prev
            FROM refunds r{join}
            WHERE r.status = 'successful' AND {ctx.span('COALESCE(r.processed_at, r.created_at)')}
            """
        )
    else:
        rf = ctx.one(
            f"""
            SELECT COALESCE(SUM(COALESCE(b.refund_paise, 0)) FILTER (WHERE {ctx.cur('b.created_at')}), 0) AS cur,
                   COALESCE(SUM(COALESCE(b.refund_paise, 0)) FILTER (WHERE {ctx.prev('b.created_at')}), 0) AS prev
            FROM bookings b WHERE {ctx.span('b.created_at')}{ctx.bk()}
            """
        )
    methods = ctx.rows(
        f"""
        SELECT COALESCE(NULLIF(p.provider, ''), 'wallet') AS method, COUNT(*) AS n, COALESCE(SUM(p.amount_paise), 0) AS amount
        FROM payments p
        JOIN bookings b ON b.id = p.booking_id
        WHERE {ctx.cur('b.created_at')} AND {PAID} AND {PAYMENT_OK}{ctx.bk()}
        GROUP BY 1 ORDER BY 3 DESC
        """
    )
    settle = {"pending": 0, "settled": 0}
    if ctx.table_exists("settlements"):
        s = ctx.one(
            f"""
            SELECT COALESCE(SUM(s.settlement_amount_paise) FILTER (WHERE s.status IN ('pending', 'eligible', 'held')), 0) AS pending,
                   COALESCE(SUM(s.settlement_amount_paise) FILTER (WHERE s.status = 'settled'), 0) AS settled
            FROM settlements s
            JOIN bookings b ON b.id = s.booking_id
            WHERE {ctx.cur('b.created_at')}{ctx.bk()}
            """
        )
        settle = {"pending": _i(s.get("pending")), "settled": _i(s.get("settled"))}

    # ---------------- quality ----------------
    rating_join = f"JOIN bookings b ON b.id = r.booking_id{ctx.bk()}"
    rq = ctx.one(
        f"""
        SELECT ROUND(AVG(r.stars) FILTER (WHERE {ctx.cur('r.created_at')})::numeric, 2) AS avg,
               ROUND(AVG(r.stars) FILTER (WHERE {ctx.prev('r.created_at')})::numeric, 2) AS avg_prev,
               COUNT(*) FILTER (WHERE {ctx.cur('r.created_at')}) AS n
        FROM ratings r {rating_join}
        WHERE {ctx.span('r.created_at')} AND r.role_from = 'customer' AND COALESCE(r.skipped, FALSE) = FALSE
          AND r.stars BETWEEN 1 AND 5 AND COALESCE(r.moderation_status, 'approved') = 'approved'
        """
    )
    dist_rows = ctx.rows(
        f"""
        SELECT r.stars, COUNT(*) AS n
        FROM ratings r {rating_join}
        WHERE {ctx.cur('r.created_at')} AND r.role_from = 'customer' AND COALESCE(r.skipped, FALSE) = FALSE
          AND r.stars BETWEEN 1 AND 5 AND COALESCE(r.moderation_status, 'approved') = 'approved'
        GROUP BY 1
        """
    )
    dist = {_i(r["stars"]): _i(r["n"]) for r in dist_rows}
    tickets = {"opened": 0, "opened_prev": 0, "resolved": 0, "resolved_prev": 0}
    if ctx.table_exists("support_tickets"):
        resolved_at = "COALESCE(t.resolved_at, t.closed_at)"
        tickets = ctx.one(
            f"""
            SELECT COUNT(*) FILTER (WHERE {ctx.cur('t.created_at')}) AS opened,
                   COUNT(*) FILTER (WHERE {ctx.prev('t.created_at')}) AS opened_prev,
                   COUNT(*) FILTER (WHERE t.status IN ('resolved', 'closed') AND {ctx.cur(resolved_at)}) AS resolved,
                   COUNT(*) FILTER (WHERE t.status IN ('resolved', 'closed') AND {ctx.prev(resolved_at)}) AS resolved_prev
            FROM support_tickets t
            WHERE ({ctx.span('t.created_at')} OR {ctx.span(resolved_at)}){ctx.person_in('t.user_id')}
            """
        )
    reports_n = {"n": 0, "n_prev": 0}
    if ctx.table_exists("user_reports"):
        reports_n = ctx.one(
            f"""
            SELECT COUNT(*) FILTER (WHERE {ctx.cur('ur.created_at')}) AS n,
                   COUNT(*) FILTER (WHERE {ctx.prev('ur.created_at')}) AS n_prev
            FROM user_reports ur
            WHERE {ctx.span('ur.created_at')}{ctx.person_in('ur.reporter_id')}
            """
        )

    # ---------------- growth series ----------------
    unit = _bucket_unit(req)
    buckets = _buckets(start, end, unit)
    s_cust = _series(
        ctx,
        f"users u WHERE u.role = 'customer' AND u.deleted_at IS NULL AND {ctx.cur('u.created_at')}{ctx.cust_in('u.id')}",
        "u.created_at",
        unit,
    )
    s_puj = _series(
        ctx,
        f"pujari_profiles pp JOIN users u ON u.id = pp.user_id WHERE {PUJARI_ROLES} AND u.deleted_at IS NULL"
        f" AND {ctx.cur('u.created_at')}{ctx.pujari_in('pp.user_id')}",
        "u.created_at",
        unit,
    )
    s_book = _series(ctx, f"bookings b WHERE {ctx.cur('b.created_at')}{ctx.bk()}", "b.created_at", unit)
    growth_data = [
        {
            "label": _bucket_label(d, unit),
            "date": d.isoformat(),
            "new_customers": s_cust.get(d, 0),
            "new_pujaris": s_puj.get(d, 0),
            "bookings": s_book.get(d, 0),
        }
        for d in buckets
    ]

    # ---------------- geography ----------------
    def geo(level: str) -> list[dict[str, Any]]:
        cust = ctx.rows(
            f"""
            SELECT COALESCE(lower(cl.{level}), '') AS k, MIN(cl.{level}) AS name, MIN(cl.state) AS state, COUNT(*) AS n
            FROM ({CUST_LOC_SQL}) cl
            WHERE cl.deleted_at IS NULL AND cl.created_at < :ct{ctx.loc_conds('cl')}
            GROUP BY 1
            """
        )
        book = ctx.rows(
            f"""
            SELECT COALESCE(lower(cl.{level}), '') AS k, MIN(cl.{level}) AS name, MIN(cl.state) AS state,
                   COUNT(b.id) AS n, COALESCE(SUM(b.total_paise) FILTER (WHERE {PAID}), 0) AS gmv
            FROM bookings b
            JOIN ({CUST_LOC_SQL}) cl ON cl.user_id = b.customer_id
            WHERE {ctx.cur('b.created_at')} AND b.status <> 'awaiting_payment'{ctx.svc()}{ctx.loc_conds('cl')}
            GROUP BY 1
            """
        )
        puj = ctx.rows(
            f"""
            SELECT COALESCE(lower(pl.{level}), '') AS k, MIN(pl.{level}) AS name, MIN(pl.state) AS state,
                   COUNT(*) AS n,
                   COUNT(*) FILTER (WHERE COALESCE(pp.available, TRUE) AND COALESCE(u.blocked, FALSE) = FALSE) AS available
            FROM ({PUJARI_LOC_SQL}) pl
            JOIN pujari_profiles pp ON pp.user_id = pl.user_id
            JOIN users u ON u.id = pl.user_id
            WHERE pp.verification_status = 'approved' AND u.deleted_at IS NULL{ctx.loc_conds('pl')}
            GROUP BY 1
            """
        )
        merged: dict[str, dict[str, Any]] = {}

        def slot(r: dict[str, Any]) -> dict[str, Any]:
            k = r["k"] or ""
            m = merged.setdefault(
                k,
                {"name": None, "state": None, "customers": 0, "pujaris": 0, "available_pujaris": 0, "bookings": 0, "gmv_paise": 0},
            )
            m["name"] = m["name"] or r.get("name")
            m["state"] = m["state"] or r.get("state")
            return m

        for r in cust:
            slot(r)["customers"] = _i(r["n"])
        for r in book:
            m = slot(r)
            m["bookings"] = _i(r["n"])
            m["gmv_paise"] = _i(r["gmv"])
        for r in puj:
            m = slot(r)
            m["pujaris"] = _i(r["n"])
            m["available_pujaris"] = _i(r["available"])
        out = []
        for k, m in merged.items():
            m["name"] = m["name"] or "Not set"
            m["state"] = m["state"] or "—"
            m["_unset"] = k == ""
            out.append(m)
        out.sort(key=lambda m: (m["_unset"], -m["bookings"], -m["gmv_paise"], -m["customers"], -m["pujaris"], m["name"].lower()))
        return out

    cities = geo("city")
    states = geo("state")
    top_cities = [
        {"city": m["name"], "state": m["state"], "customers": m["customers"], "pujaris": m["pujaris"],
         "bookings": m["bookings"], "gmv_paise": m["gmv_paise"]}
        for m in cities[:15]
    ]
    top_states = [
        {"state": m["name"], "customers": m["customers"], "pujaris": m["pujaris"], "bookings": m["bookings"],
         "gmv_paise": m["gmv_paise"]}
        for m in states[:15]
    ]
    supply = []
    for m in cities:
        if m["_unset"] or not (m["customers"] or m["bookings"] or m["available_pujaris"]):
            continue
        ratio = round(m["bookings"] / m["available_pujaris"], 2) if m["available_pujaris"] else None
        supply.append(
            {"city": m["name"], "state": m["state"], "customers": m["customers"], "available_pujaris": m["available_pujaris"],
             "bookings": m["bookings"], "bookings_per_pujari": ratio}
        )
    # Demand without supply first, then the most stretched cities.
    supply.sort(key=lambda r: (r["bookings_per_pujari"] is not None, -(r["bookings_per_pujari"] or 0), -r["bookings"], -r["customers"]))
    supply = supply[:15]

    # ---------------- website (sample provider) ----------------
    web = website_visitor_stats(db, start, end)
    web_prev = website_visitor_stats(db, req["prev_start"], req["prev_end"])
    days = (end - start).days + 1
    web_buckets: dict[str, dict[str, int]] = {}
    for d in web["daily"]:
        bd = _bucket_start(date.fromisoformat(d["date"]), unit).isoformat()
        agg = web_buckets.setdefault(bd, {"visitors": 0, "page_views": 0})
        agg["visitors"] += d["visitors"]
        agg["page_views"] += d["page_views"]
    web_chart = [
        {"label": _bucket_label(bd, unit), "date": bd.isoformat(), **web_buckets.get(bd.isoformat(), {"visitors": 0, "page_views": 0})}
        for bd in buckets
    ]
    web_note = web.get("note") or ""
    if has_loc or ctx.service_id:
        web_note = (web_note + " " if web_note else "") + "Location and service filters do not apply to website numbers."

    # ---------------- assemble ----------------
    summary = [
        _metric("total_customers", "Total customers", total_customers, total_customers_prev),
        _metric("new_customers", "New customers", new_customers, new_customers_prev),
        _metric("total_pujaris", "Approved pujaris", approved, approved_prev),
        _metric("bookings", "Bookings", bookings, bookings_prev),
        _metric("gmv", "GMV", gmv, gmv_prev, "currency_paise"),
        _metric("platform_earnings", "Platform earnings", platform, platform_prev, "currency_paise"),
        _metric("completed_bookings", "Completed bookings", completed, completed_prev),
        _metric("website_visitors", "Website visitors", web["visitors"], web_prev["visitors"]),
    ]

    level_chart = [
        {"label": LEVEL_LABELS.get(_i(r["level"]), "Unassigned") if r["level"] is not None else "Unassigned", "pujaris": _i(r["n"])}
        for r in by_level
    ]
    method_total = sum(_i(m["amount"]) for m in methods)
    unrecorded = gmv - method_total
    method_chart = [{"label": _title(m["method"]), "amount_paise": _i(m["amount"]), "payments": _i(m["n"])} for m in methods]
    if unrecorded > 0:
        method_chart.append({"label": "No payment record", "amount_paise": unrecorded, "payments": 0})

    def money_col(key: str, label: str) -> dict[str, str]:
        return {"key": key, "label": label, "format": "currency_paise"}

    def col(key: str, label: str, fmt: str = "number") -> dict[str, str]:
        return {"key": key, "label": label, "format": fmt}

    loc_note = "Location filters use each customer's saved location; pujari counts use the pujari's own location."
    svc_note = "The service filter applies to bookings, revenue and ratings, not to sign-up counts."
    filter_note = " ".join(x for x in [loc_note if has_loc else "", svc_note if ctx.service_id else ""] if x) or None

    sections = [
        {
            "key": "growth",
            "title": "Growth",
            "description": f"New sign-ups and bookings per {unit}.",
            "note": filter_note,
            "metrics": [
                _metric("new_customers", "New customers", new_customers, new_customers_prev),
                _metric("new_pujaris", "New pujaris", _i(p.get("new")), _i(p.get("new_prev"))),
                _metric("bookings", "Bookings", bookings, bookings_prev),
                _metric("repeat_customers_pct", "Repeat customers", repeat_pct, repeat_pct_prev, "percent"),
            ],
            "charts": [
                {
                    "key": "growth_trend",
                    "title": f"Sign-ups and bookings per {unit}",
                    "type": "line",
                    "x_key": "label",
                    "series": [
                        {"key": "new_customers", "label": "New customers", "format": "number"},
                        {"key": "new_pujaris", "label": "New pujaris", "format": "number"},
                        {"key": "bookings", "label": "Bookings", "format": "number"},
                    ],
                    "data": growth_data,
                }
            ],
            "tables": [],
        },
        {
            "key": "geography",
            "title": "Geography",
            "description": "Where customers, pujaris and bookings are. Bookings are placed by the customer's location.",
            "note": loc_note,
            "metrics": [
                _metric("cities", "Cities with customers or pujaris", sum(1 for m in cities if not m["_unset"])),
                _metric("states", "States with customers or pujaris", sum(1 for m in states if not m["_unset"])),
            ],
            "charts": [],
            "tables": [
                {
                    "key": "top_cities",
                    "title": "Top cities",
                    "columns": [col("city", "City", "text"), col("state", "State", "text"), col("customers", "Customers"),
                                col("pujaris", "Pujaris"), col("bookings", "Bookings"), money_col("gmv_paise", "GMV")],
                    "rows": top_cities,
                },
                {
                    "key": "top_states",
                    "title": "Top states",
                    "columns": [col("state", "State", "text"), col("customers", "Customers"), col("pujaris", "Pujaris"),
                                col("bookings", "Bookings"), money_col("gmv_paise", "GMV")],
                    "rows": top_states,
                },
                {
                    "key": "supply_demand",
                    "title": "Supply vs demand by city",
                    "columns": [col("city", "City", "text"), col("state", "State", "text"), col("customers", "Customers"),
                                col("available_pujaris", "Available pujaris"), col("bookings", "Bookings"),
                                col("bookings_per_pujari", "Bookings per pujari")],
                    "rows": supply,
                },
            ],
        },
        {
            "key": "customers",
            "title": "Customers",
            "description": "Customer base, activity and spend.",
            "note": filter_note,
            "metrics": [
                _metric("total_customers", "Total customers", total_customers, total_customers_prev),
                _metric("active_customers", "Active (booked in period)", _i(b.get("active_customers")), _i(b.get("active_customers_prev"))),
                _metric("new_customers", "New customers", new_customers, new_customers_prev),
                _metric("repeat_rate", "Repeat rate", repeat_pct, repeat_pct_prev, "percent"),
                _metric("avg_spend", "Average spend per paying customer", avg_spend, avg_spend_prev, "currency_paise"),
                _metric("inactive_customers", "Inactive (no booking in 90 days)", inactive),
            ],
            "charts": [],
            "tables": [
                {
                    "key": "top_customers",
                    "title": "Top customers",
                    "columns": [col("name", "Customer", "text"), col("city", "City", "text"), col("bookings", "Bookings"),
                                money_col("spend_paise", "Spend")],
                    "rows": top_customers,
                }
            ],
        },
        {
            "key": "pujaris",
            "title": "Pujaris",
            "description": "Pujari supply, verification and performance.",
            "note": "Pujari counts use the pujari's own location." if has_loc else None,
            "metrics": [
                _metric("total_pujaris", "Total pujaris", _i(p.get("total"))),
                _metric("approved_pujaris", "Approved", approved, approved_prev),
                _metric("pending_pujaris", "Pending verification", _i(p.get("pending"))),
                _metric("rejected_pujaris", "Rejected", _i(p.get("rejected"))),
                _metric("active_pujaris", "Active in period", _i(pa.get("active")), _i(pa.get("active_prev"))),
                _metric("available_pujaris", "Available now", _i(p.get("available_now"))),
            ],
            "charts": [
                {
                    "key": "pujaris_by_level",
                    "title": "Approved pujaris by level",
                    "type": "bar",
                    "x_key": "label",
                    "series": [{"key": "pujaris", "label": "Pujaris", "format": "number"}],
                    "data": level_chart,
                }
            ],
            "tables": [
                {
                    "key": "top_pujaris",
                    "title": "Top pujaris",
                    "columns": [col("name", "Pujari", "text"), col("city", "City", "text"), col("completed", "Completed"),
                                col("rating", "Rating", "rating"), money_col("earnings_paise", "Earnings")],
                    "rows": top_pujaris,
                }
            ],
        },
        {
            "key": "bookings",
            "title": "Bookings",
            "description": "Booking volume by status, mode and service (unfinished online checkouts excluded).",
            "note": filter_note,
            "metrics": [
                _metric("bookings", "Bookings", bookings, bookings_prev),
                _metric("completed_bookings", "Completed", completed, completed_prev),
                _metric("cancellations", "Cancellations", cancelled, cancelled_prev),
                _metric("cancellation_rate", "Cancellation rate", _pct(cancelled, bookings), _pct(cancelled_prev, bookings_prev), "percent"),
                _metric("avg_lead_days", "Average lead time (days)", _f(b.get("lead_days"), 1) or 0, _f(b.get("lead_days_prev"), 1)),
            ],
            "charts": [
                {
                    "key": "bookings_by_status",
                    "title": "Bookings by status",
                    "type": "pie",
                    "x_key": "label",
                    "series": [{"key": "bookings", "label": "Bookings", "format": "number"}],
                    "data": [{"label": _title(r["status"]), "bookings": _i(r["n"])} for r in by_status],
                },
                {
                    "key": "bookings_by_mode",
                    "title": "Bookings by mode",
                    "type": "bar",
                    "x_key": "label",
                    "series": [{"key": "bookings", "label": "Bookings", "format": "number"}],
                    "data": [{"label": _title(r["mode"]), "bookings": _i(r["n"])} for r in by_mode],
                },
            ],
            "tables": [
                {
                    "key": "bookings_by_service",
                    "title": "Top services",
                    "columns": [col("service", "Service", "text"), col("bookings", "Bookings"), col("completed", "Completed"),
                                col("cancelled", "Cancelled"), money_col("gmv_paise", "GMV")],
                    "rows": by_service,
                }
            ],
        },
        {
            "key": "revenue",
            "title": "Revenue",
            "description": "Money collected on paid bookings created in the period.",
            "note": filter_note,
            "metrics": [
                _metric("gmv", "GMV", gmv, gmv_prev, "currency_paise"),
                _metric("platform_earnings", "Platform earnings", platform, platform_prev, "currency_paise"),
                _metric("gst_collected", "GST collected", _i(b.get("gst")), _i(b.get("gst_prev")), "currency_paise"),
                _metric("refunds", "Refunds", _i(rf.get("cur")), _i(rf.get("prev")), "currency_paise"),
                _metric(
                    "avg_booking_value", "Average booking value",
                    round(gmv / paid_count) if paid_count else 0,
                    round(gmv_prev / paid_count_prev) if paid_count_prev else 0,
                    "currency_paise",
                ),
                _metric("settlements_pending", "Settlements pending", settle["pending"], None, "currency_paise"),
                _metric("settlements_settled", "Settlements paid out", settle["settled"], None, "currency_paise"),
            ],
            "charts": [
                {
                    "key": "payment_methods",
                    "title": "Payment methods",
                    "type": "pie",
                    "x_key": "label",
                    "series": [{"key": "amount_paise", "label": "Amount", "format": "currency_paise"}],
                    "data": method_chart,
                }
            ],
            "tables": [],
        },
        {
            "key": "quality",
            "title": "Quality",
            "description": "Customer ratings, support tickets and user reports.",
            "note": filter_note,
            "metrics": [
                _metric("avg_rating", "Average rating", _f(rq.get("avg")), _f(rq.get("avg_prev")), "rating"),
                _metric("ratings_count", "Ratings received", _i(rq.get("n"))),
                _metric("tickets_opened", "Support tickets opened", _i(tickets.get("opened")), _i(tickets.get("opened_prev"))),
                _metric("tickets_resolved", "Support tickets resolved", _i(tickets.get("resolved")), _i(tickets.get("resolved_prev"))),
                _metric("user_reports", "User reports", _i(reports_n.get("n")), _i(reports_n.get("n_prev"))),
            ],
            "charts": [
                {
                    "key": "rating_distribution",
                    "title": "Rating distribution",
                    "type": "bar",
                    "x_key": "label",
                    "series": [{"key": "ratings", "label": "Ratings", "format": "number"}],
                    "data": [{"label": f"{n} star" + ("" if n == 1 else "s"), "ratings": dist.get(n, 0)} for n in range(1, 6)],
                }
            ],
            "tables": [],
        },
        {
            "key": "website",
            "title": "Website",
            "description": "Visitors and page views on the public website.",
            "note": web_note or None,
            "source": web.get("source", "sample"),
            "metrics": [
                _metric("website_visitors", "Visitors", web["visitors"], web_prev["visitors"]),
                _metric("page_views", "Page views", web["page_views"], web_prev["page_views"]),
                _metric("avg_visitors_per_day", "Average visitors per day", round(web["visitors"] / days, 1),
                        round(web_prev["visitors"] / days, 1)),
            ],
            "charts": [
                {
                    "key": "website_traffic",
                    "title": f"Visitors and page views per {unit}",
                    "type": "line",
                    "x_key": "label",
                    "series": [
                        {"key": "visitors", "label": "Visitors", "format": "number"},
                        {"key": "page_views", "label": "Page views", "format": "number"},
                    ],
                    "data": web_chart,
                }
            ],
            "tables": [
                {
                    "key": "top_sources",
                    "title": "Top sources",
                    "columns": [col("source", "Source", "text"), col("visitors", "Visitors"), col("share_pct", "Share", "percent")],
                    "rows": [{**s, "share_pct": _pct(s["visitors"], web["visitors"])} for s in web["top_sources"]],
                },
                {
                    "key": "top_pages",
                    "title": "Top pages",
                    "columns": [col("title", "Page", "text"), col("path", "Path", "text"), col("page_views", "Page views")],
                    "rows": web["top_pages"],
                },
            ],
        },
    ]

    range_name = _RANGE_NAMES.get(req["range"], "Custom range")
    return {
        "generated_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "cached": False,
        "cache_ttl_seconds": CACHE_TTL_SECONDS,
        "period": {
            "range": req["range"],
            "start": start.isoformat(),
            "end": end.isoformat(),
            "prev_start": req["prev_start"].isoformat(),
            "prev_end": req["prev_end"].isoformat(),
            "label": f"{range_name} ({_span_label(start, end)})",
        },
        "filters": {**{f: req["filters"].get(f) for f in LOC_FIELDS}, "service_id": req["filters"].get("service_id")},
        "summary": summary,
        "sections": sections,
    }


# --------------------------------------------------------------------------------------------
# Filter dropdown values
# --------------------------------------------------------------------------------------------
def filter_options(db: Session, filters: dict[str, Any]) -> dict[str, Any]:
    """Distinct non-empty location values from customer + pujari locations. Each level is narrowed by
    the levels above it (country → state → district → city → pincode)."""
    chosen = {f: v.lower() for f in LOC_FIELDS[:-1] if (v := _clean_str(filters.get(f)))}
    out: dict[str, Any] = {}
    plural = {"country": "countries", "state": "states", "district": "districts", "city": "cities", "pincode": "pincodes"}
    union = f"SELECT country, state, district, city, pincode FROM ({CUST_LOC_SQL} AND u.deleted_at IS NULL) c " \
            f"UNION ALL SELECT country, state, district, city, pincode FROM ({PUJARI_LOC_SQL}) p"
    for i, field in enumerate(LOC_FIELDS):
        above = [f for f in LOC_FIELDS[:i] if f in chosen]
        conds = "".join(f" AND lower(x.{f}) = :{f}" for f in above)
        rows = db.execute(
            text(
                f"""
                SELECT MIN(x.{field}) AS v FROM ({union}) x
                WHERE x.{field} IS NOT NULL{conds}
                GROUP BY lower(x.{field})
                ORDER BY lower(x.{field})
                """
            ),
            {f: chosen[f] for f in above},
        ).all()
        out[plural[field]] = [r[0] for r in rows]
    services = db.execute(
        text(
            """
            SELECT s.id::text AS id, s.name, COALESCE(s.active, TRUE) AS active
            FROM services s
            WHERE COALESCE(s.active, TRUE) OR EXISTS (SELECT 1 FROM bookings b WHERE b.service_id = s.id)
            ORDER BY lower(s.name)
            """
        )
    ).mappings().all()
    out["services"] = [{"id": r["id"], "name": r["name"], "active": bool(r["active"])} for r in services]
    return out
