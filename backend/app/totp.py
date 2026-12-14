"""Authenticator-app codes (TOTP, RFC 6238) for Super Admin sign-in, and one-time recovery codes.

The server and the app share one secret. Each works out the same 6-digit code from that secret and the current
30-second step, so nothing is sent to the phone. The secret is stored encrypted (field_crypto); a code is
accepted once only (users.totp_last_step), and up to one step either side of now, to allow for clock drift.
Never log or return the secret, a code or a recovery code, except the one time each is shown at setup.
"""
from __future__ import annotations

import hmac
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any

import jwt
import pyotp
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.config import settings
from app.field_crypto import decrypt_value, encrypt_value, encryption_enabled
from app.security import hash_password, password_version, verify_password

ISSUER = "BSeva"
STEP_SECONDS = 30
DRIFT_STEPS = 1
RECOVERY_CODE_COUNT = 10
# No 0/o, 1/l/i: recovery codes are read off paper and typed by hand.
_RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"

ENROLL_AUDIENCE = "bseva-super-admin-totp-enroll"
ENROLL_MINUTES = 10


def available() -> bool:
    """Setup needs the encryption key: without it the secret would sit in the database in plain text."""
    return encryption_enabled()


def is_enabled(user: dict) -> bool:
    return bool(user.get("totp_enabled_at") and user.get("totp_secret_enc"))


def new_secret() -> str:
    return pyotp.random_base32()


def provisioning_uri(secret: str, email: str) -> str:
    return pyotp.TOTP(secret).provisioning_uri(name=str(email), issuer_name=ISSUER)


def qr_data_uri(uri: str) -> str:
    """The otpauth link as an SVG QR code, for an <img src>."""
    import segno

    return segno.make(uri, error="m").svg_data_uri(scale=6, border=2, dark="#000", light="#fff")


def current_step(now: float | None = None) -> int:
    return int((time.time() if now is None else now) // STEP_SECONDS)


def matching_step(secret: str, code: str, *, now: float | None = None) -> int | None:
    """The 30-second step this code belongs to (now, or one either side), or None when it is wrong."""
    code = str(code or "").strip().replace(" ", "")
    if len(code) != 6 or not code.isascii() or not code.isdigit():
        return None
    totp = pyotp.TOTP(secret)
    step = current_step(now)
    found = None
    for candidate in range(step - DRIFT_STEPS, step + DRIFT_STEPS + 1):
        # Compare every candidate, so the time taken says nothing about which one matched.
        if hmac.compare_digest(totp.at(candidate * STEP_SECONDS), code):
            found = candidate
    return found


def secret_for(user: dict) -> str | None:
    return decrypt_value(user.get("totp_secret_enc")) if user.get("totp_secret_enc") else None


def claim_code(db: Session, user: dict, code: str) -> bool:
    """True when the code is right and has not been used before. Marks its step used in the same statement."""
    secret = secret_for(user)
    if not secret:
        return False
    step = matching_step(secret, code)
    if step is None:
        return False
    # Atomic: two requests with the same code cannot both pass, and an older code cannot follow a newer one.
    row = db.execute(
        text(
            """
            UPDATE users SET totp_last_step = :step
            WHERE id = CAST(:id AS uuid) AND totp_enabled_at IS NOT NULL
              AND (totp_last_step IS NULL OR totp_last_step < :step)
            RETURNING id
            """
        ),
        {"id": str(user["id"]), "step": step},
    ).first()
    return row is not None


# --- Recovery codes ---------------------------------------------------------------------------------------------


def normalize_recovery_code(code: str) -> str:
    return "".join(ch for ch in str(code or "").lower() if ch.isalnum())


def looks_like_recovery_code(code: str) -> bool:
    return len(normalize_recovery_code(code)) == 10


def _new_recovery_code() -> str:
    raw = "".join(secrets.choice(_RECOVERY_ALPHABET) for _ in range(10))
    return f"{raw[:5]}-{raw[5:]}"


def replace_recovery_codes(db: Session, user_id: str) -> list[str]:
    """New set of codes, shown once. Any older codes stop working."""
    db.execute(text("DELETE FROM totp_recovery_codes WHERE user_id = CAST(:u AS uuid)"), {"u": user_id})
    codes = [_new_recovery_code() for _ in range(RECOVERY_CODE_COUNT)]
    for c in codes:
        db.execute(
            text("INSERT INTO totp_recovery_codes (user_id, code_hash) VALUES (CAST(:u AS uuid), :h)"),
            {"u": user_id, "h": hash_password(normalize_recovery_code(c))},
        )
    return codes


def claim_recovery_code(db: Session, user_id: str, code: str) -> bool:
    """True and marks the code used when it is one of this user's unused codes."""
    value = normalize_recovery_code(code)
    if len(value) != 10:
        return False
    rows = db.execute(
        text(
            "SELECT id, code_hash FROM totp_recovery_codes WHERE user_id = CAST(:u AS uuid) AND used_at IS NULL FOR UPDATE"
        ),
        {"u": user_id},
    ).mappings().all()
    for r in rows:
        if verify_password(value, r["code_hash"]):
            db.execute(
                text("UPDATE totp_recovery_codes SET used_at = NOW() WHERE id = :id AND used_at IS NULL"), {"id": r["id"]}
            )
            return True
    return False


def recovery_codes_left(db: Session, user_id: str) -> int:
    return int(
        db.execute(
            text("SELECT COUNT(*) FROM totp_recovery_codes WHERE user_id = CAST(:u AS uuid) AND used_at IS NULL"),
            {"u": user_id},
        ).scalar()
        or 0
    )


# --- Setup ------------------------------------------------------------------------------------------------------


def create_enroll_token(user: dict, secret: str) -> str:
    """Carries the not-yet-saved secret (encrypted) from the emailed-code step to the first app code.

    Bound to the password version, so a password change in between ends it. Its audience keeps it from being
    used as an access token or a login challenge."""
    exp = datetime.now(timezone.utc) + timedelta(minutes=ENROLL_MINUTES)
    claims = {
        "sub": str(user["id"]),
        "pv": password_version(user.get("password_hash")),
        "sec": encrypt_value(secret),
        "aud": ENROLL_AUDIENCE,
        "exp": exp,
    }
    return jwt.encode(claims, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def decode_enroll_token(token: str) -> dict[str, Any]:
    try:
        claims = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm], audience=ENROLL_AUDIENCE)
    except jwt.PyJWTError as e:
        raise ValueError("Invalid setup token") from e
    secret = decrypt_value(claims.get("sec"))
    if not secret or str(claims.get("sec") or "") == secret:
        # Never accept a secret that was not encrypted by this server.
        raise ValueError("Invalid setup token")
    claims["secret"] = secret
    return claims


def save_secret(db: Session, user_id: str, secret: str, step: int) -> bool:
    """Turn TOTP on. False when it is already on (another tab finished setup first)."""
    row = db.execute(
        text(
            """
            UPDATE users SET totp_secret_enc = :sec, totp_enabled_at = NOW(), totp_last_step = :step
            WHERE id = CAST(:id AS uuid) AND totp_enabled_at IS NULL
            RETURNING id
            """
        ),
        {"id": user_id, "sec": encrypt_value(secret), "step": step},
    ).first()
    return row is not None


def clear(db: Session, user_id: str) -> None:
    """Turn TOTP off and delete the recovery codes; the next sign-in sets it up again."""
    db.execute(
        text(
            "UPDATE users SET totp_secret_enc = NULL, totp_enabled_at = NULL, totp_last_step = NULL WHERE id = CAST(:id AS uuid)"
        ),
        {"id": user_id},
    )
    db.execute(text("DELETE FROM totp_recovery_codes WHERE user_id = CAST(:u AS uuid)"), {"u": user_id})
