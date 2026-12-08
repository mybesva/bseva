"""Trusted devices for Face ID / fingerprint sign-in and confirmations. Backend only for now: no app uses it yet.

How it works
  1. Enrol (signed in): POST /auth/devices. Needs a fresh sign-in (token under 15 minutes old) or the password,
     and for a Super Admin a session that passed the emailed code. Returns device_id + device_secret, shown once.
     The app keeps the secret in secure storage that only opens with Face ID / fingerprint.
  2. Sign in with the device: POST /auth/devices/login {device_id, device_secret} -> a normal sign-in token.
  3. Confirm a sensitive action: POST /auth/devices/confirm -> a 5-minute confirmation token; endpoints can later
     accept it (verify_device_confirmation) in place of typing the MPIN.

Safety
  - Only a SHA-256 hash of the secret is stored, compared in constant time.
  - The secret is replaced every time it is used (login and confirm return a new one to save).
  - 5 wrong secrets for a device remove it; failures are also rate-limited per IP.
  - Devices enrolled before "sign out everywhere" / a password change (users.sessions_revoked_at) stop working.
  - Blocked or deleted accounts can't sign in with a device.
  - At most MAX_DEVICES active devices per person; enrolling another removes the oldest.
"""
from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone

import jwt
from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.config import settings

MAX_DEVICES = 5
MAX_FAILED_ATTEMPTS = 5
FRESH_SIGN_IN_MINUTES = 15
CONFIRM_MINUTES = 5
CONFIRM_AUDIENCE = "bseva-device-confirm"
DEVICE_LOGIN_FAIL_IP = ("device_login_fail_ip", 20, 15 * 60)
PLATFORMS = ("ios", "android", "other")

DEVICE_REFUSED = "This device can't sign you in any more. Please sign in with your password."


def _hash(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def _new_secret() -> str:
    return secrets.token_urlsafe(32)


def _refused() -> HTTPException:
    return HTTPException(status.HTTP_401_UNAUTHORIZED, {"code": "DEVICE_REFUSED", "message": DEVICE_REFUSED})


def _audit(db: Session, actor: dict, action: str, status_: str, *, reference: str | None, reason: str | None, ip: str | None):
    from app.sensitive_auth import log_event

    log_event(db, actor, action, status_, reference=reference, reason=reason, ip=ip)


def enroll(
    db: Session,
    user: dict,
    token_payload: dict,
    *,
    password: str | None,
    device_name: str | None,
    platform: str | None,
    ip: str | None,
) -> dict:
    """Trust this phone for Face ID / fingerprint. Returns the device id and its secret (shown once)."""
    from app.security import verify_password

    issued = token_payload.get("iat")
    fresh = issued is not None and (
        datetime.now(timezone.utc) - datetime.fromtimestamp(int(issued), timezone.utc)
    ) <= timedelta(minutes=FRESH_SIGN_IN_MINUTES)
    if not fresh:
        if not password or not verify_password(password, user.get("password_hash") or ""):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN,
                {"code": "REAUTH_REQUIRED", "message": "Enter your password to turn on Face ID / fingerprint for this device."},
            )
    mfa = bool(token_payload.get("mfa"))
    if user.get("role") == "super_admin" and not mfa:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Sign in with your one-time code before trusting this device.")
    secret = _new_secret()
    row = db.execute(
        text(
            """
            INSERT INTO trusted_devices (user_id, device_name, platform, secret_hash, enrolled_with_mfa)
            VALUES (CAST(:u AS uuid), :n, :p, :h, :mfa)
            RETURNING id, created_at
            """
        ),
        {
            "u": str(user["id"]),
            "n": (device_name or "").strip()[:80] or None,
            "p": platform if platform in PLATFORMS else "other",
            "h": _hash(secret),
            "mfa": mfa,
        },
    ).mappings().one()
    # Keep the newest MAX_DEVICES; older ones stop working.
    db.execute(
        text(
            """
            UPDATE trusted_devices SET revoked_at = NOW(), revoked_reason = 'replaced_by_newer_device'
            WHERE user_id = CAST(:u AS uuid) AND revoked_at IS NULL AND id NOT IN (
              SELECT id FROM trusted_devices WHERE user_id = CAST(:u AS uuid) AND revoked_at IS NULL
              ORDER BY created_at DESC LIMIT :keep
            )
            """
        ),
        {"u": str(user["id"]), "keep": MAX_DEVICES},
    )
    _audit(db, user, "trusted_device_enroll", "success", reference=str(row["id"]), reason=device_name, ip=ip)
    db.commit()
    return {"device_id": str(row["id"]), "device_secret": secret, "created_at": row["created_at"]}


def _check_secret(db: Session, device_id: str, secret: str, *, user_id: str | None = None) -> dict:
    """The active device whose secret matches, or a refusal (counting the failure). Never says which part was wrong."""
    try:
        row = db.execute(
            text("SELECT * FROM trusted_devices WHERE id = CAST(:id AS uuid) AND revoked_at IS NULL"),
            {"id": str(device_id)},
        ).mappings().first()
    except Exception:
        db.rollback()
        row = None
    if not row or (user_id is not None and str(row["user_id"]) != str(user_id)):
        raise _refused()
    if not hmac.compare_digest(str(row["secret_hash"]), _hash(secret or "")):
        attempts = int(row["failed_attempts"] or 0) + 1
        db.execute(
            text(
                """
                UPDATE trusted_devices SET failed_attempts = :a,
                  revoked_at = CASE WHEN :a >= :max THEN NOW() ELSE revoked_at END,
                  revoked_reason = CASE WHEN :a >= :max THEN 'too_many_wrong_secrets' ELSE revoked_reason END
                WHERE id = CAST(:id AS uuid)
                """
            ),
            {"a": attempts, "max": MAX_FAILED_ATTEMPTS, "id": str(row["id"])},
        )
        db.commit()
        raise _refused()
    return dict(row)


def _rotate(db: Session, device_id: str) -> str:
    secret = _new_secret()
    db.execute(
        text(
            """
            UPDATE trusted_devices SET secret_hash = :h, failed_attempts = 0, last_used_at = NOW()
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"h": _hash(secret), "id": str(device_id)},
    )
    return secret


def _revoke(db: Session, device_id: str, reason: str) -> None:
    db.execute(
        text(
            """
            UPDATE trusted_devices SET revoked_at = COALESCE(revoked_at, NOW()), revoked_reason = COALESCE(revoked_reason, :r)
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"r": reason, "id": str(device_id)},
    )


def login(db: Session, device_id: str, secret: str, *, ip: str) -> dict:
    """Sign in with a trusted device (after Face ID / fingerprint on the phone). Returns a sign-in token, the user
    and the device's new secret to save."""
    from app import rate_limit
    from app.deps import ACCOUNT_BLOCKED, account_state_error
    from app.security import create_access_token

    if rate_limit.is_blocked(db, DEVICE_LOGIN_FAIL_IP, ip):
        raise rate_limit.too_many()
    try:
        device = _check_secret(db, device_id, secret)
    except HTTPException:
        rate_limit.record(db, DEVICE_LOGIN_FAIL_IP, ip)
        db.commit()
        raise
    user = db.execute(
        text("SELECT * FROM users WHERE id = CAST(:id AS uuid)"), {"id": str(device["user_id"])}
    ).mappings().first()
    if not user:
        _revoke(db, device["id"], "account_missing")
        db.commit()
        raise _refused()
    user = dict(user)
    if user["blocked"]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, ACCOUNT_BLOCKED)
    state_error = account_state_error(user)
    if state_error:
        raise state_error
    revoked_at = user.get("sessions_revoked_at")
    if revoked_at and device["created_at"] < revoked_at:
        # Enrolled before "sign out everywhere" or a password change: this device must be trusted again.
        _revoke(db, device["id"], "signed_out_everywhere")
        db.commit()
        raise _refused()
    mfa = user["role"] == "super_admin" and bool(device["enrolled_with_mfa"])
    if user["role"] == "super_admin" and not mfa:
        raise _refused()
    new_secret = _rotate(db, device["id"])
    _audit(db, user, "trusted_device_login", "success", reference=str(device["id"]), reason=None, ip=ip)
    db.commit()
    token = create_access_token(str(user["id"]), user["role"], user.get("password_hash"), mfa=mfa)
    return {"access_token": token, "user": user, "device_secret": new_secret}


def confirm(db: Session, user: dict, device_id: str, secret: str, *, ip: str | None) -> dict:
    """A 5-minute confirmation that the signed-in person just passed Face ID / fingerprint on their trusted
    device, for endpoints that may later accept it in place of the MPIN. Returns it with the device's new secret."""
    device = _check_secret(db, device_id, secret, user_id=str(user["id"]))
    new_secret = _rotate(db, device["id"])
    _audit(db, user, "trusted_device_confirm", "success", reference=str(device["id"]), reason=None, ip=ip)
    db.commit()
    exp = datetime.now(timezone.utc) + timedelta(minutes=CONFIRM_MINUTES)
    token = jwt.encode(
        {"aud": CONFIRM_AUDIENCE, "sub": str(user["id"]), "did": str(device["id"]), "exp": exp},
        settings.jwt_secret,
        algorithm=settings.jwt_algorithm,
    )
    return {"confirmation_token": token, "expires_in_seconds": CONFIRM_MINUTES * 60, "device_secret": new_secret}


def verify_device_confirmation(db: Session, token: str | None, user_id: str) -> bool:
    """True when the token is a live confirmation for this user from a device that is still trusted."""
    if not token:
        return False
    try:
        claims = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm], audience=CONFIRM_AUDIENCE)
    except jwt.PyJWTError:
        return False
    if str(claims.get("sub")) != str(user_id):
        return False
    row = db.execute(
        text("SELECT 1 FROM trusted_devices WHERE id = CAST(:id AS uuid) AND user_id = CAST(:u AS uuid) AND revoked_at IS NULL"),
        {"id": str(claims.get("did")), "u": str(user_id)},
    ).first()
    return bool(row)


def list_devices(db: Session, user_id: str) -> list[dict]:
    rows = db.execute(
        text(
            """
            SELECT id, device_name, platform, enrolled_with_mfa, created_at, last_used_at
            FROM trusted_devices WHERE user_id = CAST(:u AS uuid) AND revoked_at IS NULL
            ORDER BY created_at DESC
            """
        ),
        {"u": str(user_id)},
    ).mappings().all()
    return [{**dict(r), "id": str(r["id"])} for r in rows]


def remove_device(db: Session, actor: dict, user_id: str, device_id: str, *, reason: str, ip: str | None) -> bool:
    res = db.execute(
        text(
            """
            UPDATE trusted_devices SET revoked_at = NOW(), revoked_reason = :r
            WHERE id = CAST(:id AS uuid) AND user_id = CAST(:u AS uuid) AND revoked_at IS NULL
            """
        ),
        {"r": reason, "id": str(device_id), "u": str(user_id)},
    )
    if not res.rowcount:
        return False
    _audit(db, actor, "trusted_device_remove", "success", reference=str(device_id), reason=reason, ip=ip)
    db.commit()
    return True
