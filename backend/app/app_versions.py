"""App update prompt: which app version is live in each store, and the minimum version users must have.

* Latest version is found automatically: the worker checks the stores every hour (refresh_live_versions).
  Only a version users can actually install counts: a released App Store version, a valid TestFlight build,
  or a Play release that is fully rolled out ("completed"). If a check fails, the last known version stays.
* Minimum version is set by an Admin; it can never be higher than the version that is live on that store,
  so nobody is sent to the store for an update that is not there yet.
* The apps call GET /app-version with their bundle id and platform; a soft banner shows when they are older
  than the latest version, a full-screen "update required" when they are older than the minimum.
"""
from __future__ import annotations

import json
import logging
import os
import re
import time
from datetime import datetime, timezone
from typing import Any

import httpx
from sqlalchemy.orm import Session

from app.config import settings
from app.platform_config import get_setting, set_setting

logger = logging.getLogger(__name__)

PLATFORMS = ("ios", "android")
LIVE_APPS = ("customer", "pujari", "admin")
QA_APPS = ("customer_qa", "pujari_qa", "admin_qa")

# ios_channel: where iPhone users get the app. android_track: the Play track users install from.
APPS: dict[str, dict[str, str]] = {
    "customer": {"label": "B-Seva", "bundle": "com.bseva.app", "apple_id": "6833407021",
                 "ios_channel": "app_store", "android_track": "production"},
    "pujari": {"label": "B-Seva Pujari", "bundle": "com.bseva.pujari", "apple_id": "6833407636",
               "ios_channel": "app_store", "android_track": "production"},
    "admin": {"label": "B-Seva Admin", "bundle": "com.bseva.admin", "apple_id": "6833407859",
              "ios_channel": "testflight", "android_track": "internal"},
    "customer_qa": {"label": "B-Seva QA", "bundle": "com.bseva.app.qa", "apple_id": "6841500910",
                    "ios_channel": "testflight", "android_track": "internal"},
    "pujari_qa": {"label": "B-Seva Pujari QA", "bundle": "com.bseva.pujari.qa", "apple_id": "6841501079",
                  "ios_channel": "testflight", "android_track": "internal"},
    "admin_qa": {"label": "B-Seva Admin QA", "bundle": "com.bseva.admin.qa", "apple_id": "6843774773",
                 "ios_channel": "testflight", "android_track": "internal"},
}
BY_BUNDLE = {v["bundle"]: k for k, v in APPS.items()}
TESTFLIGHT_STORE_URL = "https://apps.apple.com/app/testflight/id899247664"

CONFIG_KEY = "app_versions"        # {"customer:ios": {"min_version": "1.0.2", "enabled": true, "message": ""}}
LIVE_KEY = "app_versions_live"     # {"customer:ios": {"version": "1.0.3", "build": "7", "checked_at": ..., ...}}


# ---------------------------------------------------------------- helpers

def scope_apps() -> tuple[str, ...]:
    """The apps this server serves: production -> the live apps, qa -> the QA apps, elsewhere both."""
    scope = (os.environ.get("APP_VERSION_SCOPE") or "").strip().lower()
    if not scope:
        env = (settings.environment or "").strip().lower()
        scope = "live" if env == "production" else "qa" if env == "qa" else "all"
    if scope == "live":
        return LIVE_APPS
    if scope == "qa":
        return QA_APPS
    return LIVE_APPS + QA_APPS


def version_tuple(value: Any) -> tuple[int, ...] | None:
    """'1.0.3' -> (1, 0, 3). None for anything that is not a dotted version."""
    text_value = str(value or "")
    # Prefer a dotted version anywhere ("10 (1.0.3)" -> 1.0.3), else a bare number.
    m = re.search(r"\d+(?:\.\d+)+", text_value) or re.search(r"\d+", text_value)
    if not m:
        return None
    parts = [int(p) for p in m.group(0).split(".")]
    while len(parts) < 3:
        parts.append(0)
    return tuple(parts)


def compare_versions(a: Any, b: Any) -> int:
    """-1, 0 or 1 like a <=> b. Unknown versions compare as equal, so they never trigger a prompt."""
    ta, tb = version_tuple(a), version_tuple(b)
    if ta is None or tb is None:
        return 0
    return (ta > tb) - (ta < tb)


def clean_version(value: Any) -> str | None:
    t = version_tuple(value)
    return ".".join(str(p) for p in t) if t else None


def store_urls(app: str, platform: str) -> tuple[str, str | None]:
    """Where the Update button goes, and a fallback if that cannot open (TestFlight not installed)."""
    info = APPS[app]
    if platform == "android":
        return f"https://play.google.com/store/apps/details?id={info['bundle']}", None
    if info["ios_channel"] == "testflight":
        return f"itms-beta://beta.itunes.apple.com/v1/app/{info['apple_id']}", TESTFLIGHT_STORE_URL
    return f"https://apps.apple.com/app/id{info['apple_id']}", None


def _key(app: str, platform: str) -> str:
    return f"{app}:{platform}"


def _config(db: Session) -> dict:
    out = get_setting(db, CONFIG_KEY, {})
    return out if isinstance(out, dict) else {}


def _live(db: Session) -> dict:
    out = get_setting(db, LIVE_KEY, {})
    return out if isinstance(out, dict) else {}


# ---------------------------------------------------------------- what the apps and the admin page read

def public_info(db: Session, bundle_id: str, platform: str) -> dict:
    """The update rules for one installed app. Never fails: unknown apps simply get no prompt."""
    app = BY_BUNDLE.get((bundle_id or "").strip())
    platform = (platform or "").strip().lower()
    if not app or platform not in PLATFORMS:
        return {"app": None, "platform": platform, "enabled": False, "latest_version": None, "min_version": None}
    cfg = _config(db).get(_key(app, platform), {})
    live = _live(db).get(_key(app, platform), {})
    enabled = bool(cfg.get("enabled", True))
    url, fallback = store_urls(app, platform)
    return {
        "app": app,
        "platform": platform,
        "enabled": enabled,
        "latest_version": live.get("version") if enabled else None,
        "min_version": cfg.get("min_version") if enabled else None,
        "message": (cfg.get("message") or "").strip() or None,
        "store_url": url,
        "fallback_url": fallback,
        "checked_at": live.get("checked_at"),
    }


def admin_rows(db: Session) -> list[dict]:
    cfg, live = _config(db), _live(db)
    rows = []
    for app in scope_apps():
        for platform in PLATFORMS:
            k = _key(app, platform)
            c, l = cfg.get(k, {}), live.get(k, {})
            rows.append({
                "key": k, "app": app, "label": APPS[app]["label"], "bundle": APPS[app]["bundle"], "platform": platform,
                "source": _source_label(app, platform),
                "live_version": l.get("version"), "live_build": l.get("build"),
                "checked_at": l.get("checked_at"), "status": l.get("status"), "detail": l.get("detail"),
                "min_version": c.get("min_version"), "enabled": bool(c.get("enabled", True)),
                "message": c.get("message") or "",
                "store_url": store_urls(app, platform)[0],
            })
    return rows


def _source_label(app: str, platform: str) -> str:
    if platform == "android":
        return f"Google Play ({APPS[app]['android_track']} track)"
    return "TestFlight" if APPS[app]["ios_channel"] == "testflight" else "App Store"


def update_rule(db: Session, key: str, min_version: Any, enabled: bool, message: str | None, user_id: str) -> dict:
    """Save an Admin's minimum version / on-off / message. The minimum can't be above the live version."""
    app, _, platform = key.partition(":")
    if app not in scope_apps() or platform not in PLATFORMS:
        raise ValueError("Unknown app")
    minimum = None
    if min_version not in (None, ""):
        minimum = clean_version(min_version)
        if not minimum or not re.fullmatch(r"\s*\d+(\.\d+){0,3}\s*", str(min_version)):
            raise ValueError("Enter the minimum version like 1.0.3")
        live = _live(db).get(key, {}).get("version")
        if not live:
            raise ValueError("The live version on this store is not known yet, so a minimum can't be set. Use Check now first.")
        if compare_versions(minimum, live) > 0:
            raise ValueError(f"The minimum ({minimum}) can't be higher than the version live on the store ({live}).")
    cfg = _config(db)
    cfg[key] = {"min_version": minimum, "enabled": bool(enabled), "message": (message or "").strip()[:200]}
    set_setting(db, CONFIG_KEY, cfg, user_id)
    return cfg[key]


# ---------------------------------------------------------------- store checks

def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _env_secret(name: str) -> str:
    """A secret from NAME, or from the file named by NAME_FILE."""
    value = (os.environ.get(name) or "").strip()
    if value:
        return value.replace("\\n", "\n")
    path = (os.environ.get(f"{name}_FILE") or "").strip()
    if path and os.path.isfile(path):
        return open(path, encoding="utf-8").read().strip()
    return ""


def app_store_version(bundle: str) -> dict:
    """The version live on the App Store (India storefront), from Apple's public lookup."""
    res = httpx.get("https://itunes.apple.com/lookup", params={"bundleId": bundle, "country": "in", "t": int(time.time())},
                    timeout=20)
    res.raise_for_status()
    results = res.json().get("results") or []
    if not results:
        return {"status": "not_found", "detail": "Not live on the App Store yet"}
    return {"status": "ok", "version": clean_version(results[0].get("version"))}


def _asc_token() -> str | None:
    key_id, issuer, key = (os.environ.get("ASC_KEY_ID") or "").strip(), (os.environ.get("ASC_ISSUER_ID") or "").strip(), _env_secret("ASC_PRIVATE_KEY")
    if not (key_id and issuer and key):
        return None
    import jwt

    now = int(time.time())
    return jwt.encode({"iss": issuer, "iat": now, "exp": now + 900, "aud": "appstoreconnect-v1"}, key,
                      algorithm="ES256", headers={"kid": key_id, "typ": "JWT"})


def testflight_version(apple_id: str) -> dict:
    """The newest valid, unexpired TestFlight build (internal testers get every build)."""
    token = _asc_token()
    if not token:
        return {"status": "not_configured", "detail": "App Store Connect API key not set on this server"}
    res = httpx.get(
        "https://api.appstoreconnect.apple.com/v1/builds",
        params={"filter[app]": apple_id, "filter[processingState]": "VALID", "filter[expired]": "false",
                "sort": "-uploadedDate", "limit": "1", "include": "preReleaseVersion",
                "fields[builds]": "version,uploadedDate,preReleaseVersion", "fields[preReleaseVersions]": "version"},
        headers={"Authorization": f"Bearer {token}"}, timeout=30,
    )
    res.raise_for_status()
    body = res.json()
    builds = body.get("data") or []
    if not builds:
        return {"status": "not_found", "detail": "No TestFlight build yet"}
    included = {i["id"]: i for i in body.get("included") or [] if i.get("type") == "preReleaseVersions"}
    rel = (builds[0].get("relationships") or {}).get("preReleaseVersion", {}).get("data") or {}
    pre = included.get(rel.get("id")) or (next(iter(included.values())) if len(included) == 1 else {})
    version = (pre.get("attributes") or {}).get("version")
    return {"status": "ok", "version": clean_version(version), "build": str(builds[0]["attributes"].get("version") or "")}


def _play_service():
    info = _env_secret("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON")
    if not info:
        return None
    from google.oauth2 import service_account
    from googleapiclient.discovery import build

    creds = service_account.Credentials.from_service_account_info(
        json.loads(info), scopes=["https://www.googleapis.com/auth/androidpublisher"])
    return build("androidpublisher", "v3", credentials=creds, cache_discovery=False)


def play_versions(service, package: str, track: str) -> dict:
    """The newest fully rolled-out release on a Play track. A release still rolling out doesn't count yet."""
    edit = service.edits().insert(packageName=package, body={}).execute()
    try:
        data = service.edits().tracks().get(packageName=package, editId=edit["id"], track=track).execute()
    finally:
        try:
            service.edits().delete(packageName=package, editId=edit["id"]).execute()
        except Exception:
            pass
    best, rolling = None, None
    for rel in data.get("releases") or []:
        codes = [int(c) for c in rel.get("versionCodes") or []]
        if not codes:
            continue
        entry = {"version": clean_version(rel.get("name")), "build": str(max(codes))}
        if rel.get("status") == "completed":
            if best is None or int(entry["build"]) > int(best["build"]):
                best = entry
        elif rel.get("status") == "inProgress":
            rolling = {**entry, "fraction": rel.get("userFraction")}
    if not best:
        return {"status": "not_found", "detail": f"No completed release on the {track} track"}
    out = {"status": "ok", **best}
    if rolling and int(rolling["build"]) > int(best["build"]):
        pct = int(round(float(rolling.get("fraction") or 0) * 100))
        out["detail"] = f"{rolling['version']} is rolling out ({pct}%); counted once it reaches 100%"
    return out


def refresh_live_versions(db: Session) -> dict:
    """Check every store for this server's apps and save what is live. Errors keep the last known version."""
    live = _live(db)
    summary: dict[str, str] = {}
    play = None
    play_error = None
    try:
        play = _play_service()
    except Exception as exc:  # bad JSON or key
        play_error = f"Google Play key could not be used ({type(exc).__name__})"
    for app in scope_apps():
        info = APPS[app]
        for platform in PLATFORMS:
            k = _key(app, platform)
            prev = live.get(k, {})
            try:
                if platform == "ios":
                    found = app_store_version(info["bundle"]) if info["ios_channel"] == "app_store" else testflight_version(info["apple_id"])
                elif play is None:
                    found = {"status": "not_configured", "detail": play_error or "Google Play key not set on this server"}
                else:
                    found = play_versions(play, info["bundle"], info["android_track"])
            except Exception as exc:
                logger.warning("APP_VERSION_CHECK_FAILED app=%s platform=%s error=%s", app, platform, type(exc).__name__)
                found = {"status": "error", "detail": f"Store check failed ({type(exc).__name__})"}
            entry = {**prev, "checked_at": _now(), "status": found["status"], "detail": found.get("detail")}
            if found["status"] == "ok" and found.get("version"):
                entry["version"] = found["version"]
                entry["build"] = found.get("build")
            live[k] = entry
            summary[k] = f"{found['status']}:{entry.get('version') or '-'}"
    set_setting(db, LIVE_KEY, live, None)
    db.commit()
    return summary
