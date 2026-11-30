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
    """Holds the login_methods JSON like platform_settings would."""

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


@pytest.fixture
def widgets(monkeypatch):
    monkeypatch.setattr(settings, "msg91_authkey", "test-authkey")
    monkeypatch.setattr(settings, "msg91_otp_widget_whatsapp", "wa-widget")
    monkeypatch.setattr(settings, "msg91_otp_widget_sms", "")


def test_defaults_email_and_password_on_phone_channels_off():
    assert lm.saved(_SettingsDB()) == {"email_otp": True, "whatsapp_otp": False, "sms_otp": False, "password": True}


def test_phone_channel_offered_only_when_switch_on_and_widget_configured(widgets):
    db = _SettingsDB({"email_otp": True, "whatsapp_otp": True, "sms_otp": True, "password": True})
    eff = lm.effective(db)
    assert eff["whatsapp_otp"] is True
    assert eff["sms_otp"] is False  # switch on, but no SMS widget id


def test_save_refuses_turning_every_method_off(monkeypatch):
    monkeypatch.setattr("app.sensitive_auth.log_event", lambda *a, **k: None)
    db = _SettingsDB({"email_otp": True, "whatsapp_otp": False, "sms_otp": False, "password": False})
    with pytest.raises(lm.LoginMethodsError):
        lm.save(db, "email_otp", False, {"id": "00000000-0000-0000-0000-000000000001"}, None)
    assert db.writes == []
    out = lm.save(db, "password", True, {"id": "00000000-0000-0000-0000-000000000001"}, None)
    assert out["password"] is True and db.writes[-1]["password"] is True


def _fake_post(responses, calls):
    def post(url, json=None, headers=None, timeout=None):
        calls.append((url, json, headers))
        status, body = responses.pop(0)
        return httpx.Response(status, json=body, request=httpx.Request("POST", url))

    return post


def test_send_verify_and_identifier_follow_msg91_contract(widgets, monkeypatch):
    calls = []
    monkeypatch.setattr(
        httpx,
        "post",
        _fake_post(
            [
                (200, {"type": "success", "message": "req-123"}),
                (200, {"type": "success", "message": "jwt-abc"}),
                (200, {"type": "success", "message": "919876543210"}),
            ],
            calls,
        ),
    )
    assert msg91_otp.send_otp("whatsapp", "9876543210") == "req-123"
    assert msg91_otp.verify_otp("whatsapp", "req-123", "123456") == "jwt-abc"
    assert msg91_otp.verified_identifier("jwt-abc") == "919876543210"
    assert [c[0].rsplit("/", 1)[1] for c in calls] == ["sendOtp", "verifyOtp", "verifyAccessToken"]
    assert calls[0][1] == {"widgetId": "wa-widget", "identifier": "919876543210"}
    assert calls[1][1] == {"widgetId": "wa-widget", "reqId": "req-123", "otp": "123456"}
    assert calls[2][1] == {"access-token": "jwt-abc"}
    assert all(c[2]["authkey"] == "test-authkey" for c in calls)


def test_wrong_code_reported_with_http_200_is_invalid_otp(widgets, monkeypatch):
    monkeypatch.setattr(httpx, "post", _fake_post([(200, {"type": "error", "message": "OTP not match"})], []))
    with pytest.raises(msg91_otp.Msg91OtpError) as err:
        msg91_otp.verify_otp("whatsapp", "req-123", "000000")
    assert err.value.kind == "invalid_otp"


def test_verification_limit_and_unreachable_service(widgets, monkeypatch):
    monkeypatch.setattr(httpx, "post", _fake_post([(200, {"type": "error", "message": "Verification Limit Exceeded"})], []))
    with pytest.raises(msg91_otp.Msg91OtpError) as err:
        msg91_otp.verify_otp("whatsapp", "req-123", "000000")
    assert err.value.kind == "limit"

    def boom(*a, **k):
        raise httpx.ConnectError("down")

    monkeypatch.setattr(httpx, "post", boom)
    with pytest.raises(msg91_otp.Msg91OtpError) as err:
        msg91_otp.send_otp("whatsapp", "9876543210")
    assert err.value.kind == "unavailable"


def test_unconfigured_channel_never_calls_msg91(widgets, monkeypatch):
    monkeypatch.setattr(httpx, "post", lambda *a, **k: pytest.fail("must not call MSG91"))
    with pytest.raises(msg91_otp.Msg91OtpError) as err:
        msg91_otp.send_otp("sms", "9876543210")
    assert err.value.kind == "config"
