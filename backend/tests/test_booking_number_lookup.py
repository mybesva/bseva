"""GET /bookings/{ref} accepts a UUID or a booking number; a booking number must never be cast to uuid."""
import pytest
from fastapi import HTTPException

import app.rbac as rbac
from app.routers.lifecycle import get_booking


class _Result:
    def first(self):
        return None

    def mappings(self):
        return self


class _RecordingDB:
    def __init__(self):
        self.sql: list[str] = []

    def execute(self, statement, params=None):
        self.sql.append(str(statement))
        return _Result()


@pytest.mark.parametrize("role", ["admin", "customer"])
def test_booking_number_lookup_never_casts_to_uuid(monkeypatch, role):
    monkeypatch.setattr(rbac, "has_permission", lambda *a, **k: True)
    db = _RecordingDB()
    with pytest.raises(HTTPException) as err:
        get_booking("BSV-261117-192D2F57", user={"id": "u1", "role": role}, db=db)
    assert err.value.status_code == 404
    assert db.sql and all("AS uuid" not in s for s in db.sql)
    assert any("booking_number = :" in s for s in db.sql)


def test_uuid_lookup_still_uses_id(monkeypatch):
    monkeypatch.setattr(rbac, "has_permission", lambda *a, **k: True)
    db = _RecordingDB()
    with pytest.raises(HTTPException):
        get_booking("0b3c6f1e-5a2d-4c1b-9e7f-2a4d6c8e0f12", user={"id": "u1", "role": "admin"}, db=db)
    assert any("b.id = CAST(:ref AS uuid)" in s for s in db.sql)
