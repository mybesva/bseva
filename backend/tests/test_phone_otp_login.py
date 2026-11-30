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
    db = _SettingsDB()
    assert lm.save(db, "widget", ACTOR, None) == "widget"
    assert db.writes == ["widget"]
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
