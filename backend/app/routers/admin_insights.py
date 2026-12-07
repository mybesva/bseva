"""Super Admin Insights: business stats (cached), filter options and a letterhead PDF report."""
from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.admin_insights import filter_options, get_insights, normalise_request
from app.db import get_db
from app.rbac import require_super_admin

logger = logging.getLogger("bseva.insights")

router = APIRouter(prefix="/admin", tags=["admin-insights"])


def _truthy(v: str | None) -> bool:
    return str(v or "").strip().lower() in ("1", "true", "yes", "on")


def _request(range_key, date_from, date_to, country, state, district, city, pincode, service_id):
    return normalise_request(
        range_key,
        date_from,
        date_to,
        {
            "country": country,
            "state": state,
            "district": district,
            "city": city,
            "pincode": pincode,
            "service_id": service_id,
        },
    )


@router.get("/insights")
def insights(
    range: str = Query("last_30_days"),
    date_from: str | None = Query(None, alias="from"),
    date_to: str | None = Query(None, alias="to"),
    country: str | None = None,
    state: str | None = None,
    district: str | None = None,
    city: str | None = None,
    pincode: str | None = None,
    service_id: str | None = None,
    refresh: str | None = None,
    user=Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    req = _request(range, date_from, date_to, country, state, district, city, pincode, service_id)
    return get_insights(db, req, refresh=_truthy(refresh))


@router.get("/insights/filters")
def insights_filters(
    country: str | None = None,
    state: str | None = None,
    district: str | None = None,
    city: str | None = None,
    user=Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    return filter_options(db, {"country": country, "state": state, "district": district, "city": city})


@router.get("/insights/report.pdf")
def insights_report_pdf(
    range: str = Query("last_30_days"),
    date_from: str | None = Query(None, alias="from"),
    date_to: str | None = Query(None, alias="to"),
    country: str | None = None,
    state: str | None = None,
    district: str | None = None,
    city: str | None = None,
    pincode: str | None = None,
    service_id: str | None = None,
    refresh: str | None = None,
    user=Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    from app.html_pdf import html_document_to_pdf
    from app.insights_pdf import render_insights_html, report_filename
    from app.invoice_docs import company_snapshot

    req = _request(range, date_from, date_to, country, state, district, city, pincode, service_id)
    payload = get_insights(db, req, refresh=_truthy(refresh))
    service_name = None
    if req["filters"].get("service_id"):
        service_name = db.execute(
            text("SELECT name FROM services WHERE id = CAST(:id AS uuid)"), {"id": req["filters"]["service_id"]}
        ).scalar()
    name = str(user.get("name") or "").strip()
    email = str(user.get("email") or "").strip()
    generated_by = f"{name} ({email})" if name and email else (name or email or "Super Admin")
    html_doc = render_insights_html(
        payload, company=company_snapshot(db), generated_by=generated_by, service_name=service_name
    )
    try:
        pdf = html_document_to_pdf(html_doc)
    except Exception as exc:
        logger.warning("Insights PDF export failed: %s", exc)
        raise HTTPException(503, "PDF export is not available on this server right now") from exc
    filename = report_filename(payload)
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store"},
    )
