import httpx
import pytest

from app import login_methods as lm
from app import msg91_otp
from app.config import settings


class _Row:
    def __init__(self, value):
        self.value = value

    def first(self):
        return None if self.value is None else (self.value,)


class _SettingsDB:
    """Holds the otp_channel JSON like platform_settings would."""

    def __init__(self, value=None):
        self.value, self.writes = value, []

    def execute(self, statement, params=None):
        sql = str(statement)
        if sql.strip().startswith("SELECT value FROM platform_settings"):
            return _Row(self.value)
        if "INSERT INTO platform_settings" in sql:
            import json

            self.value = json.loads(params["v"])
            self.writes.append(self.value)
        return _Row(None)

    def commit(self):
        pass

    def rollback(self):
        pass


ACTOR = {"id": "00000000-0000-0000-0000-000000000001"}


@pytest.fixture
def widget(monkeypatch):
    monkeypatch.setattr(settings, "msg91_otp_widget_id", "wa-widget")
    monkeypatch.setattr(settings, "msg91_otp_widget_token", "widget-token")


@pytest.fixture
def no_widget_token(monkeypatch):
    monkeypatch.setattr(settings, "msg91_otp_widget_token", "")


@pytest.fixture
def quiet_audit(monkeypatch):
    monkeypatch.setattr("app.sensitive_auth.log_event", lambda *a, **k: None)


def test_default_channel_is_email():
    assert lm.saved(_SettingsDB()) == "email"
    assert lm.effective(_SettingsDB()) == "email"


def test_whatsapp_and_sms_cannot_be_chosen_yet(quiet_audit):
    db = _SettingsDB()
    for channel in ("whatsapp", "sms"):
        with pytest.raises(lm.OtpChannelError):
            lm.save(db, channel, ACTOR, None)
    assert db.writes == []


def test_widget_chosen_and_used_when_configured(widget, quiet_audit):
    db = _KeyedSettingsDB()
    assert lm.save(db, "widget", ACTOR, None) == "widget"
    assert db.writes == [("otp_channel", "widget")]
    assert lm.effective(db) == "widget"
    assert lm.save(db, "widget", ACTOR, None) == "widget" and len(db.writes) == 1  # unchanged: nothing written


def test_widget_without_token_falls_back_to_email(no_widget_token):
    assert lm.effective(_SettingsDB("widget")) == "email"


def _fake_post(responses, calls):
    def post(url, json=None, headers=None, timeout=None):
        calls.append((url, json, headers))
        status, body = responses.pop(0)
        return httpx.Response(status, json=body, request=httpx.Request("POST", url))

    return post


def test_send_and_verify_use_widget_token(widget, monkeypatch):
    calls = []
    monkeypatch.setattr(
        httpx,
        "post",
        _fake_post([(200, {"type": "success", "message": "req-123"}), (200, {"type": "success", "message": "jwt"})], calls),
    )
    assert msg91_otp.send_otp("9876543210") == "req-123"
    msg91_otp.verify_otp("req-123", "123456")
    assert [c[0].rsplit("/", 1)[1] for c in calls] == ["sendOtp", "verifyOtp"]
    assert calls[0][1] == {"widgetId": "wa-widget", "tokenAuth": "widget-token", "identifier": "919876543210"}
    assert calls[1][1] == {"widgetId": "wa-widget", "tokenAuth": "widget-token", "reqId": "req-123", "otp": "123456"}
    assert all("authkey" not in c[2] for c in calls)


def test_wrong_code_reported_with_http_200_is_invalid_otp(widget, monkeypatch):
    monkeypatch.setattr(httpx, "post", _fake_post([(200, {"type": "error", "message": "OTP not match"})], []))
    with pytest.raises(msg91_otp.Msg91OtpError) as err:
        msg91_otp.verify_otp("req-123", "000000")
    assert err.value.kind == "invalid_otp"


def test_bad_token_is_config_not_wrong_code(widget, monkeypatch):
    monkeypatch.setattr(httpx, "post", _fake_post([(200, {"type": "error", "message": "AuthenticationFailure"})], []))
    with pytest.raises(msg91_otp.Msg91OtpError) as err:
        msg91_otp.verify_otp("req-123", "123456")
    assert err.value.kind == "config"


def test_limit_and_unreachable(widget, monkeypatch):
    monkeypatch.setattr(httpx, "post", _fake_post([(200, {"type": "error", "message": "Verification Limit Exceeded"})], []))
    with pytest.raises(msg91_otp.Msg91OtpError) as err:
        msg91_otp.verify_otp("req-123", "000000")
    assert err.value.kind == "limit"

    def boom(*a, **k):
        raise httpx.ConnectError("down")

    monkeypatch.setattr(httpx, "post", boom)
    with pytest.raises(msg91_otp.Msg91OtpError) as err:
        msg91_otp.send_otp("9876543210")
    assert err.value.kind == "unavailable"


def test_unconfigured_widget_never_calls_msg91(no_widget_token, monkeypatch):
    monkeypatch.setattr(httpx, "post", lambda *a, **k: pytest.fail("must not call MSG91"))
    with pytest.raises(msg91_otp.Msg91OtpError) as err:
        msg91_otp.send_otp("9876543210")
    assert err.value.kind == "config"


# --- Phone lookups match +91XXXXXXXXXX (how numbers are saved) and the bare 10 digits (older accounts) ---


class _CaptureDB:
    def __init__(self):
        self.calls = []

    def execute(self, statement, params=None):
        self.calls.append((str(statement), params or {}))

        class _Result:
            def mappings(self):
                return self

            def first(self):
                return None

        return _Result()


def test_phone_lookup_variants():
    from app.validation_rules import phone_lookup_variants

    assert phone_lookup_variants("7993269669") == ["+917993269669", "7993269669"]
    assert phone_lookup_variants("+14155550100") == ["+14155550100"]


def test_whatsapp_login_lookup_finds_numbers_saved_with_plus91():
    from app.routers.auth import _phone_login_user

    db = _CaptureDB()
    assert _phone_login_user(db, "7993269669", "customer") is None
    sql, params = db.calls[0]
    assert "phone = ANY(:ps)" in sql
    assert params["ps"] == ["+917993269669", "7993269669"]
    assert params["roles"] == ["customer"]


@pytest.mark.parametrize("typed", ["7993269669", "+917993269669", "+91 79932 69669", "07993269669"])
def test_password_login_matches_phone_in_either_stored_form(typed):
    from app.routers.auth import login
    from app.schemas import LoginIn

    class _Req:
        headers = {}
        client = type("C", (), {"host": "127.0.0.1"})()

    db = _CaptureDB()
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr("app.rate_limit.is_blocked", lambda *a, **k: False)
        mp.setattr("app.captcha_settings.login_required", lambda *a, **k: False)
        mp.setattr("app.rate_limit.record_failure", lambda *a, **k: None, raising=False)
        try:
            login(LoginIn(identifier=typed, password="x" * 8), _Req(), db)
        except Exception:
            pass  # no account in the fake DB: only the lookup matters here
    sql, params = next(c for c in db.calls if "FROM users WHERE email" in c[0])
    assert params["ps"] == ["+917993269669", "7993269669"]


def test_password_login_with_email_keeps_email_lookup():
    from app.routers.auth import login
    from app.schemas import LoginIn

    class _Req:
        headers = {}
        client = type("C", (), {"host": "127.0.0.1"})()

    db = _CaptureDB()
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr("app.rate_limit.is_blocked", lambda *a, **k: False)
        mp.setattr("app.captcha_settings.login_required", lambda *a, **k: False)
        try:
            login(LoginIn(identifier="a@example.com", password="x" * 8), _Req(), db)
        except Exception:
            pass
    sql, params = next(c for c in db.calls if "FROM users WHERE email" in c[0])
    assert params["id"] == "a@example.com" and params["ps"] == ["a@example.com"]


# --- "Sign in with a code" is a Super Admin switch, off by default; registration codes are not affected ---


class _KeyedSettingsDB(_SettingsDB):
    """platform_settings with several keys."""

    def __init__(self, values=None):
        super().__init__()
        self.values = dict(values or {})

    def execute(self, statement, params=None):
        import json

        sql = str(statement)
        if sql.strip().startswith("SELECT value FROM platform_settings"):
            return _Row(self.values.get(params["k"]))
        if "INSERT INTO platform_settings" in sql:
            self.values[params["k"]] = json.loads(params["v"])
            self.writes.append((params["k"], self.values[params["k"]]))
        return _Row(None)


def test_code_sign_in_is_off_by_default():
    db = _KeyedSettingsDB()
    assert lm.login_code_enabled(db) is False
    assert lm.public_flags(db) == {"otp_channel": "email", "otp_fallback": None, "login_code": False}


def test_code_sign_in_switch_saved_and_audited(monkeypatch):
    events = []
    monkeypatch.setattr("app.sensitive_auth.log_event", lambda db, actor, action, status, **k: events.append((action, k.get("reason"))))
    db = _KeyedSettingsDB()
    assert lm.save_login_code(db, True, ACTOR, None) is True
    assert lm.login_code_enabled(db) is True and lm.public_flags(db)["login_code"] is True
    assert events == [("login_code_change", "Sign in with a code: Off -> On")]
    assert lm.save_login_code(db, True, ACTOR, None) is True and len(events) == 1  # unchanged: nothing written
    assert lm.save_login_code(db, False, ACTOR, None) is False
    assert lm.login_code_enabled(db) is False


def test_only_a_true_value_turns_code_sign_in_on():
    for value in (None, False, "true", 1, "yes"):
        assert lm.login_code_enabled(_KeyedSettingsDB({"login_code_enabled": value})) is False


def test_login_code_endpoints_refused_when_switch_off(monkeypatch):
    from fastapi import HTTPException
    from app.routers import auth
    from app.schemas import OtpRequestIn, OtpVerifyIn, PhoneOtpRequestIn

    class _Req:
        headers = {}
        client = type("C", (), {"host": "127.0.0.1"})()

    monkeypatch.setattr(lm, "login_code_enabled", lambda db: False)
    monkeypatch.setattr(lm, "effective", lambda db: "widget")
    monkeypatch.setattr("app.rate_limit.enforce_otp_request_ip", lambda *a, **k: None)
    calls = [
        lambda: auth.request_otp(OtpRequestIn(email="a@example.com", purpose="login"), _Req(), object()),
        lambda: auth.login_with_otp(OtpVerifyIn(email="a@example.com", code="123456"), _Req(), object()),
        lambda: auth.request_phone_otp(PhoneOtpRequestIn(phone="7993269669", purpose="login"), _Req(), object()),
    ]
    for call in calls:
        with pytest.raises(HTTPException) as e:
            call()
        assert e.value.status_code == 403
        assert "LOGIN_CODE_DISABLED" in str(e.value.detail)


def test_registration_code_not_blocked_by_switch(monkeypatch):
    """With code sign-in off, a WhatsApp registration code request gets past the switch (it fails later, on the
    fake DB, for an unrelated reason)."""
    from fastapi import HTTPException
    from app.routers import auth
    from app.schemas import PhoneOtpRequestIn

    class _Req:
        headers = {}
        client = type("C", (), {"host": "127.0.0.1"})()

    monkeypatch.setattr(lm, "login_code_enabled", lambda db: False)
    monkeypatch.setattr(lm, "effective", lambda db: "widget")
    monkeypatch.setattr("app.rate_limit.enforce_otp_request_ip", lambda *a, **k: None)
    try:
        auth.request_phone_otp(PhoneOtpRequestIn(phone="7993269669", purpose="register"), _Req(), object())
    except HTTPException as e:
        assert "LOGIN_CODE_DISABLED" not in str(e.detail)
    except Exception:
        pass
