"""OTP and other emails carry Date and Message-ID (RFC 5322), and sends are logged with a masked recipient."""
import logging

import pytest

from app.mail import smtp_client


class _FakeSMTP:
    sent = []

    def __init__(self, host, port, timeout=30):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def starttls(self):
        pass

    def login(self, user, password):
        pass

    def send_message(self, msg):
        _FakeSMTP.sent.append(msg)
        return {}


@pytest.fixture
def zoho(monkeypatch):
    for k, v in {
        "ZOHO_SMTP_HOST": "smtp.example.test",
        "ZOHO_SMTP_PORT": "587",
        "ZOHO_SMTP_USERNAME": "admin@b-seva.com",
        "ZOHO_SMTP_PASSWORD": "x",
        "ZOHO_FROM_EMAIL": "admin@b-seva.com",
    }.items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("EMAIL_ALLOWLIST", raising=False)
    monkeypatch.setattr(smtp_client.smtplib, "SMTP", _FakeSMTP)
    _FakeSMTP.sent = []


def test_message_has_date_and_message_id_on_sender_domain(zoho):
    out = smtp_client.send_email(to="kp102@yahoo.com", subject="BSeva Login Verification", text_body="Your OTP: 123456")
    assert out["status"] == "sent"
    msg = _FakeSMTP.sent[0]
    assert msg["Date"]
    assert msg["Message-ID"].startswith("<") and msg["Message-ID"].endswith("@b-seva.com>")


def test_each_message_gets_its_own_message_id(zoho):
    smtp_client.send_email(to="a@example.com", subject="s", text_body="t")
    smtp_client.send_email(to="b@example.com", subject="s", text_body="t")
    assert _FakeSMTP.sent[0]["Message-ID"] != _FakeSMTP.sent[1]["Message-ID"]


def test_sent_log_is_visible_and_masks_the_recipient(zoho, caplog):
    smtp_client.logger.propagate = True  # let caplog see it in the test
    try:
        with caplog.at_level(logging.INFO, logger="bseva.email"):
            smtp_client.send_email(to="kp102@yahoo.com", subject="s", text_body="Your OTP: 123456")
    finally:
        smtp_client.logger.propagate = False
    line = next(r.getMessage() for r in caplog.records if "EMAIL_SENT" in r.getMessage())
    assert "k***@yahoo.com" in line and "kp102@yahoo.com" not in line
    assert "message_id=<" in line
    assert "123456" not in line  # never the OTP
    assert smtp_client.logger.level == logging.INFO


def test_mask_email():
    assert smtp_client.mask_email("Rohit@atmos-water.com") == "R***@atmos-water.com"
    assert smtp_client.mask_email("bad") == "***"
