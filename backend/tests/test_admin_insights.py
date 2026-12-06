"""Super Admin Insights: access rules, website sample provider, cache keys, PDF letterhead and (with a local
database) the live endpoints and cache behaviour.

Database checks need a loopback PostgreSQL database that already has the B-Seva schema, for example:

    BSEVA_INSIGHTS_PG_URL=postgresql://$USER@localhost:5432/bseva_seva_qa python -m pytest tests/test_admin_insights.py

(BSEVA_TEST_PG_URL is used when BSEVA_INSIGHTS_PG_URL is not set.) Without one, or when the database has no
schema, those checks skip. They only read business tables and write rows to insights_cache.
"""
from __future__ import annotations

import os
from datetime import date, timedelta
from urllib.parse import urlsplit

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import admin_insights
from app.admin_insights import cache_key, normalise_request
from app.db import get_db
from app.deps import current_user
from app.insights_pdf import format_inr_paise, indian_group, render_insights_html, report_filename
from app.insights_website import SAMPLE_NOTE, daily_sample, website_visitor_stats
from app.main import app

SUPER = {"id": "00000000-0000-0000-0000-0000000000aa", "role": "super_admin", "name": "Test Owner", "email": "owner@example.org"}
ADMIN = {"id": "00000000-0000-0000-0000-0000000000bb", "role": "admin", "name": "Plain Admin", "email": "admin@example.org"}
ENDPOINTS = ("/api/v1/admin/insights", "/api/v1/admin/insights/filters", "/api/v1/admin/insights/report.pdf")
TOP_KEYS = {"generated_at", "cached", "cache_ttl_seconds", "period", "filters", "summary", "sections"}
SECTION_KEYS = ["growth", "geography", "customers", "pujaris", "bookings", "revenue", "quality", "website"]


def _no_db():
    yield None


@pytest.fixture
def client():
    yield TestClient(app)
    app.dependency_overrides.clear()


# --------------------------------------------------------------------------------------------
# Access
# --------------------------------------------------------------------------------------------
@pytest.mark.parametrize("path", ENDPOINTS)
def test_plain_admin_gets_403(client, path):
    app.dependency_overrides[current_user] = lambda: ADMIN
    app.dependency_overrides[get_db] = _no_db
    assert client.get(path).status_code == 403


@pytest.mark.parametrize("path", ENDPOINTS)
def test_signed_out_gets_401(client, path):
    app.dependency_overrides[get_db] = _no_db
    assert client.get(path).status_code == 401


@pytest.mark.parametrize("role", ["customer", "pujari", "head_pujari"])
def test_other_roles_get_403(client, role):
    app.dependency_overrides[current_user] = lambda: {"id": "x", "role": role}
    app.dependency_overrides[get_db] = _no_db
    assert client.get("/api/v1/admin/insights").status_code == 403


# --------------------------------------------------------------------------------------------
# Website sample provider
# --------------------------------------------------------------------------------------------
def test_website_sample_is_deterministic_and_low():
    start = date(2026, 1, 1)
    for i in range(400):
        d = start + timedelta(days=i)
        a, b = daily_sample(d), daily_sample(d)
        assert a == b
        assert 8 <= a["visitors"] <= 40
        assert 2 * a["visitors"] <= a["page_views"] <= 3 * a["visitors"]


def test_website_stats_totals_add_up():
    s = website_visitor_stats(None, date(2026, 11, 1), date(2026, 11, 30))
    assert s == website_visitor_stats(None, date(2026, 11, 1), date(2026, 11, 30))
    assert s["source"] == "sample" and s["note"] == SAMPLE_NOTE
    assert len(s["daily"]) == 30
    assert s["visitors"] == sum(d["visitors"] for d in s["daily"])
    assert sum(x["visitors"] for x in s["top_sources"]) == s["visitors"]
    assert sum(x["page_views"] for x in s["top_pages"]) == s["page_views"]
    assert [x["source"] for x in s["top_sources"]] == ["Google", "Direct", "WhatsApp", "Instagram"]


# --------------------------------------------------------------------------------------------
# Request normalisation + cache key
# --------------------------------------------------------------------------------------------
def test_cache_key_normalises_filters_and_rolls_over_daily():
    today = date(2026, 12, 6)
    a = normalise_request("last_30_days", None, None, {"city": " Bengaluru ", "state": "karnataka"}, today=today)
    b = normalise_request("LAST_30_DAYS", None, None, {"city": "bengaluru", "state": "KARNATAKA "}, today=today)
    c = normalise_request("last_30_days", None, None, {"city": "Mysuru"}, today=today)
    d = normalise_request("last_30_days", None, None, {"city": "Bengaluru", "state": "Karnataka"}, today=today + timedelta(days=1))
    assert cache_key(a) == cache_key(b)
    assert cache_key(a) != cache_key(c)
    assert cache_key(a) != cache_key(d)
    assert a["start"] == date(2026, 11, 7) and a["end"] == today
    assert a["prev_end"] == date(2026, 11, 6) and (a["prev_end"] - a["prev_start"]).days == 29


def test_bad_inputs_are_400():
    with pytest.raises(HTTPException) as e:
        normalise_request("last_30_days", None, None, {"service_id": "not-a-uuid"})
    assert e.value.status_code == 400
    with pytest.raises(HTTPException):
        normalise_request("custom", None, None, {})
    with pytest.raises(HTTPException):
        normalise_request("custom", "2010-01-01", "2026-01-01", {})


def test_unknown_range_falls_back_to_last_30_days():
    req = normalise_request("forever", None, None, {}, today=date(2026, 12, 6))
    assert req["range"] == "last_30_days"


def test_bucket_units():
    req = normalise_request("this_year", None, None, {}, today=date(2026, 12, 6))
    assert admin_insights._bucket_unit(req) == "month"
    assert admin_insights._bucket_unit(normalise_request("last_90_days", None, None, {})) == "week"
    assert admin_insights._bucket_unit(normalise_request("last_30_days", None, None, {})) == "day"
    assert admin_insights._buckets(date(2026, 1, 15), date(2026, 3, 2), "month") == [
        date(2026, 1, 1), date(2026, 2, 1), date(2026, 3, 1)
    ]


# --------------------------------------------------------------------------------------------
# PDF (letterhead)
# --------------------------------------------------------------------------------------------
def test_indian_number_formatting():
    assert indian_group(12345678) == "1,23,45,678"
    assert indian_group(999) == "999"
    assert format_inr_paise(123456700) == "₹12,34,567"
    assert format_inr_paise(1050) == "₹10.50"


def _sample_payload():
    m = {"key": "bookings", "label": "Bookings", "value": 12, "previous": 10, "change_pct": 20.0, "format": "number"}
    return {
        "generated_at": "2026-12-06T10:00:00Z",
        "cached": False,
        "cache_ttl_seconds": 900,
        "period": {"range": "last_30_days", "start": "2026-11-07", "end": "2026-12-06", "prev_start": "2026-10-08",
                   "prev_end": "2026-11-06", "label": "Last 30 days (7 Nov – 6 Dec 2026)"},
        "filters": {"country": None, "state": None, "district": None, "city": "Bengaluru", "pincode": None, "service_id": None},
        "summary": [m, {**m, "key": "gmv", "label": "GMV", "value": 1234500, "previous": 0, "change_pct": None,
                        "format": "currency_paise"}],
        "sections": [
            {"key": "website", "title": "Website", "description": "Visitors", "note": SAMPLE_NOTE, "source": "sample",
             "metrics": [m],
             "charts": [{"key": "c", "title": "Per day", "type": "line", "x_key": "label",
                         "series": [{"key": "visitors", "label": "Visitors", "format": "number"}],
                         "data": [{"label": "1 Dec", "visitors": 10}, {"label": "2 Dec", "visitors": 20}]},
                        {"key": "p", "title": "Pie", "type": "pie", "x_key": "label",
                         "series": [{"key": "n", "label": "N", "format": "number"}],
                         "data": [{"label": "A", "n": 3}, {"label": "B", "n": 1}]}],
             "tables": [{"key": "t", "title": "Top cities",
                         "columns": [{"key": "city", "label": "City", "format": "text"},
                                     {"key": "gmv", "label": "GMV", "format": "currency_paise"}],
                         "rows": [{"city": "Bengaluru", "gmv": 1234500}]}]},
        ],
    }


def test_report_html_uses_letterhead():
    html_doc = render_insights_html(_sample_payload(), company={"legal_name": "B-SEVA PRIVATE LIMITED"},
                                    generated_by="Test Owner (owner@example.org)")
    assert "bseva-doc-header-block" in html_doc and "bseva-doc-footer-block" in html_doc
    assert "bseva-doc-watermark" in html_doc
    assert "B-Seva Business Insights" in html_doc
    assert "₹12,345" in html_doc and SAMPLE_NOTE in html_doc
    assert "Test Owner (owner@example.org)" in html_doc and "Bengaluru" in html_doc
    assert report_filename(_sample_payload()) == "B-Seva-Insights-2026-11-07-to-2026-12-06.pdf"


def _pdf_or_skip(html_doc: str) -> bytes:
    from app.html_pdf import html_document_to_pdf

    try:
        return html_document_to_pdf(html_doc)
    except RuntimeError as exc:
        pytest.skip(f"No HTML-to-PDF engine on this machine: {exc}")


def test_report_pdf_renders():
    html_doc = render_insights_html(_sample_payload(), company={}, generated_by="Test Owner")
    pdf = _pdf_or_skip(html_doc)
    assert pdf.startswith(b"%PDF") and len(pdf) > 5000


# --------------------------------------------------------------------------------------------
# Live endpoints against a local database
# --------------------------------------------------------------------------------------------
PG_URL = (os.environ.get("BSEVA_INSIGHTS_PG_URL") or os.environ.get("BSEVA_TEST_PG_URL") or "").strip()


@pytest.fixture(scope="module")
def pg_session_factory():
    if not PG_URL:
        pytest.skip("BSEVA_INSIGHTS_PG_URL / BSEVA_TEST_PG_URL is not set")
    assert urlsplit(PG_URL).hostname in ("127.0.0.1", "localhost", "::1"), "refusing a non-loopback test server"
    from sqlalchemy import create_engine, text
    from sqlalchemy.orm import sessionmaker

    url = PG_URL.replace("postgresql://", "postgresql+psycopg://", 1) if PG_URL.startswith("postgresql://") else PG_URL
    engine = create_engine(url, pool_pre_ping=True)
    try:
        with engine.connect() as conn:
            has_schema = conn.execute(text("SELECT to_regclass('public.bookings') IS NOT NULL")).scalar()
    except Exception as exc:
        pytest.skip(f"test database not reachable: {exc}")
    if not has_schema:
        pytest.skip("test database has no B-Seva schema")
    admin_insights._cache_table_ready = False
    yield sessionmaker(bind=engine, autoflush=False, autocommit=False)
    engine.dispose()


@pytest.fixture
def super_client(pg_session_factory):
    def _db():
        db = pg_session_factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[current_user] = lambda: SUPER
    yield TestClient(app)
    app.dependency_overrides.clear()


def _check_metric(m):
    assert set(m) == {"key", "label", "value", "previous", "change_pct", "format"}
    assert m["format"] in ("number", "currency_paise", "percent", "rating")


def test_super_admin_gets_contract(super_client):
    r = super_client.get("/api/v1/admin/insights", params={"range": "last_90_days", "refresh": "1"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert TOP_KEYS <= set(body)
    assert body["cached"] is False and body["cache_ttl_seconds"] == 900
    assert set(body["period"]) == {"range", "start", "end", "prev_start", "prev_end", "label"}
    assert set(body["filters"]) == {"country", "state", "district", "city", "pincode", "service_id"}
    assert 6 <= len(body["summary"]) <= 8
    for m in body["summary"]:
        _check_metric(m)
    assert [s["key"] for s in body["sections"]] == SECTION_KEYS
    for s in body["sections"]:
        assert {"key", "title", "description", "note", "metrics", "charts", "tables"} <= set(s)
        for m in s["metrics"]:
            _check_metric(m)
        for c in s["charts"]:
            assert c["type"] in ("line", "bar", "pie") and c["x_key"] == "label"
            for row in c["data"]:
                assert "label" in row and all(ser["key"] in row for ser in c["series"])
        for t in s["tables"]:
            keys = [col["key"] for col in t["columns"]]
            for row in t["rows"]:
                assert set(keys) <= set(row)
    web = body["sections"][-1]
    assert web["source"] == "sample" and SAMPLE_NOTE in web["note"]


def test_cache_hit_and_forced_refresh(super_client, pg_session_factory):
    params = {"range": "last_7_days", "pincode": "000000-insights-test"}
    first = super_client.get("/api/v1/admin/insights", params={**params, "refresh": "1"}).json()
    assert first["cached"] is False
    second = super_client.get("/api/v1/admin/insights", params=params).json()
    assert second["cached"] is True and second["generated_at"] == first["generated_at"]
    assert second["filters"]["pincode"] == "000000-insights-test"
    third = super_client.get("/api/v1/admin/insights", params={**params, "refresh": "true"}).json()
    assert third["cached"] is False
    # Leave nothing behind.
    from sqlalchemy import text

    with pg_session_factory() as db:
        db.execute(text("DELETE FROM insights_cache WHERE cache_key = :k"),
                   {"k": cache_key(normalise_request("last_7_days", None, None, {"pincode": params["pincode"]}))})
        db.commit()


def test_location_filter_narrows_counts(super_client):
    everything = super_client.get("/api/v1/admin/insights", params={"refresh": "1"}).json()
    nowhere = super_client.get("/api/v1/admin/insights", params={"city": "No Such City 123", "refresh": "1"}).json()
    by_key = {m["key"]: m["value"] for m in nowhere["summary"]}
    assert by_key["total_customers"] == 0 and by_key["bookings"] == 0 and by_key["gmv"] == 0
    assert {m["key"]: m["value"] for m in everything["summary"]}["website_visitors"] == by_key["website_visitors"]


def test_filters_endpoint_shape(super_client):
    r = super_client.get("/api/v1/admin/insights/filters")
    assert r.status_code == 200, r.text
    body = r.json()
    assert set(body) == {"countries", "states", "districts", "cities", "pincodes", "services"}
    for k in ("countries", "states", "districts", "cities", "pincodes"):
        assert body[k] == sorted(body[k], key=str.lower)
        assert all(isinstance(v, str) and v.strip() == v and v for v in body[k])
    for s in body["services"]:
        assert {"id", "name"} <= set(s)
    narrowed = super_client.get("/api/v1/admin/insights/filters", params={"country": "No Such Country"}).json()
    assert narrowed["states"] == [] and narrowed["cities"] == [] and narrowed["countries"] == body["countries"]


def test_pdf_endpoint(super_client):
    from app.html_pdf import html_document_to_pdf

    try:
        html_document_to_pdf("<html><body>probe</body></html>")
    except RuntimeError as exc:
        pytest.skip(f"No HTML-to-PDF engine on this machine: {exc}")
    r = super_client.get("/api/v1/admin/insights/report.pdf", params={"range": "last_30_days"})
    assert r.status_code == 200, r.text[:500]
    assert r.headers["content-type"] == "application/pdf"
    assert r.content.startswith(b"%PDF")
    disp = r.headers["content-disposition"]
    assert disp.startswith("attachment;") and "B-Seva-Insights-" in disp and disp.endswith('.pdf"')
