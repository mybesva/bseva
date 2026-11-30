"""MSG91 OTP Widget REST API, called server side (https://docs.msg91.com/otp-widget).

    sendOtp            {widgetId, identifier}      -> {"type": "success", "message": <reqId>}
    verifyOtp          {widgetId, reqId, otp}      -> {"type": "success", "message": <JWT access token>}
    verifyAccessToken  {"access-token": <JWT>}     -> {"type": "success", "message": <verified identifier>}

Every call sends the account authkey header. MSG91 reports most failures with HTTP 200 and "type": "error", so
success is decided by the body, never by the status code alone. Identifiers are Indian mobiles as 91XXXXXXXXXX.
"""
from __future__ import annotations

import logging
from typing import Any

import httpx

from app.config import settings

logger = logging.getLogger("bseva.msg91_otp")

CHANNELS = ("whatsapp", "sms")


class Msg91OtpError(Exception):
    """A call failed or was refused. `kind` is 'invalid_otp', 'limit', 'config' or 'unavailable'."""

    def __init__(self, kind: str, message: str = ""):
        super().__init__(message or kind)
        self.kind = kind


def widget_id(channel: str) -> str:
    if channel == "whatsapp":
        return settings.msg91_otp_widget_whatsapp.strip()
    if channel == "sms":
        return settings.msg91_otp_widget_sms.strip()
    return ""


def channel_configured(channel: str) -> bool:
    return bool(settings.msg91_authkey.strip() and widget_id(channel))


def identifier_for(phone10: str) -> str:
    return f"91{phone10}"


def _post(path: str, body: dict[str, Any]) -> str:
    """POST and return the success `message`, or raise Msg91OtpError. Never logs the body (OTPs, tokens)."""
    url = f"{settings.msg91_otp_api_base.rstrip('/')}/widget/{path}"
    headers = {"authkey": settings.msg91_authkey.strip(), "content-type": "application/json", "accept": "application/json"}
    try:
        resp = httpx.post(url, json=body, headers=headers, timeout=settings.msg91_request_timeout_seconds)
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
    elif path in ("verifyOtp", "verifyAccessToken") and resp.status_code == 200:
        kind = "invalid_otp"
    elif "auth" in lowered or "widget" in lowered or resp.status_code in (400, 401, 403):
        kind = "config"
    else:
        kind = "unavailable"
    # MSG91's own message is safe to log (it never echoes the OTP); it is not shown to the user.
    logger.warning("MSG91_OTP_REFUSED call=%s status=%s kind=%s message=%s", path, resp.status_code, kind, message[:120])
    raise Msg91OtpError(kind, message)


def send_otp(channel: str, phone10: str) -> str:
    """Send a code to this mobile on the channel's widget; returns MSG91's request id."""
    wid = widget_id(channel)
    if not (wid and settings.msg91_authkey.strip()):
        raise Msg91OtpError("config", f"{channel} OTP widget is not configured")
    return _post("sendOtp", {"widgetId": wid, "identifier": identifier_for(phone10)})


def verify_otp(channel: str, req_id: str, otp: str) -> str:
    """Check the code; returns the JWT access token MSG91 issues for a correct code."""
    wid = widget_id(channel)
    if not (wid and settings.msg91_authkey.strip()):
        raise Msg91OtpError("config", f"{channel} OTP widget is not configured")
    return _post("verifyOtp", {"widgetId": wid, "reqId": req_id, "otp": otp})


def verified_identifier(access_token: str) -> str:
    """Ask MSG91 which identifier this access token proves (e.g. 919999999999). Each token verifies once."""
    return _post("verifyAccessToken", {"access-token": access_token})
