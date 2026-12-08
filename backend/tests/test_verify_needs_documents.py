"""Admin Verify (approve) is refused until the pujari's required documents are uploaded: Aadhaar always, the driving
licence when they said they have one. Other statuses (reject, correction) are never blocked."""
import pytest
from fastapi import HTTPException

from app.routers import admin
from app.schemas import VerifyPujariIn

PID = "00000000-0000-0000-0000-0000000000bb"
ADMIN = {"id": "00000000-0000-0000-0000-000000000001", "role": "super_admin"}


class _Rows:
    def __init__(self, rows):
        self.rows = rows

    def mappings(self):
        return self

    def first(self):
        return self.rows[0] if self.rows else None

    def all(self):
        return self.rows


class _DB:
    def __init__(self, licence_type=None, docs=(), complete=True):
        self.profile = {"profile_complete": complete, "verification_status": "pending", "licence_type": licence_type}
        self.docs = list(docs)
        self.updates = []
        self.committed = False

    def execute(self, statement, params=None):
        sql = str(statement)
        if "FROM pujari_profiles WHERE user_id" in sql and sql.strip().startswith("SELECT"):
            return _Rows([self.profile])
        if "FROM pujari_documents" in sql:
            return _Rows([(d,) for d in self.docs])
        if "UPDATE pujari_profiles" in sql:
            self.updates.append(params)
        return _Rows([])

    def commit(self):
        self.committed = True


def _verify(db, status="approved"):
    return admin.verify_pujari(PID, VerifyPujariIn(verification_status=status), ADMIN, db)


def test_cannot_approve_without_aadhaar():
    db = _DB(docs=["certificate"])
    with pytest.raises(HTTPException) as e:
        _verify(db)
    assert e.value.status_code == 400 and "Aadhaar" in e.value.detail
    assert db.updates == [] and not db.committed


def test_approves_with_aadhaar():
    db = _DB(docs=["identity"])
    assert _verify(db) == {"ok": True}
    assert db.updates and db.updates[0]["st"] == "approved"


def test_licence_needed_when_they_have_one():
    db = _DB(licence_type="driving_licence", docs=["identity"])
    with pytest.raises(HTTPException) as e:
        _verify(db)
    assert "driving licence" in e.value.detail
    assert _verify(_DB(licence_type="driving_licence", docs=["identity", "driving_licence"])) == {"ok": True}


def test_aadhaar_message_comes_first_when_both_missing():
    with pytest.raises(HTTPException) as e:
        _verify(_DB(licence_type="cab_commercial", docs=[]))
    assert "Aadhaar" in e.value.detail


@pytest.mark.parametrize("status", ["rejected", "correction_required", "under_review", "pending"])
def test_other_statuses_are_not_blocked(status):
    assert _verify(_DB(docs=[]), status) == {"ok": True}


def test_incomplete_profile_still_refused_with_documents():
    with pytest.raises(HTTPException) as e:
        _verify(_DB(docs=["identity"], complete=False))
    assert "incomplete" in e.value.detail
