"""Per-puja minimum booking notice (Lead Hours): Super Admin + MPIN only, audited, never changed by the normal save."""
import inspect

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app import rbac, sensitive_auth as sa
from app.routers import admin

SUPER = {"id": "00000000-0000-0000-0000-000000000001", "role": "super_admin", "name": "Owner", "email": "o@x.test"}
SERVICE_ID = "00000000-0000-0000-0000-0000000000aa"


class _Result:
    def __init__(self, row):
        self.row = row

    def mappings(self):
        return self

    def first(self):
        return self.row


class _Db:
    def __init__(self, row):
        self.row = row
        self.sql = []
        self.commits = 0

    def execute(self, stmt, params=None):
        self.sql.append((str(stmt), params or {}))
        return _Result(self.row if "SELECT" in str(stmt) else None)

    def commit(self):
        self.commits += 1

    def rollback(self):
        pass


class _Request:
    headers = {}
    client = type("C", (), {"host": "127.0.0.1"})()


def _route(path, method):
    for r in admin.router.routes:
        if r.path == path and method in r.methods:
            return r
    raise AssertionError(f"route {method} {path} missing")


def test_only_super_admin_can_reach_the_endpoint():
    route = _route("/admin/services/{service_id}/lead-hours", "PUT")
    deps = [d.call for d in route.dependant.dependencies]
    assert rbac.require_super_admin in deps


@pytest.mark.parametrize("hours", [0, -1, 721])
def test_hours_outside_1_to_720_are_refused(hours):
    with pytest.raises(ValidationError):
        admin.ServiceLeadHoursIn(lead_hours=hours, mpin="482913")


def test_mpin_is_required():
    with pytest.raises(ValidationError):
        admin.ServiceLeadHoursIn(lead_hours=2)


def test_wrong_mpin_changes_nothing(monkeypatch):
    def wrong(*_a, **_k):
        raise HTTPException(400, "Incorrect MPIN")

    monkeypatch.setattr(sa, "check_mpin", wrong)
    db = _Db({"slug": "ganapathi-puja", "booking_lead_hours": 48})
    with pytest.raises(HTTPException):
        admin.set_service_lead_hours(SERVICE_ID, admin.ServiceLeadHoursIn(lead_hours=2, mpin="000000"), _Request(), user=SUPER, db=db)
    assert not any("UPDATE services" in s for s, _ in db.sql)
    assert db.commits == 0


def test_correct_mpin_saves_and_audits(monkeypatch):
    seen = {}
    monkeypatch.setattr(sa, "check_mpin", lambda db, user, mpin, action, **k: seen.setdefault("action", action))
    monkeypatch.setattr(sa, "clear_mpin_failures", lambda db, uid: seen.setdefault("cleared", uid))
    logged = []
    monkeypatch.setattr(sa, "log_event", lambda db, actor, action, status, **k: logged.append((action, status, k)))
    db = _Db({"slug": "ganapathi-puja", "booking_lead_hours": 48})

    out = admin.set_service_lead_hours(SERVICE_ID, admin.ServiceLeadHoursIn(lead_hours=2, mpin="482913"), _Request(), user=SUPER, db=db)

    assert out == {"ok": True, "booking_lead_hours": 2, "previous": 48}
    updates = [(s, p) for s, p in db.sql if "UPDATE services" in s]
    assert len(updates) == 1 and updates[0][1] == {"h": 2, "id": SERVICE_ID}
    assert seen == {"action": "service_lead_hours_change", "cleared": SUPER["id"]}
    assert logged and logged[0][0] == "service_lead_hours_change" and logged[0][1] == "success"
    assert logged[0][2]["reason"] == "ganapathi-puja: 48h -> 2h"
    assert "482913" not in repr(logged)
    assert db.commits == 1


def test_unknown_service_is_404(monkeypatch):
    monkeypatch.setattr(sa, "check_mpin", lambda *a, **k: None)
    with pytest.raises(HTTPException) as e:
        admin.set_service_lead_hours(SERVICE_ID, admin.ServiceLeadHoursIn(lead_hours=2, mpin="482913"), _Request(), user=SUPER, db=_Db(None))
    assert e.value.status_code == 404


def test_normal_puja_save_never_writes_lead_hours():
    for fn in (admin.update_service, admin.create_service):
        assert "booking_lead_hours" not in inspect.getsource(fn)
