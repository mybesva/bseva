"""Fallback channel for verification codes: a second channel (email or the WhatsApp widget) customers and pujaris
can ask for when a code doesn't arrive on the main one. Super Admin only, MPIN, audited."""
import json

import pytest
from fastapi import HTTPException

from app import login_methods as lm
from app.config import settings

ACTOR = {"id": "00000000-0000-0000-0000-000000000001"}


class _Row:
    def __init__(self, value):
        self.value = value

    def first(self):
        return None if self.value is None else (self.value,)


class _DB:
    def __init__(self, values=None):
        self.values, self.writes = dict(values or {}), []

    def execute(self, statement, params=None):
        sql = str(statement)
        if sql.strip().startswith("SELECT value FROM platform_settings"):
            return _Row(self.values.get(params["k"]))
        if "INSERT INTO platform_settings" in sql:
            self.values[params["k"]] = json.loads(params["v"])
            self.writes.append((params["k"], self.values[params["k"]]))
        return _Row(None)

    def commit(self):
        pass

    def rollback(self):
        pass


@pytest.fixture
def widget(monkeypatch):
    monkeypatch.setattr(settings, "msg91_otp_widget_id", "wa-widget")
    monkeypatch.setattr(settings, "msg91_otp_widget_token", "widget-token")


@pytest.fixture
def events(monkeypatch):
    seen = []
    monkeypatch.setattr("app.sensitive_auth.log_event", lambda db, actor, action, status, **k: seen.append((action, k.get("reason"))))
    return seen


def test_no_fallback_by_default():
    db = _DB()
    assert lm.saved_fallback(db) is None and lm.fallback(db) is None
    assert lm.allowed(db, "email") and not lm.allowed(db, "widget")
    assert lm.public_flags(db)["otp_fallback"] is None


def test_widget_main_email_fallback_both_allowed(widget, events):
    db = _DB({"otp_channel": "widget"})
    assert lm.save_fallback(db, "email", ACTOR, None) == "email"
    assert lm.fallback(db) == "email"
    assert lm.allowed(db, "widget") and lm.allowed(db, "email")
    assert lm.public_flags(db) == {"otp_channel": "widget", "otp_fallback": "email", "login_code": False}
    assert events == [("otp_fallback_change", "Fallback: None -> Email OTP")]


def test_email_main_widget_fallback_vice_versa(widget, events):
    db = _DB()
    lm.save_fallback(db, "widget", ACTOR, None)
    assert lm.effective(db) == "email" and lm.fallback(db) == "widget"
    assert lm.allowed(db, "widget")


def test_fallback_cannot_be_the_main_channel_or_unavailable(events):
    db = _DB({"otp_channel": "email"})
    with pytest.raises(lm.OtpChannelError):
        lm.save_fallback(db, "email", ACTOR, None)
    for channel in ("whatsapp", "sms"):
        with pytest.raises(lm.OtpChannelError):
            lm.save_fallback(db, channel, ACTOR, None)
    assert db.writes == [] and events == []


def test_fallback_turned_off(widget, events):
    db = _DB({"otp_channel": "widget", "otp_fallback_channel": "email"})
    assert lm.save_fallback(db, None, ACTOR, None) is None
    assert lm.saved_fallback(db) is None and not lm.allowed(db, "email") or lm.effective(db) == "email"
    assert lm.fallback(db) is None
    assert events[-1] == ("otp_fallback_change", "Fallback: Email OTP -> None")


def test_widget_fallback_without_token_is_not_offered(monkeypatch):
    monkeypatch.setattr(settings, "msg91_otp_widget_token", "")
    db = _DB({"otp_channel": "email", "otp_fallback_channel": "widget"})
    assert lm.saved_fallback(db) == "widget"
    assert lm.fallback(db) is None and not lm.allowed(db, "widget")


def test_choosing_the_fallback_as_main_swaps_them(widget, events):
    db = _DB({"otp_channel": "email", "otp_fallback_channel": "widget"})
    lm.save(db, "widget", ACTOR, None)
    assert lm.effective(db) == "widget" and lm.fallback(db) == "email"
    assert events == [("otp_channel_change", "Email OTP -> WhatsApp via Verify widget (MSG91); fallback is now Email OTP")]


class _Req:
    headers = {}
    client = type("C", (), {"host": "127.0.0.1"})()


def test_whatsapp_code_endpoints_follow_main_or_fallback(monkeypatch):
    """The WhatsApp code request is refused only when the widget is neither the main channel nor the fallback."""
    from app.routers import auth
    from app.schemas import PhoneOtpRequestIn

    monkeypatch.setattr(lm, "login_code_enabled", lambda db: True)
    monkeypatch.setattr("app.rate_limit.enforce_otp_request_ip", lambda *a, **k: None)
    call = lambda: auth.request_phone_otp(PhoneOtpRequestIn(phone="7993269669", purpose="register"), _Req(), object())  # noqa: E731

    monkeypatch.setattr(lm, "allowed", lambda db, ch: False)
    with pytest.raises(HTTPException) as e:
        call()
    assert "OTP_CHANNEL_DISABLED" in str(e.value.detail)

    monkeypatch.setattr(lm, "allowed", lambda db, ch: ch == "widget")
    try:
        call()  # gets past the channel check; fails later on the fake DB for an unrelated reason
    except HTTPException as e:
        assert "OTP_CHANNEL_DISABLED" not in str(e.detail)
    except Exception:
        pass


def test_admin_fallback_endpoint_needs_mpin_and_saves(monkeypatch, widget):
    from app.routers import admin_security
    from app.routers.admin_security import OtpFallbackIn

    db = _DB({"otp_channel": "widget"})
    checked = []
    monkeypatch.setattr(admin_security.sa, "check_mpin", lambda db, user, mpin, action: checked.append((mpin, action)))
    monkeypatch.setattr(admin_security.sa, "clear_mpin_failures", lambda *a: None)
    monkeypatch.setattr("app.sensitive_auth.log_event", lambda *a, **k: None)
    monkeypatch.setattr(admin_security, "_otp_channel_view", lambda db: {"fallback": lm.fallback(db)})
    out = admin_security.update_otp_fallback(OtpFallbackIn(channel="email", mpin="1234"), _Req(), ACTOR, db)
    assert checked == [("1234", "otp_fallback_change")]
    assert out == {"fallback": "email"}
    out = admin_security.update_otp_fallback(OtpFallbackIn(channel="none", mpin="1234"), _Req(), ACTOR, db)
    assert out == {"fallback": None}

    def wrong(*a):
        raise HTTPException(403, "Incorrect MPIN")

    monkeypatch.setattr(admin_security.sa, "check_mpin", wrong)
    with pytest.raises(HTTPException):
        admin_security.update_otp_fallback(OtpFallbackIn(channel="email", mpin="0000"), _Req(), ACTOR, db)
    assert lm.saved_fallback(db) is None


def test_admin_fallback_same_as_main_is_400(monkeypatch):
    from app.routers import admin_security
    from app.routers.admin_security import OtpFallbackIn

    db = _DB({"otp_channel": "email"})
    monkeypatch.setattr(admin_security.sa, "check_mpin", lambda *a: None)
    with pytest.raises(HTTPException) as e:
        admin_security.update_otp_fallback(OtpFallbackIn(channel="email", mpin="1234"), _Req(), ACTOR, db)
    assert e.value.status_code == 400


# --- forgot password by WhatsApp -------------------------------------------------------------------

class _ResetDB:
    def __init__(self):
        self.updates = []

    def execute(self, statement, params=None):
        if "UPDATE users SET password_hash" in str(statement):
            self.updates.append(params)
        return _Row(None)

    def commit(self):
        pass

    def rollback(self):
        pass


def _reset_body(token="t"):
    from app.schemas import PhonePasswordResetIn

    return PhonePasswordResetIn(request_token=token, code="123456", new_password="NewPass@123")


def _patch_reset(monkeypatch, user):
    from app.routers import auth

    monkeypatch.setattr(lm, "allowed", lambda db, ch: True)
    monkeypatch.setattr(auth, "_check_otp_verify_ip", lambda *a: None)
    monkeypatch.setattr(auth, "_phone_otp_claims", lambda t: {"pu": "reset", "ph": "9000000101", "rid": "r1", "po": None})
    monkeypatch.setattr(auth, "_check_phone_code", lambda db, ip, claims, code, purpose: claims["ph"] if purpose == claims["pu"] else None)
    monkeypatch.setattr(auth, "_phone_login_user", lambda db, phone, portal: user)
    sent = []
    monkeypatch.setattr("app.account_lifecycle.notify_password_changed", lambda db, u: sent.append(u["id"]))
    return auth, sent


def test_reset_password_with_whatsapp_code(monkeypatch):
    user = {"id": "00000000-0000-0000-0000-0000000000aa", "blocked": False, "account_state": "active", "role": "customer"}
    auth, sent = _patch_reset(monkeypatch, user)
    db = _ResetDB()
    out = auth.reset_password_with_phone_code(_reset_body(), _Req(), db)
    assert out["ok"] is True
    assert len(db.updates) == 1 and db.updates[0]["id"] == user["id"]
    assert db.updates[0]["pw"] != "NewPass@123"  # stored hashed
    assert sent == [user["id"]]


@pytest.mark.parametrize("user", [None, {"id": "x", "blocked": True, "account_state": "active"},
                                  {"id": "x", "blocked": False, "account_state": "deletion_pending"}])
def test_reset_password_refused_for_unknown_blocked_or_inactive(monkeypatch, user):
    auth, sent = _patch_reset(monkeypatch, user)
    db = _ResetDB()
    with pytest.raises(HTTPException) as e:
        auth.reset_password_with_phone_code(_reset_body(), _Req(), db)
    assert e.value.status_code == 400 and db.updates == [] and sent == []


def test_reset_password_refused_when_whatsapp_not_allowed(monkeypatch):
    auth, _ = _patch_reset(monkeypatch, {"id": "x", "blocked": False})
    monkeypatch.setattr(lm, "allowed", lambda db, ch: False)
    with pytest.raises(HTTPException) as e:
        auth.reset_password_with_phone_code(_reset_body(), _Req(), _ResetDB())
    assert e.value.status_code == 403 and "OTP_CHANNEL_DISABLED" in str(e.value.detail)


def test_login_code_cannot_reset_password(monkeypatch):
    """A WhatsApp code requested to sign in (or register) is never accepted for a password reset."""
    from app.routers import auth

    monkeypatch.setattr(lm, "allowed", lambda db, ch: True)
    monkeypatch.setattr(auth, "_check_otp_verify_ip", lambda *a: None)
    monkeypatch.setattr(auth, "_phone_otp_claims", lambda t: {"pu": "login", "ph": "9000000101", "rid": "r1"})
    monkeypatch.setattr("app.rate_limit.record", lambda *a, **k: None)
    with pytest.raises(HTTPException) as e:
        auth.reset_password_with_phone_code(_reset_body(), _Req(), _ResetDB())
    assert e.value.status_code == 401


def test_reset_code_request_does_not_need_code_sign_in(monkeypatch):
    from app.routers import auth
    from app.schemas import PhoneOtpRequestIn

    monkeypatch.setattr(lm, "login_code_enabled", lambda db: False)
    monkeypatch.setattr(lm, "allowed", lambda db, ch: True)
    monkeypatch.setattr("app.rate_limit.enforce_otp_request_ip", lambda *a, **k: None)
    try:
        auth.request_phone_otp(PhoneOtpRequestIn(phone="7993269669", purpose="reset"), _Req(), object())
    except HTTPException as e:
        assert "LOGIN_CODE_DISABLED" not in str(e.detail)
    except Exception:
        pass  # fails later on the fake DB, past the switch
