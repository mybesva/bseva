"""Super Admin Security Settings: MPIN management, OTP challenges and the security audit log."""
from __future__ import annotations

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app import rate_limit, sensitive_auth as sa
from app.db import get_db
from app.domain import row_dict
from app.rbac import require_super_admin

router = APIRouter(prefix="/admin/security", tags=["security"])


class ChallengeIn(BaseModel):
    action: str
    settlement_id: UUID | None = None
    payment_reference: str | None = Field(default=None, max_length=120)
    user_id: UUID | None = None
    amount_paise: int | None = Field(default=None, gt=0)


class MpinCreateIn(BaseModel):
    challenge_id: UUID
    otp: str = Field(max_length=12)
    new_mpin: str = Field(max_length=12)


class MpinChangeIn(MpinCreateIn):
    current_mpin: str = Field(max_length=12)


class MpinResetIn(MpinCreateIn):
    password: str = Field(max_length=200)


@router.get("/mpin")
def mpin_status(user=Depends(require_super_admin), db: Session = Depends(get_db)):
    row = sa.mpin_row(db, str(user["id"]))
    return {
        "has_mpin": bool(row),
        "locked": bool(row and row["locked"]),
        "locked_until": row["locked_until"] if row and row["locked"] else None,
        "updated_at": row["updated_at"] if row else None,
        "email": user["email"],
    }


@router.post("/challenge")
def request_challenge(
    body: ChallengeIn,
    request: Request,
    user=Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Email a fresh OTP tied to one action, and to the amount and reference when it moves money."""
    ip = rate_limit.client_ip(request)
    # Limited per account in open_challenge: an IP limit here would be shared by a whole office.
    has_mpin = bool(sa.mpin_row(db, str(user["id"])))
    if body.action in sa.MPIN_ACTIONS:
        if (body.action == "mpin_create") == has_mpin:
            raise HTTPException(400, "You already have an MPIN" if has_mpin else "Create your MPIN first")
        return sa.open_challenge(db, user, body.action)
    if body.action == "wallet_credit":
        reference = (body.payment_reference or "").strip()
        if not body.user_id or not body.amount_paise or not reference:
            raise HTTPException(400, "Wallet, amount and payment reference are required")
        sa.require_mpin_usable(db, user)
        bound = sa.wallet_credit_reference(str(body.user_id), reference)
        out = sa.open_challenge(db, user, body.action, amount_paise=body.amount_paise, reference=bound)
        sa.log_event(db, user, "initiated", "pending", amount_paise=body.amount_paise, reference=bound, ip=ip)
        db.commit()
        return out
    if body.action == "settlement_payout" and body.settlement_id:
        from app.payouts.service import payout_reference

        settlement_id = str(body.settlement_id)
        settlement = sa.settlement_for_action(db, settlement_id)
        from app.payouts.verification import require_payable

        # No OTP for a payout that would be refused: the pujari's bank / UPI details must be verified first.
        require_payable(db, str(settlement["pujari_id"]))
        sa.require_mpin_usable(db, user)
        amount = int(settlement["settlement_amount_paise"] or 0)
        # Bound server-side to the pujari's current bank/UPI details: a change after the OTP voids it.
        reference = payout_reference(db, settlement)
        out = sa.open_challenge(db, user, body.action, settlement_id=settlement_id, amount_paise=amount, reference=reference)
        sa.log_event(db, user, "initiated", "pending", settlement_id=settlement_id, amount_paise=amount, reference=reference, ip=ip)
        db.commit()
        return {**out, "amount_paise": amount}
    if body.action not in sa.SETTLEMENT_ACTIONS or not body.settlement_id:
        raise HTTPException(400, "Unknown action")
    settlement_id = str(body.settlement_id)
    settlement = sa.settlement_for_action(db, settlement_id)
    sa.require_mpin_usable(db, user)
    amount = int(settlement["settlement_amount_paise"] or 0)
    reference = (body.payment_reference or "").strip() or None
    from app.settlement_cycle import payout_mode

    if body.action == "settlement_override" and payout_mode(db) == "bank":
        # Recording an offline payment: the OTP is tied to the bank reference, cleaned the same way the
        # settle step cleans it, and none is sent without one.
        from app.routers.lifecycle import offline_reference

        reference = offline_reference(body.payment_reference) or None
        if not reference:
            raise HTTPException(400, "Enter the payment reference (UTR / transaction ID) of the payment you made.")
    out = sa.open_challenge(db, user, body.action, settlement_id=settlement_id, amount_paise=amount, reference=reference)
    sa.log_event(db, user, "initiated", "pending", settlement_id=settlement_id, amount_paise=amount, reference=reference, ip=ip)
    db.commit()
    return {**out, "amount_paise": amount}


def _finish_mpin(db: Session, user: dict, action: str, new_mpin: str, ip: str) -> dict:
    sa.save_mpin(db, str(user["id"]), new_mpin)
    sa.log_event(db, user, action, "success", ip=ip)
    db.commit()
    return {"ok": True}


@router.post("/mpin/create")
def create_mpin(body: MpinCreateIn, request: Request, user=Depends(require_super_admin), db: Session = Depends(get_db)):
    sa.validate_new_mpin(body.new_mpin)
    if sa.mpin_row(db, str(user["id"])):
        raise HTTPException(400, "You already have an MPIN")
    ip = rate_limit.client_ip(request)
    sa.verify_challenge(db, user, challenge_id=str(body.challenge_id), otp=body.otp, action="mpin_create", audit_action="mpin_create", ip=ip)
    return _finish_mpin(db, user, "mpin_create", body.new_mpin, ip)


@router.post("/mpin/change")
def change_mpin(body: MpinChangeIn, request: Request, user=Depends(require_super_admin), db: Session = Depends(get_db)):
    sa.validate_new_mpin(body.new_mpin)
    if body.new_mpin == body.current_mpin:
        raise HTTPException(400, "New MPIN must be different from the current one")
    ip = rate_limit.client_ip(request)
    sa.verify_challenge(
        db, user, challenge_id=str(body.challenge_id), otp=body.otp, mpin=body.current_mpin,
        action="mpin_change", audit_action="mpin_change", ip=ip,
    )
    return _finish_mpin(db, user, "mpin_change", body.new_mpin, ip)


@router.post("/mpin/reset")
def reset_mpin(body: MpinResetIn, request: Request, user=Depends(require_super_admin), db: Session = Depends(get_db)):
    """Forgotten MPIN: an emailed OTP plus the account password."""
    sa.validate_new_mpin(body.new_mpin)
    if not sa.mpin_row(db, str(user["id"])):
        raise HTTPException(400, "Create your MPIN first")
    if rate_limit.is_blocked(db, rate_limit.LOGIN_FAIL_IDENTIFIER, str(user["email"])):
        raise rate_limit.too_many()
    ip = rate_limit.client_ip(request)
    sa.verify_challenge(
        db, user, challenge_id=str(body.challenge_id), otp=body.otp, password=body.password,
        action="mpin_reset", audit_action="mpin_reset", ip=ip,
    )
    return _finish_mpin(db, user, "mpin_reset", body.new_mpin, ip)


@router.get("/audit")
def security_audit(
    settlement_id: UUID | None = None,
    limit: int = Query(100, ge=1, le=500),
    user=Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    rows = db.execute(
        text(
            """
            SELECT a.*, b.booking_number
            FROM security_audit_log a
            LEFT JOIN settlements s ON s.id = a.settlement_id
            LEFT JOIN bookings b ON b.id = s.booking_id
            WHERE CAST(:sid AS uuid) IS NULL OR a.settlement_id = CAST(:sid AS uuid)
            ORDER BY a.created_at DESC
            LIMIT :lim
            """
        ),
        {"sid": str(settlement_id) if settlement_id else None, "lim": limit},
    ).mappings().all()
    return [row_dict(r) for r in rows]


# ------------------------------------------------------------------------------------------------ CAPTCHA


class CaptchaSettingIn(BaseModel):
    enabled: bool


def _captcha_view(db: Session) -> dict:
    from app import captcha_settings as cs

    saved = cs.saved(db)
    history = db.execute(
        text(
            """
            SELECT actor_name, reason, created_at FROM security_audit_log
            WHERE action = 'captcha_setting_change' ORDER BY created_at DESC LIMIT 20
            """
        )
    ).mappings().all()
    return {
        # Contact Us and Custom Puja: always on for signed-out visitors, shown locked, no switch exists.
        "mandatory": [{"feature": k, "label": v, "enabled": True, "locked": True} for k, v in cs.MANDATORY.items()],
        "configurable": [{"feature": k, "label": v, **saved[k]} for k, v in cs.CONFIGURABLE.items()],
        # False until the deployment turns on CAPTCHA_SETTINGS_ENFORCEMENT (after the mobile app release).
        "enforcement_active": cs.enforcement_active(),
        "history": [row_dict(r) for r in history],
    }


@router.get("/captcha")
def captcha_settings_view(user=Depends(require_super_admin), db: Session = Depends(get_db)):
    return _captcha_view(db)


@router.put("/captcha/{feature}")
def update_captcha_setting(
    feature: Literal["customer_register", "pujari_register", "customer_login", "pujari_login"],
    body: CaptchaSettingIn,
    request: Request,
    user=Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Only the four switchable forms are accepted; Contact Us and Custom Puja have no switch to change."""
    from app import captcha_settings as cs

    cs.save(db, feature, body.enabled, user, rate_limit.client_ip(request))
    return _captcha_view(db)


class OtpChannelIn(BaseModel):
    channel: Literal["email", "whatsapp", "sms", "widget"]
    mpin: str = Field(min_length=4, max_length=12)


def _otp_channel_view(db: Session) -> dict:
    from app import login_methods as lm

    saved = lm.saved(db)
    history = db.execute(
        text(
            """
            SELECT actor_name, reason, created_at FROM security_audit_log
            WHERE action IN ('otp_channel_change', 'otp_fallback_change', 'login_code_change') AND status = 'success'
            ORDER BY created_at DESC LIMIT 20
            """
        )
    ).mappings().all()
    return {
        "selected": saved,
        "effective": lm.effective(db),
        # Second channel customers and pujaris may ask for when a code doesn't arrive (null: no fallback).
        # fallback_effective is null while the chosen fallback can't deliver (widget token missing).
        "fallback_selected": lm.saved_fallback(db),
        "fallback_effective": lm.fallback(db),
        # Customers and pujaris may also sign in with a code (off: password only). Registration codes always go.
        "login_code_enabled": lm.login_code_enabled(db),
        "channels": [
            # selectable=false: shown but disabled (WhatsApp and SMS for now). configured=false: chosen but cannot
            # deliver yet (widget token missing), so email is used meanwhile.
            {"channel": k, "label": v, "selectable": k in lm.SELECTABLE, "configured": lm.available(k)}
            for k, v in lm.CHANNELS.items()
        ],
        "history": [row_dict(r) for r in history],
    }


@router.get("/otp-channel")
def otp_channel_view(user=Depends(require_super_admin), db: Session = Depends(get_db)):
    return _otp_channel_view(db)


@router.put("/otp-channel")
def update_otp_channel(body: OtpChannelIn, request: Request, user=Depends(require_super_admin), db: Session = Depends(get_db)):
    """Choose the channel for registration and sign-in codes. Needs the Super Admin MPIN; audited."""
    from app import login_methods as lm

    sa.check_mpin(db, user, body.mpin, "otp_channel_change")
    try:
        lm.save(db, body.channel, user, rate_limit.client_ip(request))
    except lm.OtpChannelError as e:
        raise HTTPException(400, str(e)) from None
    sa.clear_mpin_failures(db, str(user["id"]))
    db.commit()
    return _otp_channel_view(db)


class OtpFallbackIn(BaseModel):
    channel: Literal["email", "whatsapp", "sms", "widget", "none"]
    mpin: str = Field(min_length=4, max_length=12)


@router.put("/otp-channel/fallback")
def update_otp_fallback(body: OtpFallbackIn, request: Request, user=Depends(require_super_admin), db: Session = Depends(get_db)):
    """Choose the fallback channel for when a code doesn't arrive on the main one ("none" turns it off). Needs the
    Super Admin MPIN; audited."""
    from app import login_methods as lm

    sa.check_mpin(db, user, body.mpin, "otp_fallback_change")
    try:
        lm.save_fallback(db, None if body.channel == "none" else body.channel, user, rate_limit.client_ip(request))
    except lm.OtpChannelError as e:
        raise HTTPException(400, str(e)) from None
    sa.clear_mpin_failures(db, str(user["id"]))
    db.commit()
    return _otp_channel_view(db)


class LoginCodeIn(BaseModel):
    enabled: bool
    mpin: str = Field(min_length=4, max_length=12)


@router.put("/otp-channel/login-code")
def update_login_code(body: LoginCodeIn, request: Request, user=Depends(require_super_admin), db: Session = Depends(get_db)):
    """Let customers and pujaris also sign in with a code, or password only (the default). Needs the MPIN;
    audited. Registration codes are not affected."""
    from app import login_methods as lm

    sa.check_mpin(db, user, body.mpin, "login_code_change")
    lm.save_login_code(db, body.enabled, user, rate_limit.client_ip(request))
    sa.clear_mpin_failures(db, str(user["id"]))
    db.commit()
    return _otp_channel_view(db)
