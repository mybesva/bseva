"""Who may show, hide and open News and Food. Run one by name from tests/test_sections_pg.py."""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import pyotp  # noqa: E402
from super_admin_totp_pg_checks import client, make_user, one, sql  # noqa: E402

from app import totp  # noqa: E402
from app.config import settings  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.security import create_access_token  # noqa: E402

SECRET = pyotp.random_base32()
NEWS, FOOD = ["view_news", "manage_news"], ["view_food", "manage_food"]


def expect(cond, msg):
    if not cond:
        raise AssertionError(msg)


def person(role: str = "super_admin", email: str | None = None) -> dict:
    made = make_user(role)
    if email:
        sql("UPDATE users SET email = :n WHERE email = :e", n=email, e=made)
        made = email
    row = one("SELECT id, password_hash FROM users WHERE email = :e", e=made)
    token = create_access_token(str(row["id"]), role, row["password_hash"], mfa=True)
    return {"id": str(row["id"]), "h": {"Authorization": f"Bearer {token}"}}


def the_owner(with_app: bool = True) -> dict:
    who = person(email=settings.section_owner_email.upper())
    if with_app:
        db = SessionLocal()
        expect(totp.save_secret(db, who["id"], SECRET, 1), "secret saved")
        db.commit()
        db.close()
    return who


def api(method: str, path: str, who: dict | None = None, body=None, status: int = 200):
    res = client.request(method, f"/api/v1{path}", json=body, headers=(who or {}).get("h"))
    expect(res.status_code == status, f"{method} {path}: {res.status_code} (wanted {status}) {res.text[:300]}")
    return res.json()


def fresh_code(owner: dict) -> str:
    sql("UPDATE users SET totp_last_step = 1 WHERE id = CAST(:u AS uuid)", u=owner["id"])
    return pyotp.TOTP(SECRET).now()


def save(owner: dict, status: int = 200, code: str | None = None, news=(False, []), food=(False, [])):
    return api("PUT", "/admin/sections", owner, {
        "news": {"live": news[0], "admins": news[1]}, "food": {"live": food[0], "admins": food[1]},
        "code": code or fresh_code(owner)}, status)


def perms(who: dict) -> set:
    return set(api("GET", "/admin/me/permissions", who)["permissions"]) & {*NEWS, *FOOD, "manage_sections"}


def live() -> tuple:
    c = api("GET", "/config/public")
    return c["news_live"], c["food_live"]


def check_hidden_and_owner_only_at_first():
    owner, other, admin = the_owner(), person(), person("admin")
    expect(settings.section_owner_email == "mybseva@gmail.com", "owner account")
    expect(live() == (False, False), "hidden at first")
    for path in ("/news", "/news/index", "/news/batch?ids=1", "/news/1"):
        api("GET", path, status=404)
    api("GET", "/food/kitchens", person("customer"), status=404)
    expect(perms(owner) == {*NEWS, *FOOD, "manage_sections"}, "owner")
    expect(perms(other) == set() and perms(admin) == set(), "nobody else")
    expect("manage_settlements" in api("GET", "/admin/me/permissions", other)["permissions"], "other rights stay")
    for who in (other, admin, person("customer"), person("pujari")):
        api("GET", "/admin/sections", who, status=403)
        save(who, 403, code="123456")
        api("GET", "/admin/news", who, status=403)
        api("GET", "/admin/food/summary", who, status=403)
    api("GET", "/admin/news", owner)
    api("GET", "/admin/food/summary", owner)
    # The general settings page is not a way around it, and ordinary admins cannot be given these rights.
    for key in ("news_live", "food_live", "news_admins", "food_admins", "food_commission_percent"):
        for who in (other, owner):
            api("PUT", "/admin/config", who, {"key": key, "value": True}, 400)
        expect(key not in api("GET", "/admin/config", other), f"{key} shown in settings")
    api("PUT", f"/admin/users/{admin['id']}/permissions", other, {"permissions": ["view_news"]}, 400)
    sql("INSERT INTO admin_permissions (user_id, permission) VALUES (CAST(:u AS uuid), 'manage_food')", u=admin["id"])
    api("GET", "/admin/food/summary", admin, status=403)


def check_live_and_access_are_separate():
    owner, a, b = the_owner(), person(), person()
    save(owner, news=(True, []))
    expect(live() == (True, False), "news only")
    api("GET", "/news")
    api("GET", "/food/kitchens", person("customer"), status=404)
    out = save(owner, news=(False, [a["id"]]), food=(True, [b["id"], owner["id"]]))
    expect(live() == (False, True), "food only")
    api("GET", "/news", status=404)
    api("GET", "/food/kitchens", person("customer"))
    expect(perms(a) == set(NEWS) and perms(b) == set(FOOD), "one section each")
    api("GET", "/admin/news", a)
    api("GET", "/admin/food/summary", a, status=403)
    api("GET", "/admin/sections", a, status=403)
    shown = {x["id"]: x["sections"] for x in out["admins"]}
    expect(shown[owner["id"]] == ["news", "food"] and shown[a["id"]] == ["news"] and shown[b["id"]] == ["food"], f"{shown}")
    save(owner)
    expect(perms(a) == perms(b) == set() and live() == (False, False), "all taken back")
    log = one("SELECT COUNT(*) AS n FROM security_audit_log WHERE action = 'section_access' AND status = 'success' AND actor_id = CAST(:u AS uuid)", u=owner["id"])
    expect(log["n"] == 3, "every change is in the security log")
    # Only active Super Admins can be let in.
    save(owner, 400, food=(False, [person("admin")["id"]]))
    sql("UPDATE users SET blocked = TRUE WHERE id = CAST(:u AS uuid)", u=a["id"])
    save(owner, 400, news=(False, [a["id"]]))


def check_authenticator_code_is_needed():
    owner = the_owner()
    api("PUT", "/admin/sections", owner, {"news": {"live": True, "admins": []}, "food": {"live": True, "admins": []}}, 422)
    code = fresh_code(owner)
    save(owner, code=code, news=(True, []))
    save(owner, 400, code=code, food=(True, []))
    expect(live() == (True, False), "a used code worked again")
    wrong = "000000" if pyotp.TOTP(SECRET).now() != "000000" else "111111"
    for i in range(4):
        save(owner, 429 if i == 3 else 400, code=wrong, food=(True, []))
    save(owner, 429, food=(True, []))
    expect(live() == (True, False), "locked after too many wrong codes")


def check_owner_without_the_app_cannot_change_anything():
    owner = the_owner(with_app=False)
    expect(api("GET", "/admin/sections", owner)["authenticator_ready"] is False, "not ready")
    save(owner, 400, code="123456", news=(True, []))
    expect(live() == (False, False), "changed without the app")


if __name__ == "__main__":
    name = sys.argv[1]
    sql("DELETE FROM platform_settings WHERE key IN ('news_live', 'food_live', 'news_admins', 'food_admins')")
    sql("UPDATE users SET email = 'old-' || id || '@example.com', totp_enabled_at = NULL, totp_secret_enc = NULL WHERE lower(email) = :e", e=settings.section_owner_email)
    globals()[f"check_{name}"]()
    print(f"PASS {name}")
