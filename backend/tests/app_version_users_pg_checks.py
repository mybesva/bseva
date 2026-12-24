"""App version per user checks. Run by tests/test_app_version_users_pg.py in its own process."""
from __future__ import annotations

import json
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from app.app_versions import LIVE_KEY  # noqa: E402
from app.db import engine  # noqa: E402
from app.main import app  # noqa: E402
from app.security import create_access_token, hash_password  # noqa: E402

client = TestClient(app)
CUSTOMER, PUJARI = "com.bseva.app", "com.bseva.pujari"


def run(sql, **params):
    with engine.begin() as c:
        return c.execute(text(sql), params)


def user(role, name):
    uid, pw = str(uuid.uuid4()), hash_password("Version@Check123")
    run("""INSERT INTO users (id, name, email, role, password_hash, account_state)
           VALUES (CAST(:id AS uuid), :n, :e, :r, :pw, 'active')""",
        id=uid, n=name, e=f"ver-{uid[:8]}@example.com", r=role, pw=pw)
    if role == "pujari":
        run("INSERT INTO pujari_profiles (user_id, requested_level, verification_status) VALUES (CAST(:id AS uuid), 2, 'approved')", id=uid)
    return uid, {"Authorization": f"Bearer {create_access_token(uid, role, pw, mfa=role == 'super_admin')}"}


def report(auth, bundle, platform, version, **extra):
    return client.post("/api/v1/app-version/report", headers=auth,
                       json={"bundle_id": bundle, "platform": platform, "version": version, **extra})


def phone(uid, platform):
    run("INSERT INTO fcm_device_tokens (user_id, fcm_token, platform) VALUES (CAST(:u AS uuid), :t, :p)",
        u=uid, t=uuid.uuid4().hex, p=platform)


_, boss = user("super_admin", "Boss")
new, new_auth = user("customer", "New")
old, old_auth = user("customer", "Old")
two, two_auth = user("customer", "Two Phones")
gone, gone_auth = user("customer", "Gone")
silent, _ = user("customer", "Silent")
guru, guru_auth = user("pujari", "Guru")
run("INSERT INTO platform_settings (key, value) VALUES (:k, CAST(:v AS jsonb)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    k=LIVE_KEY, v=json.dumps({"customer:android": {"version": "1.0.10"}, "customer:ios": {"version": "1.0.4"}}))

assert report({}, CUSTOMER, "android", "1.0.10").status_code == 401, "sign-in needed"
assert report(new_auth, CUSTOMER, "android", "1.0.10", build="21", os_version="35").json() == {"ok": True, "saved": True}
assert report(old_auth, CUSTOMER, "android", "1.0.9").json()["saved"]  # 1.0.9 is older than 1.0.10
assert report(two_auth, CUSTOMER, "android", "1.0.10").json()["saved"]
assert report(two_auth, CUSTOMER, "ios", "1.0.3").json()["saved"]
assert report(gone_auth, CUSTOMER, "android", "1.0.1").json()["saved"]
assert report(guru_auth, PUJARI, "ios", "1.0.4").json()["saved"]
for bundle, platform, version in ((f"{CUSTOMER}.qa", "ios", "1.0.4"), ("com.other", "ios", "1.0.4"),
                                  (CUSTOMER, "web", "1.0.4"), (CUSTOMER, "ios", "abc"), (CUSTOMER, "ios", "99999999999.1")):
    assert report(new_auth, bundle, platform, version).json() == {"ok": True, "saved": False}, (bundle, platform, version)
run("UPDATE user_app_versions SET last_seen_at = NOW() - INTERVAL '40 days' WHERE user_id = CAST(:u AS uuid)", u=gone)
phone(silent, "android")
phone(new, "android")  # has reported, so it is known


def names(role, **q):
    out = client.get("/api/v1/admin/users", headers=boss, params={"role": role, "page_size": 100, **q})
    assert out.status_code == 200, out.text
    assert out.json()["total"] == len(out.json()["items"])
    return {i["name"]: i for i in out.json()["items"]}


assert set(names("customer", app_version="latest")) == {"New"}
assert set(names("customer", app_version="old")) == {"Old", "Two Phones"}
assert set(names("customer", app_version="unknown")) == {"Silent"}
everyone = names("customer")
assert {"New", "Old", "Two Phones", "Gone", "Silent"} <= set(everyone)
seen = everyone["New"]["app_versions"][0]
assert (seen["version"], seen["build"], seen["os_version"], seen["outdated"]) == ("1.0.10", "21", "35", False), seen
assert everyone["Old"]["app_versions"][0]["outdated"] and everyone["Silent"]["app_version_unknown"]
old_phone = everyone["Silent"]["app_version_unknown_phones"]
assert [p["platform"] for p in old_phone] == ["android"] and old_phone[0]["last_opened_at"], old_phone
assert everyone["New"]["app_version_unknown_phones"] == []
assert not everyone["New"]["app_version_unknown"] and everyone["Gone"]["app_versions"]

pujaris = client.get("/api/v1/admin/pujaris", headers=boss, params={"app_version": "latest"}).json()
assert [p["name"] for p in pujaris["items"]] == ["Guru"], pujaris  # no store check: the newest version seen counts
detail = client.get(f"/api/v1/admin/pujaris/{guru}", headers=boss)
assert detail.status_code == 200 and detail.json()["app_versions"][0]["version"] == "1.0.4", detail.text
assert detail.json()["app_version_unknown_phones"] == []

out = client.get("/api/v1/admin/app-versions/users", headers=boss)
assert out.status_code == 200, out.text
rows = {r["key"]: r for r in out.json()["rows"]}
android = rows["customer:android"]
assert (android["total"], android["updated"], android["unknown"]) == (4, 2, 1), android
assert android["unknown_last_opened_at"] == old_phone[0]["last_opened_at"], android
assert rows["admin:ios"]["unknown_last_opened_at"] is None
assert [(v["version"], v["users"], v["outdated"]) for v in android["versions"]] == [("1.0.10", 2, False), ("1.0.9", 1, True)]
assert rows["customer:ios"]["versions"][0]["outdated"] and rows["admin:ios"]["total"] == 0
assert client.get("/api/v1/admin/app-versions/users", headers=new_auth).status_code == 403

# Updating the app replaces the old version.
report(old_auth, CUSTOMER, "android", "1.0.10")
assert set(names("customer", app_version="old")) == {"Two Phones"}
print("PASS")
