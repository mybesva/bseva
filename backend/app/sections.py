"""News and Food can each be hidden or live, and only chosen Super Admins can open them in admin.

One owner account (settings.section_owner_email) decides both things, and every change needs a fresh code from the
owner's authenticator app. Everything starts hidden. Kept in platform_settings, which PUT /admin/config refuses to
change for these keys, so no other Super Admin can switch a section on or let themselves in.
"""
from __future__ import annotations

from fastapi import Depends, HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.platform_config import get_setting, set_setting

LABELS = {"news": "News", "food": "Food"}
PERMISSIONS = {"news": ("view_news", "manage_news"), "food": ("view_food", "manage_food")}
OWNER_PERMISSION = "manage_sections"
ALL_PERMISSIONS = frozenset(p for keys in PERMISSIONS.values() for p in keys) | {OWNER_PERMISSION}
LOCKED_SETTINGS = frozenset(f"{key}_{what}" for key in LABELS for what in ("live", "admins"))


def is_owner(user: dict) -> bool:
    owner = settings.section_owner_email.strip().lower()
    return bool(owner) and user.get("role") == "super_admin" and str(user.get("email") or "").strip().lower() == owner


def _admins(db: Session, key: str) -> list[str]:
    value = get_setting(db, f"{key}_admins", [])
    return [str(v) for v in value] if isinstance(value, list) else []


def permissions_of(db: Session, user: dict) -> list[str]:
    """What this Super Admin may do with News and Food. Ordinary admins never get any of it."""
    if user.get("role") != "super_admin":
        return []
    if is_owner(user):
        return [p for keys in PERMISSIONS.values() for p in keys] + [OWNER_PERMISSION]
    return [p for key, keys in PERMISSIONS.items() if str(user["id"]) in _admins(db, key) for p in keys]


def is_live(db: Session, key: str) -> bool:
    return get_setting(db, f"{key}_live", False) is True


def ensure_live(db: Session, key: str) -> None:
    if not is_live(db, key):
        raise HTTPException(404, f"{LABELS[key]} is not available right now")


def require_live(key: str):
    def inner(db: Session = Depends(get_db)) -> None:
        ensure_live(db, key)

    return inner


def _super_admins(db: Session) -> list[dict]:
    return [dict(r) for r in db.execute(text(
        """SELECT id, name, email, role FROM users
           WHERE role = 'super_admin' AND NOT COALESCE(blocked, FALSE) AND COALESCE(account_state, 'active') = 'active'
           ORDER BY name, id"""
    )).mappings()]


def overview(db: Session, user: dict) -> dict:
    from app import totp

    lists = {key: _admins(db, key) for key in LABELS}
    return {
        "sections": [{"key": key, "label": label, "live": is_live(db, key)} for key, label in LABELS.items()],
        "admins": [
            {"id": str(a["id"]), "name": a["name"], "email": a["email"], "is_owner": is_owner(a),
             "sections": [key for key in LABELS if is_owner(a) or str(a["id"]) in lists[key]]}
            for a in _super_admins(db)
        ],
        "authenticator_ready": totp.is_enabled(user),
        "food_commission_set": get_setting(db, "food_commission_percent") is not None,
    }


def _check_code(db: Session, user: dict, code: str, ip: str) -> None:
    """A fresh authenticator code. Wrong ones count with wrong sign-in codes, so guessing here is no easier."""
    from app import rate_limit, totp
    from app.i18n import coded_http
    from app.sensitive_auth import log_failure

    if not totp.is_enabled(user):
        raise HTTPException(400, "Set up your authenticator app first: sign out, then sign in again")
    too_many = coded_http(429, "OTP_ATTEMPTS_EXCEEDED", "Too many incorrect codes. Please wait 15 minutes and try again.")
    if rate_limit.is_blocked(db, rate_limit.TOTP_FAIL_USER, str(user["id"])):
        raise too_many
    if not totp.claim_code(db, user, code):
        log_failure(db, user, "section_access", "wrong_totp", ip=ip)
        count = rate_limit.record(db, rate_limit.TOTP_FAIL_USER, str(user["id"]))
        db.commit()
        if count >= rate_limit.TOTP_FAIL_USER[1]:
            raise too_many
        # 400, not 401: a wrong code here must not sign the owner out.
        raise HTTPException(400, "Wrong or already used code. Wait for the next code in your app and try again")
    rate_limit.reset(db, rate_limit.TOTP_FAIL_USER, str(user["id"]))


def save(db: Session, user: dict, *, live: dict[str, bool], admins: dict[str, list[str]], code: str, ip: str) -> dict:
    """Replace both switches and both lists. Commits."""
    from app.audit import write_audit
    from app.sensitive_auth import log_event

    people = {str(a["id"]): a for a in _super_admins(db)}
    for ids in admins.values():
        if any(i not in people for i in ids):
            raise HTTPException(400, "Access can only be given to an active Super Admin. Refresh the page and try again")
    # Also locks the owner's row until the commit, so two saves cannot mix.
    _check_code(db, user, code, ip)
    changes = []
    for key in LABELS:
        wanted = sorted({i for i in admins[key] if not is_owner(people[i])})
        if live[key] != is_live(db, key):
            set_setting(db, f"{key}_live", live[key], str(user["id"]))
            changes.append(f"{key} {'live' if live[key] else 'hidden'}")
        before = set(_admins(db, key))
        if wanted != sorted(before):
            set_setting(db, f"{key}_admins", wanted, str(user["id"]))
            changes += [f"{key} access given to {i}" for i in wanted if i not in before]
            changes += [f"{key} access removed from {i}" for i in sorted(before) if i not in wanted]
    for change in changes:
        write_audit(db, str(user["id"]), f"section_access:{change}", "platform_settings", "sections")
    log_event(db, user, "section_access", "success", reason="; ".join(changes)[:500] or "no change", ip=ip)
    db.commit()
    if any(c.startswith("news ") for c in changes):
        from app.news import clear_cache

        clear_cache()
    return overview(db, user)
