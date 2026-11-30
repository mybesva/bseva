"""Which sign-in methods customers and pujaris may use. Four Super Admin switches, each change MPIN-confirmed.

    email_otp     code to the account email          default ON
    whatsapp_otp  code on WhatsApp (MSG91 widget)    default OFF
    sms_otp       code by SMS (MSG91 widget)         default OFF
    password      email or phone + password          default ON

Admins and Super Admins are never affected: they always sign in with their password (plus the Super Admin email
code). At least one switch stays on. WhatsApp and SMS are offered only while their MSG91 widget is configured,
whatever the switch says. Stored as one JSON object in platform_settings (key "login_methods"); a database that
cannot be read falls back to the defaults.
"""
from __future__ import annotations

import json
import logging

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

logger = logging.getLogger("bseva.login_methods")

SETTING_KEY = "login_methods"
METHODS = {
    "email_otp": "Email OTP",
    "whatsapp_otp": "WhatsApp OTP",
    "sms_otp": "SMS OTP",
    "password": "Password",
}
DEFAULTS = {"email_otp": True, "whatsapp_otp": False, "sms_otp": False, "password": True}
PHONE_CHANNELS = {"whatsapp_otp": "whatsapp", "sms_otp": "sms"}


class LoginMethodsError(ValueError):
    pass


def saved(db: Session) -> dict[str, bool]:
    """The Super Admin's saved switches (defaults for anything never saved)."""
    out = dict(DEFAULTS)
    try:
        row = db.execute(text("SELECT value FROM platform_settings WHERE key = :k"), {"k": SETTING_KEY}).first()
    except SQLAlchemyError:
        db.rollback()
        logger.error("LOGIN_METHODS_UNAVAILABLE; using defaults")
        return out
    value = row[0] if row else None
    if isinstance(value, dict):
        for key in METHODS:
            if isinstance(value.get(key), bool):
                out[key] = value[key]
    return out


def configured(method: str) -> bool:
    """Whether the deployment can deliver this method at all."""
    channel = PHONE_CHANNELS.get(method)
    if channel is None:
        return True
    from app.msg91_otp import channel_configured

    return channel_configured(channel)


def effective(db: Session) -> dict[str, bool]:
    """What customers and pujaris are actually offered right now. Never nothing: if every switched-on method is
    undeliverable (say only WhatsApp is on and its widget id was removed), password sign-in stays available."""
    out = {key: on and configured(key) for key, on in saved(db).items()}
    if not any(out.values()):
        out["password"] = True
    return out


def allowed(db: Session, method: str) -> bool:
    return bool(effective(db).get(method))


def save(db: Session, method: str, enabled: bool, actor: dict, ip: str | None) -> dict[str, bool]:
    """Set one switch and audit it in the same transaction. The MPIN is checked by the caller first."""
    from app.sensitive_auth import log_event

    if method not in METHODS:
        raise KeyError(method)
    current = saved(db)
    before = current[method]
    if before == bool(enabled):
        return current  # nothing changes, so nothing to save or audit
    current[method] = bool(enabled)
    if not any(current.values()):
        raise LoginMethodsError("Keep at least one sign-in method on")
    db.execute(
        text(
            """
            INSERT INTO platform_settings (key, value, updated_by, updated_at)
            VALUES (:k, CAST(:v AS jsonb), CAST(:u AS uuid), NOW())
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
            """
        ),
        {"k": SETTING_KEY, "v": json.dumps(current), "u": str(actor["id"])},
    )
    state = lambda on: "ON" if on else "OFF"  # noqa: E731
    log_event(db, actor, "login_method_change", "success", reason=f"{METHODS[method]}: {state(before)} -> {state(enabled)}", ip=ip)
    db.commit()
    logger.warning("SECURITY_EVENT kind=login_method_change method=%s enabled=%s actor=%s", method, bool(enabled), actor["id"])
    return saved(db)


def public_flags(db: Session) -> dict:
    """For /config/public: the sign-in methods the customer and pujari login pages should show."""
    return {"login_methods": effective(db)}
