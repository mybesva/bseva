"""App update prompt: version maths, the Admin's minimum-version guard, and the store checks."""
import pytest

from app import app_versions as av


@pytest.fixture
def store(monkeypatch):
    data = {}
    monkeypatch.setattr(av, "get_setting", lambda db, key, default=None: data.get(key, default))
    monkeypatch.setattr(av, "set_setting", lambda db, key, value, user_id=None: data.__setitem__(key, value))
    monkeypatch.setenv("APP_VERSION_SCOPE", "all")
    return data


class _DB:
    def commit(self):
        pass


def test_versions_compare_numerically():
    assert av.compare_versions("1.0.10", "1.0.9") == 1
    assert av.compare_versions("1.0", "1.0.0") == 0
    assert av.compare_versions("1.0.2", "1.0.3") == -1
    assert av.compare_versions("anything", "1.0.3") == 0  # unknown never prompts
    assert av.clean_version("1.0.3 (10)") == "1.0.3"
    assert av.clean_version("10 (1.0.3)") == "1.0.3"


def test_public_info_for_a_live_app(store):
    store[av.LIVE_KEY] = {"customer:ios": {"version": "1.0.4", "checked_at": "t"}}
    store[av.CONFIG_KEY] = {"customer:ios": {"min_version": "1.0.2", "enabled": True, "message": ""}}
    out = av.public_info(_DB(), "com.bseva.app", "ios")
    assert out["latest_version"] == "1.0.4" and out["min_version"] == "1.0.2"
    assert out["store_url"] == "https://apps.apple.com/app/id6833407021" and out["fallback_url"] is None


def test_qa_iphone_goes_to_testflight(store):
    out = av.public_info(_DB(), "com.bseva.pujari.qa", "ios")
    assert out["store_url"].startswith("itms-beta://") and "6841501079" in out["store_url"]
    assert out["fallback_url"] == av.TESTFLIGHT_STORE_URL


def test_android_goes_to_play(store):
    out = av.public_info(_DB(), "com.bseva.admin.qa", "android")
    assert out["store_url"] == "https://play.google.com/store/apps/details?id=com.bseva.admin.qa"


def test_switched_off_or_unknown_app_gets_no_prompt(store):
    store[av.LIVE_KEY] = {"customer:android": {"version": "1.0.4"}}
    store[av.CONFIG_KEY] = {"customer:android": {"min_version": "1.0.4", "enabled": False}}
    off = av.public_info(_DB(), "com.bseva.app", "android")
    assert off["latest_version"] is None and off["min_version"] is None
    unknown = av.public_info(_DB(), "com.someone.else", "android")
    assert unknown["app"] is None and unknown["latest_version"] is None


def test_minimum_cannot_be_above_the_live_version(store):
    store[av.LIVE_KEY] = {"pujari:android": {"version": "1.0.3"}}
    with pytest.raises(ValueError, match="higher than the version live"):
        av.update_rule(_DB(), "pujari:android", "1.0.4", True, "", "u1")
    saved = av.update_rule(_DB(), "pujari:android", "1.0.3", True, " Please update ", "u1")
    assert saved == {"min_version": "1.0.3", "enabled": True, "message": "Please update"}


def test_minimum_needs_a_known_live_version_and_a_real_version(store):
    with pytest.raises(ValueError, match="not known yet"):
        av.update_rule(_DB(), "admin:ios", "1.0.1", True, "", "u1")
    store[av.LIVE_KEY] = {"admin:ios": {"version": "1.0.2"}}
    with pytest.raises(ValueError, match="like 1.0.3"):
        av.update_rule(_DB(), "admin:ios", "latest", True, "", "u1")
    assert av.update_rule(_DB(), "admin:ios", "", False, None, "u1")["min_version"] is None


def test_scope_limits_apps(monkeypatch, store):
    monkeypatch.setenv("APP_VERSION_SCOPE", "live")
    assert av.scope_apps() == av.LIVE_APPS
    with pytest.raises(ValueError):
        av.update_rule(_DB(), "customer_qa:ios", "1.0.0", True, "", "u1")
    monkeypatch.setenv("APP_VERSION_SCOPE", "qa")
    assert av.scope_apps() == av.QA_APPS


class _Exec:
    def __init__(self, value):
        self.value = value

    def execute(self):
        return self.value


class _Play:
    """Fake androidpublisher client returning one track."""

    def __init__(self, releases):
        self.releases = releases

    def edits(self):
        return self

    def insert(self, **kw):
        return _Exec({"id": "e1"})

    def delete(self, **kw):
        return _Exec({})

    def tracks(self):
        return self

    def get(self, **kw):
        return _Exec({"releases": self.releases})


def test_play_counts_only_completed_releases():
    out = av.play_versions(_Play([
        {"name": "1.0.3 (10)", "versionCodes": ["10"], "status": "completed"},
        {"name": "1.0.4 (11)", "versionCodes": ["11"], "status": "inProgress", "userFraction": 0.2},
    ]), "com.bseva.app", "production")
    assert out["version"] == "1.0.3" and out["build"] == "10"
    assert "rolling out (20%)" in out["detail"]
    assert av.play_versions(_Play([{"name": "1.0.4", "versionCodes": ["11"], "status": "draft"}]), "p", "internal")["status"] == "not_found"


def test_failed_check_keeps_last_known_version(monkeypatch, store):
    monkeypatch.setenv("APP_VERSION_SCOPE", "live")
    store[av.LIVE_KEY] = {"customer:ios": {"version": "1.0.3", "checked_at": "old"}}

    def boom(bundle):
        raise RuntimeError("network down")

    monkeypatch.setattr(av, "app_store_version", boom)
    monkeypatch.setattr(av, "testflight_version", lambda apple_id: {"status": "not_configured", "detail": "no key"})
    monkeypatch.setattr(av, "_play_service", lambda: None)
    av.refresh_live_versions(_DB())
    row = store[av.LIVE_KEY]["customer:ios"]
    assert row["version"] == "1.0.3" and row["status"] == "error"
    assert store[av.LIVE_KEY]["customer:android"]["status"] == "not_configured"


def test_new_store_version_is_saved(monkeypatch, store):
    monkeypatch.setenv("APP_VERSION_SCOPE", "live")
    monkeypatch.setattr(av, "app_store_version", lambda bundle: {"status": "ok", "version": "1.0.4"})
    monkeypatch.setattr(av, "testflight_version", lambda apple_id: {"status": "ok", "version": "1.0.2", "build": "5"})
    monkeypatch.setattr(av, "_play_service", lambda: _Play([{"name": "1.0.4 (11)", "versionCodes": ["11"], "status": "completed"}]))
    av.refresh_live_versions(_DB())
    live = store[av.LIVE_KEY]
    assert live["customer:ios"]["version"] == "1.0.4"
    assert live["admin:ios"] == {**live["admin:ios"], "version": "1.0.2", "build": "5"}
    assert live["pujari:android"]["version"] == "1.0.4" and live["pujari:android"]["build"] == "11"
