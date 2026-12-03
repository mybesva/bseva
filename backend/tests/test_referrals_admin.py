import pytest

from app.referrals_admin import attach_referral_summary, referral_details


class _Rows(list):
    def mappings(self):
        return self

    def first(self):
        return self[0] if self else None

    def all(self):
        return list(self)


class _FakeDB:
    """Answers the two summary queries: counts per referrer, then referrer per referee."""

    def __init__(self, counts, referrers):
        self.counts, self.referrers, self.calls = counts, referrers, []

    def execute(self, statement, params=None):
        sql = str(statement)
        self.calls.append((sql, params))
        if "COUNT(*)" in sql:
            return _Rows(self.counts)
        return _Rows(self.referrers)


def test_summary_adds_count_and_referrer_and_defaults():
    db = _FakeDB(
        counts=[("a", 3)],
        referrers=[{"referee_id": "b", "id": "a", "public_id": "PUJ-A", "name": "Asha"}],
    )
    items = attach_referral_summary(db, [{"id": "a"}, {"id": "b"}, {"id": "c"}], "pujari")
    assert items[0]["referred_count"] == 3 and items[0]["referred_by"] is None
    assert items[1]["referred_count"] == 0
    assert items[1]["referred_by"] == {"id": "a", "public_id": "PUJ-A", "name": "Asha"}
    assert items[2] == {"id": "c", "referred_count": 0, "referred_by": None}
    assert all(p["scope"] == "pujari" for _, p in db.calls)


def test_summary_skips_queries_for_empty_page():
    db = _FakeDB([], [])
    assert attach_referral_summary(db, [], "customer") == []
    assert db.calls == []


def test_unknown_scope_is_rejected():
    with pytest.raises(ValueError):
        attach_referral_summary(_FakeDB([], []), [{"id": "a"}], "admin")
    with pytest.raises(ValueError):
        referral_details(_FakeDB([], []), "a", "head_pujari")
