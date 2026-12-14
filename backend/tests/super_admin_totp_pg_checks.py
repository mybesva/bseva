"""Super Admin authenticator-app (TOTP) sign-in checks against a real PostgreSQL database.

Run by tests/test_super_admin_totp_pg.py in a subprocess whose DATABASE_URL points at a throwaway loopback
database built by the real deploy step, with mail blanked (sends are captured in-process).
Usage: python tests/super_admin_totp_pg_checks.py <check>
"""
from __future__ import annotations

import os
import subprocess
import sys
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pyotp  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from app import field_crypto, totp  # noqa: E402
from app.db import engine  # noqa: E402
from app.mail import senders, smtp_client  # noqa: E402
from app.main import app  # noqa: E402
from app.security import decode_token, hash_password  # noqa: E402

SENT: list[dict] = []
PASSWORD = "Sup3r-Admin-Passw0rd!"
DEV_CODE = os.environ["OTP_DEV_CODE"]


def _fake_send(**kw):
    SENT.append(kw)
    return {"ok": True, "status": "sent", "to": kw.get("to")}


smtp_client.send_email = _fake_send
senders.send_email = _fake_send
client = TestClient(app)


def sql(statement: str, **params):
    with engine.begin() as conn:
        return conn.execute(text(statement), params)


def one(statement: str, **params):
    return sql(statement, **params).mappings().first()


def make_user(role: str = "super_admin") -> str:
    email = f"{role}.{uuid.uuid4().hex[:8]}@example.com"
    uid = sql(
        """
        INSERT INTO users (name, email, password_hash, role, preferred_language, calendar_preference, email_verified)
        VALUES ('Test Owner', :e, :h, :r, 'en', 'solar', TRUE) RETURNING id
        """,
        e=email,
        h=hash_password(PASSWORD),
        r=role,
    ).scalar_one()
    sql("INSERT INTO wallets (user_id) VALUES (:u) ON CONFLICT (user_id) DO NOTHING", u=uid)
    return email


def login(email: str) -> dict:
    r = client.post("/api/v1/auth/login", json={"identifier": email, "password": PASSWORD, "portal": "admin"})
    assert r.status_code == 200, r.text
    return r.json()


def complete(challenge: str, code: str, setup: bool = False):
    body = {"challenge_token": challenge, "code": code}
    if setup:
        body["totp_setup"] = True
    return client.post("/api/v1/auth/login/otp/complete", json=body)


def enroll(email: str) -> tuple[str, list[str]]:
    """Full first sign-in: password, emailed code, app setup. Returns the secret and the recovery codes."""
    out = login(email)
    r = complete(out["challenge_token"], DEV_CODE, setup=True)
    assert r.status_code == 200, r.text
    setup = r.json()["totp_enrollment"]
    r = client.post("/api/v1/auth/login/totp/enroll", json={"enroll_token": setup["enroll_token"], "code": pyotp.TOTP(setup["secret"]).now()})
    assert r.status_code == 200, r.text
    return setup["secret"], r.json()["recovery_codes"]


def next_code(secret: str) -> str:
    """The code for the next 30-second step: accepted (within drift) and not yet used."""
    return pyotp.TOTP(secret).at(time.time() + totp.STEP_SECONDS)


def assert_mfa_session(r) -> None:
    assert r.status_code == 200, r.text
    claims = decode_token(r.json()["access_token"])
    assert claims["role"] == "super_admin" and claims.get("mfa") is True, claims


# --- checks -----------------------------------------------------------------------------------------------------


def check_first_sign_in_sets_up_the_app():
    email = make_user()
    out = login(email)
    assert out["otp_required"] and out["method"] == "email" and out["totp_setup_required"] is True, out
    assert any(m.get("to") == email for m in SENT), "the emailed code must still be sent before setup"
    assert not out.get("access_token")

    # A wrong emailed code gets nothing.
    assert complete(out["challenge_token"], "000000", setup=True).status_code == 401

    r = complete(out["challenge_token"], DEV_CODE, setup=True)
    assert r.status_code == 200, r.text
    body = r.json()
    assert "access_token" not in body, "no session before the app is set up"
    setup = body["totp_enrollment"]
    assert setup["otpauth_uri"].startswith("otpauth://totp/BSeva:") and "issuer=BSeva" in setup["otpauth_uri"]
    assert setup["qr_svg"].startswith("data:image/svg+xml")
    assert setup["secret"] not in setup["enroll_token"], "the setup token must not carry the secret in plain text"

    # A wrong first code does not turn it on.
    r = client.post("/api/v1/auth/login/totp/enroll", json={"enroll_token": setup["enroll_token"], "code": "000000"})
    assert r.status_code == 401, r.text
    assert one("SELECT totp_enabled_at FROM users WHERE email = :e", e=email)["totp_enabled_at"] is None

    r = client.post("/api/v1/auth/login/totp/enroll", json={"enroll_token": setup["enroll_token"], "code": pyotp.TOTP(setup["secret"]).now()})
    assert_mfa_session(r)
    codes = r.json()["recovery_codes"]
    assert len(codes) == 10 and len(set(codes)) == 10

    row = one("SELECT * FROM users WHERE email = :e", e=email)
    assert row["totp_enabled_at"] is not None
    assert row["totp_secret_enc"].startswith(field_crypto.PREFIX) and setup["secret"] not in row["totp_secret_enc"]
    stored = [r["code_hash"] for r in sql("SELECT code_hash FROM totp_recovery_codes WHERE user_id = :u", u=row["id"]).mappings()]
    assert len(stored) == 10 and not any(c.replace("-", "") in h for c in codes for h in stored)

    # The setup token cannot be used a second time.
    r = client.post("/api/v1/auth/login/totp/enroll", json={"enroll_token": setup["enroll_token"], "code": next_code(setup["secret"])})
    assert r.status_code == 401, r.text


def check_app_code_signs_in_and_email_code_stops_working():
    email = make_user()
    secret, _ = enroll(email)
    SENT.clear()

    out = login(email)
    assert out["otp_required"] and out["method"] == "totp" and not out.get("totp_setup_required"), out
    assert not SENT, "no email once the app is set up"

    # Resend is refused, and the emailed dev code is not accepted.
    r = client.post("/api/v1/auth/login/otp/resend", json={"challenge_token": out["challenge_token"]})
    assert r.status_code == 400 and r.json()["detail"]["code"] == "TOTP_ENABLED", r.text
    assert not SENT
    assert complete(out["challenge_token"], DEV_CODE).status_code == 401

    code = next_code(secret)
    assert_mfa_session(complete(out["challenge_token"], code))

    # The same code cannot be used again, even with a fresh password step.
    again = login(email)
    r = complete(again["challenge_token"], code)
    assert r.status_code == 401, r.text


def check_recovery_code_works_once():
    email = make_user()
    _, codes = enroll(email)
    out = login(email)
    r = complete(out["challenge_token"], codes[0].upper())
    assert_mfa_session(r)
    assert r.json()["recovery_codes_left"] == 9
    out = login(email)
    assert complete(out["challenge_token"], codes[0]).status_code == 401


def check_wrong_codes_lock_the_account_for_a_while():
    email = make_user()
    secret, _ = enroll(email)
    out = login(email)
    for _ in range(4):
        assert complete(out["challenge_token"], "000000").status_code == 401
    assert complete(out["challenge_token"], "000000").status_code == 429
    # Now even the right code waits.
    assert complete(out["challenge_token"], next_code(secret)).status_code == 429
    logged = one(
        "SELECT COUNT(*) AS n FROM security_audit_log WHERE actor_email = :e AND status = 'failed' AND reason = 'wrong_totp'", e=email
    )["n"]
    assert logged == 5, logged


def check_older_app_without_setup_still_signs_in_by_email():
    """Clients that do not send totp_setup (older admin app builds) keep the emailed code until set up on the web."""
    email = make_user()
    out = login(email)
    assert_mfa_session(complete(out["challenge_token"], DEV_CODE))
    assert one("SELECT totp_enabled_at FROM users WHERE email = :e", e=email)["totp_enabled_at"] is None


def check_without_encryption_key_setup_is_off():
    os.environ.pop("DATA_ENCRYPTION_KEY", None)
    field_crypto._fernet.cache_clear()
    email = make_user()
    out = login(email)
    assert out["method"] == "email" and out["totp_setup_required"] is False, out
    r = complete(out["challenge_token"], DEV_CODE, setup=True)
    assert_mfa_session(r)
    assert "totp_enrollment" not in r.json()


def check_other_roles_are_unchanged():
    for role in ("admin",):
        email = make_user(role)
        out = login(email)
        assert out.get("access_token") and not out.get("otp_required"), out
        assert out.get("method") is None


def check_reset_script_turns_it_off():
    email = make_user()
    enroll(email)
    done = subprocess.run(
        [sys.executable, "scripts/reset_super_admin_totp.py", "--email", email, "--yes"],
        cwd=Path(__file__).resolve().parents[1], env=os.environ.copy(), capture_output=True, text=True, timeout=120,
    )
    assert done.returncode == 0, done.stdout + done.stderr
    row = one("SELECT * FROM users WHERE email = :e", e=email)
    assert row["totp_enabled_at"] is None and row["totp_secret_enc"] is None and row["sessions_revoked_at"] is not None
    assert one("SELECT COUNT(*) AS n FROM totp_recovery_codes WHERE user_id = :u", u=row["id"])["n"] == 0
    assert one(
        "SELECT COUNT(*) AS n FROM security_audit_log WHERE actor_email = :e AND action = 'super_admin_totp_reset'", e=email
    )["n"] == 1
    # The emailed code sent at setup a moment ago is still in its 60-second resend cooldown; age it.
    sql("UPDATE otp_send_events SET created_at = created_at - INTERVAL '5 minutes'")
    out = login(email)
    assert out["method"] == "email" and out["totp_setup_required"] is True


def check_reset_script_refuses_other_roles():
    email = make_user("admin")
    done = subprocess.run(
        [sys.executable, "scripts/reset_super_admin_totp.py", "--email", email, "--yes"],
        cwd=Path(__file__).resolve().parents[1], env=os.environ.copy(), capture_output=True, text=True, timeout=120,
    )
    assert done.returncode != 0 and "not a Super Admin" in (done.stdout + done.stderr)


CHECKS = {name[len("check_"):]: fn for name, fn in dict(globals()).items() if name.startswith("check_")}


if __name__ == "__main__":
    name = sys.argv[1]
    CHECKS[name]()
    print(f"PASS {name}")
