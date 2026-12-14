"""Super Admin login tokens, MPIN rules and action binding."""
import inspect

import jwt
import pytest
from fastapi import HTTPException

from app import deps, sensitive_auth as sa
from app.config import settings
from app.security import (
    create_access_token,
    create_login_challenge,
    decode_login_challenge,
    decode_token,
    hash_password,
    verify_password,
)


class _Rows:
    def __init__(self, row):
        self.row = row

    def mappings(self):
        return self

    def first(self):
        return self.row


class _Db:
    def __init__(self, row):
        self.row = row

    def execute(self, *_a, **_k):
        return _Rows(self.row)


def _creds(token):
    return type("C", (), {"credentials": token})()


def _super():
    return {"id": "00000000-0000-0000-0000-000000000001", "role": "super_admin", "blocked": False, "password_hash": "h"}


def test_super_admin_session_without_otp_is_refused():
    row = _super()
    token = create_access_token(row["id"], "super_admin", "h")
    with pytest.raises(HTTPException) as e:
        deps.current_user(_creds(token), _Db(row))
    assert e.value.status_code == 401


def test_super_admin_session_with_otp_is_accepted():
    row = _super()
    token = create_access_token(row["id"], "super_admin", "h", mfa=True)
    assert deps.current_user(_creds(token), _Db(row))["id"] == row["id"]


def test_login_challenge_cannot_be_used_as_an_access_token():
    token = create_login_challenge("abc", "h")
    with pytest.raises(ValueError):
        decode_token(token)
    assert decode_login_challenge(token)["sub"] == "abc"


def test_access_token_cannot_be_used_as_a_login_challenge():
    with pytest.raises(ValueError):
        decode_login_challenge(create_access_token("abc", "super_admin", "h", mfa=True))


def test_tampered_challenge_is_refused():
    forged = jwt.encode({"sub": "abc", "aud": "bseva-super-admin-login"}, "wrong-secret-wrong-secret-wrong-secret", algorithm=settings.jwt_algorithm)
    with pytest.raises(ValueError):
        decode_login_challenge(forged)


@pytest.mark.parametrize("mpin", ["12345", "1234567", "12a456", "", "١٢٣٤٥٧", "111111", "123456", "654321"])
def test_weak_or_malformed_mpin_is_refused(mpin):
    with pytest.raises(HTTPException):
        sa.validate_new_mpin(mpin)


@pytest.mark.parametrize("mpin", ["482915", "012359", "112233"])
def test_good_mpin_is_accepted(mpin):
    sa.validate_new_mpin(mpin)


def test_mpin_is_stored_salted():
    one, two = hash_password("482915"), hash_password("482915")
    assert one != two and "482915" not in one
    assert verify_password("482915", one) and not verify_password("482916", one)


@pytest.mark.parametrize(
    "changed",
    [
        ("u2", "settlement_override", "s1", 100, "R"),
        ("u1", "settlement_note", "s1", 100, "R"),
        ("u1", "settlement_override", "s2", 100, "R"),
        ("u1", "settlement_override", "s1", 101, "R"),
        ("u1", "settlement_override", "s1", 100, "R2"),
    ],
)
def test_binding_covers_admin_action_settlement_amount_and_reference(changed):
    assert sa._binding("u1", "settlement_override", "s1", 100, "R") != sa._binding(*changed)


def test_audit_helper_has_no_mpin_or_otp_field():
    names = set(inspect.signature(sa.log_event).parameters)
    assert not names & {"mpin", "otp", "password"}


@pytest.mark.parametrize("key", ["support_phone", "support_email", "bseva_whatsapp_number", "reschedule_cutoff_hours"])
def test_only_super_admin_changes_support_contacts_and_reschedule_rules(key):
    from app.routers import ops
    with pytest.raises(HTTPException) as e:
        ops.update_config(ops.SettingIn(key=key, value="x"), user={"id": "a", "role": "admin"}, db=None)
    assert e.value.status_code == 403


# --- Authenticator app (TOTP) -------------------------------------------------------------------------------------

import pyotp  # noqa: E402

from app import field_crypto, totp  # noqa: E402

_NOW = 1_800_000_015.0  # a fixed moment, 15 s into a 30-second step


def test_totp_code_for_now_and_one_step_either_side_is_accepted():
    secret = totp.new_secret()
    step = totp.current_step(_NOW)
    for offset in (-1, 0, 1):
        code = pyotp.TOTP(secret).at((step + offset) * totp.STEP_SECONDS)
        assert totp.matching_step(secret, code, now=_NOW) == step + offset


def test_totp_code_two_steps_away_is_refused():
    secret = totp.new_secret()
    step = totp.current_step(_NOW)
    for offset in (-2, 2):
        assert totp.matching_step(secret, pyotp.TOTP(secret).at((step + offset) * totp.STEP_SECONDS), now=_NOW) is None


@pytest.mark.parametrize("code", ["", "12345", "1234567", "12a456", "١٢٣٤٥٦", None])
def test_malformed_totp_code_is_refused(code):
    assert totp.matching_step(totp.new_secret(), code, now=_NOW) is None


def test_totp_code_from_another_secret_is_refused():
    other = pyotp.TOTP(totp.new_secret()).at(_NOW)
    secret = totp.new_secret()
    if other != pyotp.TOTP(secret).at(_NOW):
        assert totp.matching_step(secret, other, now=_NOW) is None


def test_otpauth_link_names_bseva_and_the_account():
    uri = totp.provisioning_uri("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", "owner@example.com")
    assert uri.startswith("otpauth://totp/BSeva:owner%40example.com?") and "issuer=BSeva" in uri


def test_recovery_codes_are_compared_without_case_spaces_or_dashes():
    assert totp.normalize_recovery_code(" ABCDE-fghjk ") == "abcdefghjk"
    assert totp.looks_like_recovery_code("abcde-fghjk") and not totp.looks_like_recovery_code("123456")


def test_recovery_codes_avoid_look_alike_characters():
    for _ in range(50):
        code = totp._new_recovery_code()
        assert len(code) == 11 and code[5] == "-"
        assert not set(code) & set("01ilo")


@pytest.fixture
def encryption_key(monkeypatch):
    monkeypatch.setenv("DATA_ENCRYPTION_KEY", "ZmFrZS10ZXN0LWtleS0wMTIzNDU2Nzg5YWJjZGVmMDE=")
    field_crypto._fernet.cache_clear()
    yield
    field_crypto._fernet.cache_clear()


def test_setup_token_round_trips_and_hides_the_secret(encryption_key):
    secret = totp.new_secret()
    token = totp.create_enroll_token({"id": "abc", "password_hash": "h"}, secret)
    assert secret not in token
    assert totp.decode_enroll_token(token)["secret"] == secret


def test_setup_token_is_not_an_access_token_or_login_challenge(encryption_key):
    token = totp.create_enroll_token({"id": "abc", "password_hash": "h"}, totp.new_secret())
    with pytest.raises(ValueError):
        decode_token(token)
    with pytest.raises(ValueError):
        decode_login_challenge(token)
    with pytest.raises(ValueError):
        totp.decode_enroll_token(create_login_challenge("abc", "h"))


def test_setup_token_with_an_unencrypted_secret_is_refused(encryption_key):
    from datetime import datetime, timedelta, timezone

    forged = jwt.encode(
        {"sub": "abc", "pv": "x", "sec": "JBSWY3DPEHPK3PXP", "aud": totp.ENROLL_AUDIENCE,
         "exp": datetime.now(timezone.utc) + timedelta(minutes=5)},
        settings.jwt_secret, algorithm=settings.jwt_algorithm,
    )
    with pytest.raises(ValueError):
        totp.decode_enroll_token(forged)


def test_setup_is_off_without_the_encryption_key(monkeypatch):
    monkeypatch.delenv("DATA_ENCRYPTION_KEY", raising=False)
    field_crypto._fernet.cache_clear()
    try:
        assert totp.available() is False
    finally:
        field_crypto._fernet.cache_clear()


def test_qr_code_is_an_svg_data_uri():
    assert totp.qr_data_uri(totp.provisioning_uri(totp.new_secret(), "a@example.com")).startswith("data:image/svg+xml")
