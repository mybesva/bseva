"""A From address the mail server refuses (Zoho 550 5.7.1 "Sender is not allowed to relay") falls back to the
signed-in mailbox, and permanent refusals are not retried."""
import smtplib

import pytest

from app import booking_finalize
from app.mail import smtp_client
from app.mail.smtp_config import SmtpConfig

CFG = SmtpConfig(host="smtp.example", port=587, username="admin@b-seva.com", password="x", from_email="admin@b-seva.com", from_name="B-Seva")
RELAY = smtplib.SMTPDataError(550, b"5.7.1 Sender is not allowed to relay emails")


class FakeSmtp:
    """Refuses any From that is not an allowed address; records what was sent."""

    allowed = {"admin@b-seva.com"}
    error: Exception | None = None
    sent: list = []
    connections = 0

    def __init__(self, *a, **k):
        FakeSmtp.connections += 1

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def starttls(self):
        pass

    def login(self, *a):
        pass

    def send_message(self, msg):
        if FakeSmtp.error is not None:
            raise FakeSmtp.error
        sender = msg["From"].rpartition("<")[2].strip(">").strip()
        if sender not in FakeSmtp.allowed:
            raise RELAY
        FakeSmtp.sent.append(msg)


@pytest.fixture(autouse=True)
def fake_smtp(monkeypatch):
    monkeypatch.setattr(smtp_client, "load_smtp_config", lambda: CFG)
    monkeypatch.setattr(smtp_client.smtplib, "SMTP", FakeSmtp)
    monkeypatch.setattr(smtp_client.time, "sleep", lambda *_: None)
    monkeypatch.delenv("EMAIL_ALLOWLIST", raising=False)
    FakeSmtp.sent, FakeSmtp.error, FakeSmtp.connections = [], None, 0
    FakeSmtp.allowed = {"admin@b-seva.com"}


def _send(**kw):
    return smtp_client.send_email(to="c@example.com", subject="Booking confirmed", text_body="hi", **kw)


def test_refused_sender_falls_back_to_the_mailbox_and_keeps_replies():
    out = _send(from_addr="accounts@b-seva.com")
    assert out["ok"] and out["from"] == "admin@b-seva.com" and out["sender_fallback"] == "accounts@b-seva.com"
    msg = FakeSmtp.sent[0]
    assert "admin@b-seva.com" in msg["From"] and msg["Reply-To"] == "accounts@b-seva.com"


def test_explicit_reply_to_is_kept_on_fallback():
    _send(from_addr="accounts@b-seva.com", reply_to="help@b-seva.com")
    assert FakeSmtp.sent[0]["Reply-To"] == "help@b-seva.com"


def test_allowed_sender_is_used_as_is():
    FakeSmtp.allowed = {"admin@b-seva.com", "accounts@b-seva.com"}
    out = _send(from_addr="accounts@b-seva.com")
    assert out["ok"] and out["from"] == "accounts@b-seva.com" and "sender_fallback" not in out
    assert FakeSmtp.sent[0]["Reply-To"] is None


def test_mailbox_itself_refused_is_permanent_and_not_retried():
    FakeSmtp.allowed = set()
    out = _send()
    assert not out["ok"] and out["permanent"] is True
    assert FakeSmtp.connections == 1


def test_temporary_failure_is_retried_and_not_permanent():
    FakeSmtp.error = smtplib.SMTPServerDisconnected("connection lost")
    out = _send()
    assert not out["ok"] and out["permanent"] is False
    assert FakeSmtp.connections == smtp_client.MAX_ATTEMPTS


@pytest.mark.parametrize(
    "error, refused, permanent",
    [
        (RELAY, True, True),
        (smtplib.SMTPSenderRefused(553, b"not owned by user", "x@y"), True, True),
        (smtplib.SMTPDataError(554, b"message rejected as spam"), False, True),
        (smtplib.SMTPDataError(451, b"try again later"), False, False),
        (smtplib.SMTPAuthenticationError(535, b"bad login"), False, True),
        (smtplib.SMTPServerDisconnected("gone"), False, False),
    ],
)
def test_error_classification(error, refused, permanent):
    assert smtp_client.sender_refused(error) is refused
    assert smtp_client.permanent_failure(error) is permanent


def test_confirmation_email_permanent_failure_stops_retries(monkeypatch):
    from app import email_service

    monkeypatch.setattr(booking_finalize, "confirmation_email_payload", lambda db, b: {"to": "c@example.com"})
    monkeypatch.setattr(email_service, "send_booking_preparation_email", lambda **kw: {"ok": False, "status": "failed", "error": "550", "permanent": True})
    with pytest.raises(booking_finalize.PermanentFailure):
        booking_finalize._do_confirmation_email(None, {})
    monkeypatch.setattr(email_service, "send_booking_preparation_email", lambda **kw: {"ok": False, "status": "failed", "error": "timeout", "permanent": False})
    with pytest.raises(RuntimeError) as e:
        booking_finalize._do_confirmation_email(None, {})
    assert not isinstance(e.value, booking_finalize.PermanentFailure)
