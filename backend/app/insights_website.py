"""Website traffic for the Super Admin Insights dashboard.

This module is the single place website numbers come from. Today it returns SAMPLE data: small,
deterministic per date (seeded from the date, so refreshes never change history). To connect real
tracking (GA4, Umami, Plausible ...), replace the body of `website_visitor_stats` and set
`source` to "live"; the dashboard API and clients need no change.
"""
from __future__ import annotations

import hashlib
from datetime import date, timedelta
from typing import Any

SOURCE = "sample"
SAMPLE_NOTE = "Sample numbers — live website tracking is not connected yet."

_SOURCES = (("Google", 45), ("Direct", 25), ("WhatsApp", 18), ("Instagram", 12))
_PAGES = (
    ("/", "Home", 34),
    ("/services", "Puja services", 24),
    ("/book", "Book a puja", 16),
    ("/panchang", "Panchang", 14),
    ("/about", "About", 7),
    ("/contact", "Contact", 5),
)


def _seed(day: date, salt: str = "") -> int:
    return int(hashlib.sha256(f"bseva-web:{salt}:{day.isoformat()}".encode()).hexdigest()[:12], 16)


def daily_sample(day: date) -> dict[str, int]:
    """Visitors 8–40 and page views 2–3x visitors, the same every time for the same date."""
    visitors = 8 + _seed(day, "v") % 33
    ratio_tenths = 20 + _seed(day, "p") % 11  # 2.0x – 3.0x
    return {"visitors": visitors, "page_views": (visitors * ratio_tenths + 5) // 10}


def _split(total: int, weights: tuple[int, ...]) -> list[int]:
    """Split a total by weights so the parts always add back up to it."""
    wsum = sum(weights) or 1
    parts = [total * w // wsum for w in weights]
    parts[0] += total - sum(parts)
    return parts


def website_visitor_stats(db: Any, start: date, end: date) -> dict[str, Any]:
    """Website traffic between start and end (inclusive, IST dates).

    Returns {"source", "note", "daily": [{"date", "visitors", "page_views"}], "visitors", "page_views",
    "top_sources": [{"source", "visitors"}], "top_pages": [{"path", "title", "page_views"}]}.
    `db` is unused by the sample provider; a live provider may use it (settings, stored tokens).
    """
    if end < start:
        start, end = end, start
    daily: list[dict[str, Any]] = []
    day = start
    while day <= end:
        daily.append({"date": day.isoformat(), **daily_sample(day)})
        day += timedelta(days=1)
    visitors = sum(d["visitors"] for d in daily)
    page_views = sum(d["page_views"] for d in daily)
    sources = [
        {"source": name, "visitors": n}
        for (name, _), n in zip(_SOURCES, _split(visitors, tuple(w for _, w in _SOURCES)))
    ]
    pages = [
        {"path": path, "title": title, "page_views": n}
        for (path, title, _), n in zip(_PAGES, _split(page_views, tuple(w for _, _, w in _PAGES)))
    ]
    return {
        "source": SOURCE,
        "note": SAMPLE_NOTE if SOURCE == "sample" else None,
        "daily": daily,
        "visitors": visitors,
        "page_views": page_views,
        "top_sources": sources,
        "top_pages": pages,
    }
