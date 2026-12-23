"""Which app version each user has.

The apps report their version when a signed-in user opens them (POST /app-version/report). Admin sees how many
users are on each version, and the version of each customer and pujari. Apps released before this never report:
a phone that gets our notifications but has not reported counts as "not known".

Only the last ACTIVE_DAYS days count, so an uninstalled app or a replaced phone drops out by itself.
"""
from __future__ import annotations

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.app_versions import (
    APPS,
    BY_BUNDLE,
    PLATFORMS,
    _key,
    _live,
    clean_version,
    compare_versions,
    scope_apps,
    version_tuple,
)

ACTIVE_DAYS = 30
FILTERS = ("latest", "old", "unknown")
_RECENT = f"v.last_seen_at > NOW() - INTERVAL '{ACTIVE_DAYS} days'"
# A phone signed in to an app that has never reported a version.
_UNREPORTED_PHONE = f"""
    t.active AND t.platform IN ('ios', 'android') AND t.updated_at > NOW() - INTERVAL '{ACTIVE_DAYS} days'
    AND NOT EXISTS (SELECT 1 FROM user_app_versions v WHERE v.user_id = t.user_id AND v.platform = t.platform)
"""


def _reported_version(value: str) -> str | None:
    """Only a plausible version is stored: the lists compare the parts as numbers in SQL."""
    parts = version_tuple(value) or ()
    return clean_version(value) if 0 < len(parts) <= 4 and max(parts) < 1_000_000 else None


def _short(value: str | None, limit: int) -> str | None:
    return (str(value or "").strip()[:limit]) or None


def record(db: Session, user_id: str, *, bundle_id: str, platform: str, version: str, build: str | None,
           os_version: str | None) -> bool:
    """Save what the user's app reported. False (and nothing saved) for an app this server doesn't serve."""
    app = BY_BUNDLE.get((bundle_id or "").strip())
    platform = (platform or "").strip().lower()
    clean = _reported_version(version)
    if app not in scope_apps() or platform not in PLATFORMS or not clean:
        return False
    db.execute(
        text(
            """
            INSERT INTO user_app_versions (user_id, app, platform, version, build, os_version)
            VALUES (CAST(:uid AS uuid), :app, :platform, :version, :build, :os)
            ON CONFLICT (user_id, app, platform) DO UPDATE SET
              version = EXCLUDED.version, build = EXCLUDED.build, os_version = EXCLUDED.os_version,
              last_seen_at = NOW()
            """
        ),
        {"uid": user_id, "app": app, "platform": platform, "version": clean, "build": _short(build, 20),
         "os": _short(os_version, 20)},
    )
    return True


def latest_versions(db: Session) -> dict[str, str]:
    """The version users should have, per "app:platform": the one live in the store. When the store check has
    never worked on this server, the newest version any user has."""
    live = _live(db)
    out = {}
    for app in scope_apps():
        for platform in PLATFORMS:
            version = clean_version(live.get(_key(app, platform), {}).get("version"))
            if version:
                out[_key(app, platform)] = version
    for row in db.execute(text("SELECT DISTINCT app, platform, version FROM user_app_versions")).mappings().all():
        k = _key(row["app"], row["platform"])
        if clean_version(live.get(k, {}).get("version")):
            continue
        if k not in out or compare_versions(row["version"], out[k]) > 0:
            out[k] = row["version"]
    return out


def _user_versions(row, latest: dict[str, str]) -> dict:
    newest = latest.get(_key(row["app"], row["platform"]))
    return {
        "app": row["app"],
        "label": APPS.get(row["app"], {}).get("label") or row["app"],
        "platform": row["platform"],
        "version": row["version"],
        "build": row["build"],
        "os_version": row["os_version"],
        "last_seen_at": row["last_seen_at"].isoformat() if row["last_seen_at"] else None,
        "latest_version": newest,
        "outdated": bool(newest) and compare_versions(row["version"], newest) < 0,
    }


def attach_app_versions(db: Session, items: list[dict]) -> list[dict]:
    """Add app_versions (last opened first) and app_version_unknown to each user row, with the phones that are
    on an app too old to report (app_version_unknown_phones: platform and when it was last opened)."""
    ids = [str(i["id"]) for i in items if i.get("id")]
    for item in items:
        item["app_versions"] = []
        item["app_version_unknown"] = False
        item["app_version_unknown_phones"] = []
    if not ids:
        return items
    by_id = {str(i["id"]): i for i in items if i.get("id")}
    latest = latest_versions(db)
    rows = db.execute(
        text(
            "SELECT * FROM user_app_versions WHERE user_id = ANY(CAST(:ids AS uuid[])) ORDER BY last_seen_at DESC"
        ),
        {"ids": ids},
    ).mappings().all()
    for row in rows:
        by_id[str(row["user_id"])]["app_versions"].append(_user_versions(row, latest))
    unknown = db.execute(
        text(
            f"""SELECT t.user_id, t.platform, MAX(t.updated_at) AS opened_at FROM fcm_device_tokens t
                WHERE t.user_id = ANY(CAST(:ids AS uuid[])) AND {_UNREPORTED_PHONE}
                GROUP BY t.user_id, t.platform ORDER BY opened_at DESC"""
        ),
        {"ids": ids},
    ).all()
    for uid, platform, opened_at in unknown:
        item = by_id[str(uid)]
        item["app_version_unknown"] = True
        item["app_version_unknown_phones"].append(
            {"platform": platform, "last_opened_at": opened_at.isoformat() if opened_at else None}
        )
    return items


def filter_sql(db: Session, value: str | None, params: dict) -> str:
    """" AND ..." for a list of users `u`: on the latest version, on an old one on any phone, or not known."""
    value = (value or "").strip().lower()
    if value not in FILTERS:
        return ""
    if value == "unknown":
        return f" AND EXISTS (SELECT 1 FROM fcm_device_tokens t WHERE t.user_id = u.id AND {_UNREPORTED_PHONE})"
    older = []
    for i, (k, version) in enumerate(latest_versions(db).items()):
        app, platform = k.split(":")
        params.update({f"va{i}": app, f"vp{i}": platform, f"vv{i}": list(version_tuple(version) or ())})
        older.append(
            f"(v.app = :va{i} AND v.platform = :vp{i}"
            f" AND string_to_array(v.version, '.')::int[] < CAST(:vv{i} AS int[]))"
        )
    used = f"SELECT 1 FROM user_app_versions v WHERE v.user_id = u.id AND {_RECENT}"
    old = f"EXISTS ({used} AND ({' OR '.join(older) or 'FALSE'}))"
    return f" AND {old}" if value == "old" else f" AND EXISTS ({used}) AND NOT {old}"


def summary(db: Session) -> dict:
    """Users per version for every app and platform, newest version first."""
    latest = latest_versions(db)
    counts: dict[str, dict[str, int]] = {}
    for row in db.execute(
        text(
            f"""SELECT v.app, v.platform, v.version, COUNT(*) AS n FROM user_app_versions v
                WHERE {_RECENT} GROUP BY v.app, v.platform, v.version"""
        )
    ).mappings().all():
        counts.setdefault(_key(row["app"], row["platform"]), {})[row["version"]] = int(row["n"])
    kinds = {}
    for app in scope_apps():
        kinds.setdefault(app.removesuffix("_qa"), app)
    unknown: dict[str, int] = {}
    unknown_opened: dict[str, str] = {}
    for row in db.execute(
        text(
            f"""SELECT CASE WHEN u.role = 'customer' THEN 'customer'
                            WHEN u.role IN ('pujari', 'head_pujari') THEN 'pujari' ELSE 'admin' END AS kind,
                       t.platform, COUNT(DISTINCT t.user_id) AS n, MAX(t.updated_at) AS opened_at
                FROM fcm_device_tokens t JOIN users u ON u.id = t.user_id
                WHERE {_UNREPORTED_PHONE} GROUP BY 1, 2"""
        )
    ).mappings().all():
        if row["kind"] in kinds:
            k = _key(kinds[row["kind"]], row["platform"])
            unknown[k] = int(row["n"])
            if row["opened_at"]:
                unknown_opened[k] = row["opened_at"].isoformat()
    rows = []
    for app in scope_apps():
        for platform in PLATFORMS:
            k = _key(app, platform)
            newest = latest.get(k)
            versions = sorted(counts.get(k, {}).items(), key=lambda kv: version_tuple(kv[0]) or (), reverse=True)
            rows.append({
                "key": k, "app": app, "label": APPS[app]["label"], "platform": platform, "latest_version": newest,
                "total": sum(n for _, n in versions) + unknown.get(k, 0),
                "updated": sum(n for v, n in versions if newest and compare_versions(v, newest) >= 0),
                "unknown": unknown.get(k, 0),
                "unknown_last_opened_at": unknown_opened.get(k),
                "versions": [
                    {"version": v, "users": n, "outdated": bool(newest) and compare_versions(v, newest) < 0}
                    for v, n in versions
                ],
            })
    return {"days": ACTIVE_DAYS, "rows": rows}
