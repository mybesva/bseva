"""MSG91 OTP Widget REST API, called server side (https://docs.msg91.com/otp-widget).

    sendOtp    {widgetId, identifier, tokenAuth}       -> {"type": "success", "message": <reqId>}
    verifyOtp  {widgetId, reqId, otp, tokenAuth}       -> {"type": "success", "message": <JWT access token>}

Authenticated with the widget's tokenAuth in the body (MSG91 > OTP > Tokens), which MSG91 accepts in place of
the account authkey and which is not IP restricted. The server keeps the reqId inside a signed request token
bound to the number it sent to, so a successful verifyOtp for that reqId proves that number. MSG91 reports
most failures with HTTP 200 and "type": "error", so success is decided by the body, never by the status code.
Identifiers are Indian mobiles as 91XXXXXXXXXX.
"""
from __future__ import annotations

import logging
from typing import Any

import httpx

from app.config import settings

logger = logging.getLogger("bseva.msg91_otp")


class Msg91OtpError(Exception):
    """A call failed or was refused. `kind` is 'invalid_otp', 'limit', 'config' or 'unavailable'."""

    def __init__(self, kind: str, message: str = ""):
        super().__init__(message or kind)
        self.kind = kind


def configured() -> bool:
    return bool(settings.msg91_otp_widget_id.strip() and settings.msg91_otp_widget_token.strip())


def identifier_for(phone10: str) -> str:
    return f"91{phone10}"


def _post(path: str, body: dict[str, Any]) -> str:
    """POST and return the success `message`, or raise Msg91OtpError. Never logs the body (OTPs, tokens)."""
    if not configured():
        raise Msg91OtpError("config", "MSG91 OTP widget is not configured")
    url = f"{settings.msg91_otp_api_base.rstrip('/')}/widget/{path}"
    payload = {"widgetId": settings.msg91_otp_widget_id.strip(), "tokenAuth": settings.msg91_otp_widget_token.strip(), **body}
    try:
        resp = httpx.post(
            url,
            json=payload,
            headers={"content-type": "application/json", "accept": "application/json"},
            timeout=settings.msg91_request_timeout_seconds,
        )
    except httpx.HTTPError as e:
        logger.error("MSG91_OTP_UNREACHABLE call=%s error=%s", path, type(e).__name__)
        raise Msg91OtpError("unavailable") from None
    try:
        data = resp.json()
    except ValueError:
        data = {}
    message = str(data.get("message") or "")
    if resp.status_code == 200 and data.get("type") == "success" and message:
        return message
    lowered = message.lower()
    if "limit" in lowered or "exceed" in lowered:
        kind = "limit"
    elif path == "verifyOtp" and resp.status_code == 200 and "auth" not in lowered and "widget" not in lowered:
        kind = "invalid_otp"
    elif "auth" in lowered or "widget" in lowered or resp.status_code in (400, 401, 403):
        kind = "config"
    else:
        kind = "unavailable"
    # MSG91's own message is safe to log (it never echoes the OTP); it is not shown to the user.
    logger.warning("MSG91_OTP_REFUSED call=%s status=%s kind=%s message=%s", path, resp.status_code, kind, message[:120])
    raise Msg91OtpError(kind, message)


def send_otp(phone10: str) -> str:
    """Send a code to this mobile through the widget; returns MSG91's request id."""
    return _post("sendOtp", {"identifier": identifier_for(phone10)})


def verify_otp(req_id: str, otp: str) -> None:
    """Raise Msg91OtpError unless this code is correct for the request id."""
    _post("verifyOtp", {"reqId": req_id, "otp": otp})
