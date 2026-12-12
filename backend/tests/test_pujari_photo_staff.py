"""Admin and Head Pujari can load a pujari's profile photo; a missing or foreign file is a plain 404."""
from uuid import UUID

import pytest
from fastapi import HTTPException

from app.routers import admin_pujari, ops

PID = "00000000-0000-0000-0000-0000000000bb"


class _DB:
    def __init__(self, path):
        self.path = path
        self.params = None

    def execute(self, statement, params=None):
        assert "profile_photo_path" in str(statement)
        self.params = params
        return self

    def scalar(self):
        return self.path


@pytest.fixture
def served(monkeypatch):
    calls = []

    def fake_file_response(path, filename=None):
        calls.append((path, filename))
        return {"path": path, "filename": filename}

    monkeypatch.setattr(admin_pujari, "file_response", fake_file_response)
    return calls


def test_admin_gets_photo(served):
    db = _DB(f"{PID}/profile.jpg")
    out = admin_pujari.admin_pujari_photo(UUID(PID), user={"role": "admin"}, db=db)
    assert out == {"path": f"{PID}/profile.jpg", "filename": "profile.jpg"}
    assert db.params == {"id": PID}


def test_head_pujari_gets_photo(served):
    out = ops.head_pujari_photo(UUID(PID), user={"role": "head_pujari"}, db=_DB(f"{PID}/profile.png"))
    assert out["path"] == f"{PID}/profile.png"


def test_no_photo_is_404(served):
    with pytest.raises(HTTPException) as e:
        admin_pujari.admin_pujari_photo(UUID(PID), user={}, db=_DB(None))
    assert e.value.status_code == 404
    assert served == []


def test_file_outside_pujari_folder_is_404(served):
    with pytest.raises(HTTPException) as e:
        admin_pujari.admin_pujari_photo(UUID(PID), user={}, db=_DB("someone-else/profile.jpg"))
    assert e.value.status_code == 404
    assert served == []


def test_file_missing_in_storage_is_404(monkeypatch):
    def gone(path, filename=None):
        raise HTTPException(404, "File missing")

    monkeypatch.setattr(admin_pujari, "file_response", gone)
    with pytest.raises(HTTPException) as e:
        admin_pujari.admin_pujari_photo(UUID(PID), user={}, db=_DB(f"{PID}/profile.jpg"))
    assert e.value.status_code == 404 and e.value.detail == "No profile photo"


def test_storage_outage_is_not_hidden(monkeypatch):
    def down(path, filename=None):
        raise HTTPException(502, "Storage download failed")

    monkeypatch.setattr(admin_pujari, "file_response", down)
    with pytest.raises(HTTPException) as e:
        admin_pujari.admin_pujari_photo(UUID(PID), user={}, db=_DB(f"{PID}/profile.jpg"))
    assert e.value.status_code == 502
