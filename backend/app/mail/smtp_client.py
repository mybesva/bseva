"""SMTP send with STARTTLS, retries, and safe logging (never log password/OTP)."""
from __future__ import annotations

import logging
import os
import smtplib
import sys
import time
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid
from typing import Any

from app.mail.smtp_config import load_smtp_config, smtp_status as _smtp_status

logger = logging.getLogger("bseva.email")
# The API process sets no logging config, so INFO lines were dropped (only WARNING+ reached the container log)
# and successful sends were invisible. Give this logger its own stdout handler at INFO, without changing the
# level of any other logger.
if not logger.handlers:
    _handler = logging.StreamHandler(sys.stdout)
    _handler.setFormatter(logging.Formatter("%(levelname)s %(name)s %(message)s"))
    logger.addHandler(_handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False


def mask_email(addr: str) -> str:
    """k***@yahoo.com: enough to match a support complaint to a log line without logging full addresses."""
    local, _, domain = (addr or "").partition("@")
    if not domain:
        return "***"
    return f"{local[:1]}***@{domain}"

MAX_ATTEMPTS = 3
RETRY_BACKOFF_SEC = (0.5, 1.5, 3.0)


def smtp_configured() -> bool:
    return load_smtp_config() is not None


def smtp_status() -> dict[str, Any]:
    return _smtp_status()


def _sender_domain(from_addr: str) -> str:
    domain = (from_addr or "").rpartition("@")[2].strip().strip(">").lower()
    return domain or "b-seva.com"


def _smtp_code(e: Exception) -> int | None:
    code = getattr(e, "smtp_code", None)
    return int(code) if isinstance(code, int) else None


def sender_refused(e: Exception) -> bool:
    """The server refused the From address itself, e.g. Zoho's "550 5.7.1 Sender is not allowed to relay emails"
    when From is neither the signed-in mailbox nor one of its send-as aliases."""
    if isinstance(e, smtplib.SMTPSenderRefused):
        return True
    code = _smtp_code(e)
    if code is None or code < 500:
        return False
    detail = str(getattr(e, "smtp_error", b"") or b"")
    detail = detail.lower()
    return "relay" in detail or "sender" in detail


def permanent_failure(e: Exception) -> bool:
    """A refusal that will be the same on every retry (5xx reply, bad login, refused recipient)."""
    if isinstance(e, (smtplib.SMTPAuthenticationError, smtplib.SMTPRecipientsRefused, smtplib.SMTPSenderRefused)):
        return True
    code = _smtp_code(e)
    return code is not None and code >= 500


def recipient_allowed(to_addr: str) -> bool:
    """EMAIL_ALLOWLIST (comma-separated addresses or @domains) limits who non-production
    environments may email. Unset = no restriction (current behaviour)."""
    raw = (os.environ.get("EMAIL_ALLOWLIST") or "").strip()
    if not raw:
        return True
    addr = to_addr.strip().lower()
    for entry in (e.strip().lower() for e in raw.split(",") if e.strip()):
        if entry.startswith("@") and addr.endswith(entry):
            return True
        if addr == entry:
            return True
    return False


def send_email(
    *,
    to: str,
    subject: str,
    text_body: str,
    html_body: str | None = None,
    from_addr: str | None = None,
    from_name: str | None = None,
    reply_to: str | None = None,
    attachments: list[tuple[str, bytes, str]] | None = None,
) -> dict[str, Any]:
    """Send email via Zoho SMTP or return queued stub when not configured."""
    to_addr = (to or "").strip()
    if not to_addr or "@" not in to_addr:
        return {"ok": False, "status": "failed", "error": "invalid_recipient", "to": to, "subject": subject}

    if not recipient_allowed(to_addr):
        logger.info("EMAIL_SUPPRESSED (not in EMAIL_ALLOWLIST) subject=%s", subject)
        return {"ok": True, "status": "suppressed", "to": to_addr, "subject": subject}

    cfg = load_smtp_config()
    if not cfg:
        logger.info("EMAIL_QUEUED (SMTP not configured) to=%s subject=%s", mask_email(to_addr), subject)
        return {
            "ok": True,
            "status": "queued",
            "reason": "SMTP not configured",
            "to": to_addr,
            "subject": subject,
        }

    display_from = from_addr or cfg.from_email
    display_name = from_name if from_name is not None else cfg.from_name
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = formataddr((display_name, display_from)) if display_name else display_from
    msg["To"] = to_addr
    # Required by RFC 5322. smtplib/EmailMessage add neither; Yahoo, Gmail and strict company mail servers
    # penalise or reject mail without them. The Message-ID is also what Zoho's mail logs can be searched by.
    msg["Date"] = formatdate(localtime=False, usegmt=True)
    msg["Message-ID"] = make_msgid(domain=_sender_domain(display_from))
    if reply_to:
        msg["Reply-To"] = reply_to
    msg.set_content(text_body or "")
    if html_body:
        msg.add_alternative(html_body, subtype="html")
    for item in attachments or []:
        filename, data, mime = item
        maintype, _, subtype = (mime or "application/octet-stream").partition("/")
        msg.add_attachment(
            data,
            maintype=maintype or "application",
            subtype=subtype or "octet-stream",
            filename=filename,
        )

    last_error: str | None = None
    permanent = False
    sender_fallback: str | None = None
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            with smtplib.SMTP(cfg.host, cfg.port, timeout=30) as smtp:
                if cfg.use_starttls:
                    smtp.starttls()
                smtp.login(cfg.username, cfg.password)
                smtp.send_message(msg)
            logger.info(
                "EMAIL_SENT to=%s subject=%s message_id=%s attempt=%s",
                mask_email(to_addr),
                subject,
                msg["Message-ID"],
                attempt,
            )
            out = {
                "ok": True,
                "status": "sent",
                "to": to_addr,
                "subject": subject,
                "from": display_from,
                "attempt": attempt,
            }
            if sender_fallback:
                out["sender_fallback"] = sender_fallback
            return out
        except Exception as e:
            last_error = f"{type(e).__name__}: {e}"
            logger.warning(
                "EMAIL_ATTEMPT_FAILED to=%s subject=%s attempt=%s error=%s",
                mask_email(to_addr),
                subject,
                attempt,
                last_error,
            )
            account_from = (cfg.from_email or cfg.username or "").strip()
            if (
                sender_refused(e)
                and not sender_fallback
                and account_from
                and display_from.strip().lower() != account_from.lower()
            ):
                # The configured sender (e.g. accounts@) is not a send-as address of the signed-in mailbox. Send
                # from the mailbox's own address instead, with replies still going to the intended sender, so
                # a sender setting the mail server does not accept cannot stop customer emails.
                logger.warning(
                    "EMAIL_SENDER_REFUSED_FALLBACK subject=%s refused_from=%s using=%s",
                    subject,
                    display_from,
                    account_from,
                )
                sender_fallback = display_from
                if not msg["Reply-To"]:
                    msg["Reply-To"] = display_from
                del msg["From"]
                msg["From"] = formataddr((display_name, account_from)) if display_name else account_from
                display_from = account_from
                continue
            # Auth / permanent failures won't recover on retry
            if permanent_failure(e):
                permanent = True
                break
            if attempt < MAX_ATTEMPTS:
                time.sleep(RETRY_BACKOFF_SEC[min(attempt - 1, len(RETRY_BACKOFF_SEC) - 1)])

    logger.error("EMAIL_FAILED to=%s subject=%s error=%s", mask_email(to_addr), subject, last_error)
    return {
        "ok": False,
        "status": "failed",
        "error": last_error or "send_failed",
        "permanent": permanent,
        "to": to_addr,
        "subject": subject,
        "from": display_from,
    }
