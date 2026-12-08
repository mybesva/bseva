"""Trusted-device (Face ID / fingerprint) checks against a real PostgreSQL database. Run one by name from
tests/test_trusted_devices_pg.py, each in its own process."""
from __future__ import annotations

import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import jwt  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from app.config import settings  # noqa: E402
from app.db import SessionLocal, engine  # noqa: E402
from app.mail import senders, smtp_client  # noqa: E402
from app.main import app  # noqa: E402
from app.security import create_access_token, hash_password  # noqa: E402
from app.trusted_devices import verify_device_confirmation  # noqa: E402

smtp_client.send_email = lambda **kw: {"ok": True, "status": "sent"}
senders.send_email = lambda **kw: {"ok": True, "status": "sent"}

client = TestClient(app)
PASSWORD = "Device@Check123"


def expect(cond, msg):
    if not cond:
        raise AssertionError(msg)


def _user(role="customer") -> dict:
    uid = str(uuid.uuid4())
    with engine.begin() as c:
        c.execute(
            text("""INSERT INTO users (id, name, email, role, password_hash, account_state)
                    VALUES (CAST(:id AS uuid), :n, :e, :r, :pw, 'active')"""),
            {"id": uid, "n": f"Device {role}", "e": f"dev-{uid[:8]}@example.com", "r": role, "pw": hash_password(PASSWORD)},
        )
    with engine.connect() as c:
        row = c.execute(text("SELECT * FROM users WHERE id = CAST(:id AS uuid)"), {"id": uid}).mappings().one()
    return dict(row)


def _token(u, *, age_minutes=0, mfa=False) -> str:
    if not age_minutes:
        return create_access_token(str(u["id"]), u["role"], u["password_hash"], mfa=mfa)
    iat = datetime.now(timezone.utc) - timedelta(minutes=age_minutes)
    claims = {"sub": str(u["id"]), "role": u["role"], "iat": int(iat.timestamp()), "iatm": int(iat.timestamp() * 1000),
              "exp": iat + timedelta(days=30)}
    if mfa:
        claims["mfa"] = True
    return jwt.encode(claims, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _enroll(u, token=None, **body):
    r = client.post("/api/v1/auth/devices", json={"device_name": "Test phone", "platform": "android", **body},
                    headers=_auth(token or _token(u)))
    return r


def _login(device_id, secret, ip="10.1.1.1"):
    return client.post("/api/v1/auth/devices/login", json={"device_id": device_id, "device_secret": secret},
                       headers={"X-Forwarded-For": ip})


def check_enroll_and_sign_in_rotates_secret():
    u = _user()
    r = _enroll(u)
    expect(r.status_code == 200, f"enroll {r.status_code} {r.text}")
    did, s1 = r.json()["device_id"], r.json()["device_secret"]
    r = _login(did, s1)
    expect(r.status_code == 200 and r.json()["access_token"] and r.json()["user"]["id"] == str(u["id"]), r.text)
    s2 = r.json()["device_secret"]
    expect(s2 and s2 != s1, "secret should change after use")
    me = client.get("/api/v1/auth/me", headers=_auth(r.json()["access_token"]))
    expect(me.status_code == 200, f"token from device login works {me.status_code}")
    r = _login(did, s1)
    expect(r.status_code == 401 and "DEVICE_REFUSED" in r.text, f"old secret refused {r.status_code}")
    expect(_login(did, s2).status_code == 200, "new secret works")


def check_old_sign_in_needs_password():
    u = _user()
    old = _token(u, age_minutes=60)
    r = _enroll(u, token=old)
    expect(r.status_code == 403 and "REAUTH_REQUIRED" in r.text, f"no password {r.status_code}")
    expect(_enroll(u, token=old, password="wrong-pass").status_code == 403, "wrong password refused")
    expect(_enroll(u, token=old, password=PASSWORD).status_code == 200, "right password enrols")


def check_five_wrong_secrets_remove_the_device():
    u = _user()
    r = _enroll(u).json()
    for i in range(5):
        expect(_login(r["device_id"], "x" * 43, ip=f"10.2.0.{i}").status_code == 401, "wrong secret refused")
    expect(_login(r["device_id"], r["device_secret"], ip="10.2.1.1").status_code == 401, "device removed after 5 wrong")
    with engine.connect() as c:
        reason = c.execute(text("SELECT revoked_reason FROM trusted_devices WHERE id = CAST(:id AS uuid)"),
                           {"id": r["device_id"]}).scalar()
    expect(reason == "too_many_wrong_secrets", reason)


def check_sign_out_everywhere_stops_old_devices():
    u = _user()
    r = _enroll(u).json()
    with engine.begin() as c:
        c.execute(text("UPDATE users SET sessions_revoked_at = NOW() + INTERVAL '1 second' WHERE id = CAST(:id AS uuid)"),
                  {"id": str(u["id"])})
    expect(_login(r["device_id"], r["device_secret"]).status_code == 401, "device enrolled before sign-out refused")


def check_blocked_account_refused():
    u = _user()
    r = _enroll(u).json()
    with engine.begin() as c:
        c.execute(text("UPDATE users SET blocked = TRUE WHERE id = CAST(:id AS uuid)"), {"id": str(u["id"])})
    expect(_login(r["device_id"], r["device_secret"]).status_code == 403, "blocked account refused")


def check_at_most_five_devices():
    u = _user()
    ids = [_enroll(u, device_name=f"Phone {i}").json()["device_id"] for i in range(6)]
    listed = client.get("/api/v1/auth/devices", headers=_auth(_token(u))).json()["items"]
    expect(len(listed) == 5, f"listed {len(listed)}")
    expect(ids[0] not in {d["id"] for d in listed}, "oldest device replaced")


def check_confirm_gives_short_confirmation():
    u, other = _user(), _user()
    r = _enroll(u).json()
    c = client.post("/api/v1/auth/devices/confirm", json={"device_id": r["device_id"], "device_secret": r["device_secret"]},
                    headers=_auth(_token(u)))
    expect(c.status_code == 200 and c.json()["expires_in_seconds"] == 300, c.text)
    tok = c.json()["confirmation_token"]
    db = SessionLocal()
    try:
        expect(verify_device_confirmation(db, tok, str(u["id"])), "confirmation valid for owner")
        expect(not verify_device_confirmation(db, tok, str(other["id"])), "not valid for someone else")
        expect(not verify_device_confirmation(db, create_access_token(str(u["id"]), "customer"), str(u["id"])),
               "a sign-in token is not a confirmation")
    finally:
        db.close()
    # Another person's signed-in session can't use this device to confirm.
    bad = client.post("/api/v1/auth/devices/confirm",
                      json={"device_id": r["device_id"], "device_secret": c.json()["device_secret"]},
                      headers=_auth(_token(other)))
    expect(bad.status_code == 401, f"other user {bad.status_code}")
    client.delete(f"/api/v1/auth/devices/{r['device_id']}", headers=_auth(_token(u)))
    db = SessionLocal()
    try:
        expect(not verify_device_confirmation(db, tok, str(u["id"])), "removed device's confirmation no longer valid")
    finally:
        db.close()


def check_super_admin_device_needs_code_session():
    sa = _user("super_admin")
    r = _enroll(sa, token=_token(sa, mfa=False))
    expect(r.status_code in (401, 403), f"no-code session refused {r.status_code}")  # current_user itself refuses
    r = _enroll(sa, token=_token(sa, mfa=True))
    expect(r.status_code == 200, f"code session enrols {r.status_code} {r.text}")
    out = _login(r.json()["device_id"], r.json()["device_secret"])
    expect(out.status_code == 200, out.text)
    claims = jwt.decode(out.json()["access_token"], settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    expect(claims.get("mfa") is True and claims["role"] == "super_admin", claims)
    expect(client.get("/api/v1/auth/me", headers=_auth(out.json()["access_token"])).status_code == 200, "super admin me")


def check_remove_own_and_super_admin_removes_anyones():
    u, sa = _user(), _user("super_admin")
    d1 = _enroll(u).json()
    d2 = _enroll(u, device_name="Second").json()
    expect(client.delete(f"/api/v1/auth/devices/{d1['device_id']}", headers=_auth(_token(u))).status_code == 200, "remove own")
    expect(_login(d1["device_id"], d1["device_secret"]).status_code == 401, "removed device can't sign in")
    other = _user()
    expect(client.delete(f"/api/v1/auth/devices/{d2['device_id']}", headers=_auth(_token(other))).status_code == 404,
           "can't remove someone else's device")
    sat = _token(sa, mfa=True)
    listed = client.get(f"/api/v1/admin/users/{u['id']}/devices", headers=_auth(sat))
    expect(listed.status_code == 200 and len(listed.json()["items"]) == 1, listed.text)
    expect(client.delete(f"/api/v1/admin/users/{u['id']}/devices/{d2['device_id']}", headers=_auth(sat)).status_code == 200,
           "super admin removes")
    expect(client.get(f"/api/v1/admin/users/{u['id']}/devices", headers=_auth(_token(other))).status_code == 403,
           "only super admin lists others' devices")


CHECKS = {name[len("check_"):]: fn for name, fn in list(globals().items()) if name.startswith("check_")}

if __name__ == "__main__":
    name = sys.argv[1]
    CHECKS[name]()
    print(f"PASS {name}")
