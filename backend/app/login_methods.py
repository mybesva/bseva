"""Which channel sends verification codes to customers and pujaris: a main channel and an optional fallback, chosen
by the Super Admin with the MPIN and recorded in the security audit log.

    email    code to the email address                         default, available
    whatsapp code on WhatsApp from B-Seva's own number         shown, not available yet
    sms      code by SMS                                       shown, not available yet
    widget   code on WhatsApp through the MSG91 OTP widget     available once MSG91_OTP_WIDGET_TOKEN is set
             (sent from MSG91's "Verify" business number)

The channel is used for the registration code and for "sign in with a code". The Super Admin can also choose a
fallback channel (key "otp_fallback_channel", off by default): when a code doesn't arrive on the main channel, the
customer or pujari can ask for it on the fallback instead (WhatsApp first, email if it doesn't come, or the other
way round). Both channels then work at the same time; any other channel is refused. Password sign-in is always there
and is not a setting. Admins and Super Admins are never affected. If the widget is chosen but not configured,
email is used. The email code endpoints keep working whatever the choice, so released mobile apps (which only
know email codes) never break. Stored in platform_settings (key "otp_channel").

"Sign in with a code" is a separate Super Admin switch (key "login_code_enabled"), off by default: customers and
pujaris then sign in with their password only, and the sign-in code endpoints refuse. When it is on, sign-in codes
go by the channel above. Registration codes are not affected by this switch.
"""
from __future__ import annotations

import json
import logging

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

logger = logging.getLogger("bseva.login_methods")

SETTING_KEY = "otp_channel"
CHANNELS = {
    "email": "Email OTP",
    "whatsapp": "WhatsApp OTP",
    "sms": "SMS OTP",
    "widget": "WhatsApp via Verify widget (MSG91)",
}
SELECTABLE = ("email", "widget")  # WhatsApp and SMS stay disabled for now
DEFAULT = "email"


class OtpChannelError(ValueError):
    pass


def saved(db: Session) -> str:
    try:
        row = db.execute(text("SELECT value FROM platform_settings WHERE key = :k"), {"k": SETTING_KEY}).first()
    except SQLAlchemyError:
        db.rollback()
        logger.error("OTP_CHANNEL_UNAVAILABLE; using %s", DEFAULT)
        return DEFAULT
    value = row[0] if row else None
    return value if value in CHANNELS else DEFAULT


def available(channel: str) -> bool:
    if channel not in SELECTABLE:
        return False
    if channel == "widget":
        from app.msg91_otp import configured

        return configured()
    return True


def effective(db: Session) -> str:
    """The channel actually used right now (email when the saved one cannot deliver)."""
    channel = saved(db)
    return channel if available(channel) else DEFAULT


def _put(db: Session, key: str, value, actor: dict) -> None:
    db.execute(
        text(
            """
            INSERT INTO platform_settings (key, value, updated_by, updated_at)
            VALUES (:k, CAST(:v AS jsonb), CAST(:u AS uuid), NOW())
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
            """
        ),
        {"k": key, "v": json.dumps(value), "u": str(actor["id"])},
    )


def save(db: Session, channel: str, actor: dict, ip: str | None) -> str:
    """Choose the channel and audit it in the same transaction. The MPIN is checked by the caller first.

    If the new main channel was the fallback, the two swap places (the old main channel becomes the fallback)."""
    from app.sensitive_auth import log_event

    if channel not in CHANNELS:
        raise KeyError(channel)
    if channel not in SELECTABLE:
        raise OtpChannelError(f"{CHANNELS[channel]} isn't available yet")
    before = saved(db)
    if before == channel:
        return before
    _put(db, SETTING_KEY, channel, actor)
    reason = f"{CHANNELS[before]} -> {CHANNELS[channel]}"
    if saved_fallback(db) == channel:
        _put(db, FALLBACK_KEY, before, actor)
        reason += f"; fallback is now {CHANNELS[before]}"
    log_event(db, actor, "otp_channel_change", "success", reason=reason, ip=ip)
    db.commit()
    logger.warning("SECURITY_EVENT kind=otp_channel_change channel=%s actor=%s", channel, actor["id"])
    return channel


FALLBACK_KEY = "otp_fallback_channel"


def saved_fallback(db: Session) -> str | None:
    """The fallback channel the Super Admin chose, or None (no fallback, the default)."""
    try:
        row = db.execute(text("SELECT value FROM platform_settings WHERE key = :k"), {"k": FALLBACK_KEY}).first()
    except SQLAlchemyError:
        db.rollback()
        logger.error("OTP_FALLBACK_UNAVAILABLE; no fallback")
        return None
    value = row[0] if row else None
    return value if value in SELECTABLE else None


def fallback(db: Session) -> str | None:
    """The fallback actually offered right now: None when unset, the same as the main channel, or unable to deliver."""
    channel = saved_fallback(db)
    if not channel or channel == effective(db) or not available(channel):
        return None
    return channel


def allowed(db: Session, channel: str) -> bool:
    """Whether codes may be sent and checked on this channel now: the main channel or the fallback."""
    return channel == effective(db) or channel == fallback(db)


def save_fallback(db: Session, channel: str | None, actor: dict, ip: str | None) -> str | None:
    """Choose the fallback channel (None turns it off) and audit it. The MPIN is checked by the caller first."""
    from app.sensitive_auth import log_event

    if channel is not None:
        if channel not in CHANNELS:
            raise KeyError(channel)
        if channel not in SELECTABLE:
            raise OtpChannelError(f"{CHANNELS[channel]} isn't available yet")
        if channel == saved(db):
            raise OtpChannelError(f"{CHANNELS[channel]} is already the main channel. Choose a different fallback.")
    before = saved_fallback(db)
    if before == channel:
        return before
    _put(db, FALLBACK_KEY, channel or "none", actor)
    label = lambda c: CHANNELS[c] if c else "None"  # noqa: E731
    log_event(db, actor, "otp_fallback_change", "success", reason=f"Fallback: {label(before)} -> {label(channel)}", ip=ip)
    db.commit()
    logger.warning("SECURITY_EVENT kind=otp_fallback_change channel=%s actor=%s", channel, actor["id"])
    return channel


LOGIN_CODE_KEY = "login_code_enabled"


def login_code_enabled(db: Session) -> bool:
    """True when customers and pujaris may sign in with a code. Off unless the Super Admin turned it on."""
    try:
        row = db.execute(text("SELECT value FROM platform_settings WHERE key = :k"), {"k": LOGIN_CODE_KEY}).first()
    except SQLAlchemyError:
        db.rollback()
        logger.error("LOGIN_CODE_SETTING_UNAVAILABLE; code sign-in off")
        return False
    return bool(row and row[0] is True)


def save_login_code(db: Session, enabled: bool, actor: dict, ip: str | None) -> bool:
    """Turn code sign-in on or off and audit it in the same transaction. The MPIN is checked by the caller first."""
    from app.sensitive_auth import log_event

    before = login_code_enabled(db)
    if before == enabled:
        return before
    _put(db, LOGIN_CODE_KEY, bool(enabled), actor)
    label = lambda on: "On" if on else "Off"  # noqa: E731
    log_event(db, actor, "login_code_change", "success", reason=f"Sign in with a code: {label(before)} -> {label(enabled)}", ip=ip)
    db.commit()
    logger.warning("SECURITY_EVENT kind=login_code_change enabled=%s actor=%s", enabled, actor["id"])
    return bool(enabled)


def public_flags(db: Session) -> dict:
    """For /config/public: which channel the register and code sign-in screens should use, the fallback they may
    offer when a code doesn't arrive (null: none), and whether the sign-in screens offer a code at all."""
    return {"otp_channel": effective(db), "otp_fallback": fallback(db), "login_code": login_code_enabled(db)}
