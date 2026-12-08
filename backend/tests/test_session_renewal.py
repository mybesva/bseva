"""Sign-ins last 90 days and renew while used (GET /auth/me returns a fresh token once a day). Super Admin sign-ins
stay a fixed 7 days and never renew."""
from datetime import datetime, timedelta, timezone

import jwt
import pytest

from app.config import settings
from app.security import create_access_token, renewed_access_token, session_lifetime

USER = {"id": "00000000-0000-0000-0000-0000000000cc", "role": "customer", "password_hash": "$2b$12$abc"}


def _claims(token):
    return jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])


def _payload(role="customer", age_hours=0.0, **extra):
    iat = datetime.now(timezone.utc) - timedelta(hours=age_hours)
    return {"sub": USER["id"], "role": role, "iat": int(iat.timestamp()), **extra}


@pytest.mark.parametrize("role", ["customer", "pujari", "head_pujari", "admin"])
def test_sign_in_lasts_90_days(role):
    c = _claims(create_access_token(USER["id"], role, USER["password_hash"]))
    days = (c["exp"] - c["iat"]) / 86400
    assert 89.9 < days <= 90.01
    assert session_lifetime(role) == timedelta(days=90)


def test_super_admin_stays_7_days():
    c = _claims(create_access_token(USER["id"], "super_admin", USER["password_hash"], mfa=True))
    assert 6.9 < (c["exp"] - c["iat"]) / 86400 <= 7.01


def test_no_renewal_within_a_day():
    assert renewed_access_token(_payload(age_hours=2), USER) is None


def test_renews_after_a_day_with_a_fresh_90_days():
    token = renewed_access_token(_payload(age_hours=30), USER)
    c = _claims(token)
    assert c["sub"] == USER["id"] and c["role"] == "customer"
    assert c["exp"] - datetime.now(timezone.utc).timestamp() > 89 * 86400


def test_renewal_keeps_admin_password_version_and_mfa():
    admin = {**USER, "role": "admin"}
    c = _claims(renewed_access_token(_payload("admin", 48, mfa=True), admin))
    assert c["role"] == "admin" and c.get("pv") and c.get("mfa") is True


def test_renewal_uses_the_current_role():
    """A pujari made head pujari gets the new role in the renewed token."""
    c = _claims(renewed_access_token(_payload("pujari", 48), {**USER, "role": "head_pujari"}))
    assert c["role"] == "head_pujari"


def test_super_admin_never_renews():
    assert renewed_access_token(_payload("super_admin", 72, mfa=True), {**USER, "role": "super_admin"}) is None


def test_token_without_issue_time_is_not_renewed():
    assert renewed_access_token({"sub": USER["id"]}, USER) is None


def test_me_returns_renewed_token_only_when_due(monkeypatch):
    from types import SimpleNamespace

    from app.routers import auth

    old = jwt.encode({**_payload(age_hours=30), "exp": datetime.now(timezone.utc) + timedelta(days=60)},
                     settings.jwt_secret, algorithm=settings.jwt_algorithm)
    fresh = create_access_token(USER["id"], "customer", USER["password_hash"])
    assert auth._renewed_token(SimpleNamespace(credentials=old), USER)
    assert auth._renewed_token(SimpleNamespace(credentials=fresh), USER) is None
    assert auth._renewed_token(SimpleNamespace(credentials="not-a-token"), USER) is None
    assert auth._renewed_token(None, USER) is None
