from datetime import datetime, timezone
from uuid import uuid4
import logging

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import text
from sqlalchemy.orm import Session

from app import rate_limit
from app.config import settings
from app.db import get_db
from app.deps import ACCOUNT_BLOCKED, account_state_error, bearer, current_user
from app.domain import row_dict
from app.platform_config import get_setting
from app.profile_utils import CURRENT_PRIVACY_VERSION, CURRENT_TERMS_VERSION
from app.schemas import (
    ChangePasswordIn,
    LoginChallengeIn,
    LoginCompleteOut,
    LoginIn,
    LoginOtpIn,
    LoginOut,
    MePatchIn,
    OtpRequestIn,
    OtpVerifyIn,
    PhoneOtpRequestIn,
    PhoneOtpVerifyIn,
    PhonePasswordResetIn,
    RegisterIn,
    TokenOut,
    TotpEnrollIn,
    TotpEnrollOut,
)
from app.security import (
    create_access_token,
    create_login_challenge,
    decode_login_challenge,
    hash_password,
    password_version,
    verify_password,
)
from app import login_methods
from app.i18n import coded_http
from app.otp_service import OTP_TTL_MINUTES

logger = logging.getLogger("bseva.auth")

router = APIRouter(prefix="/auth", tags=["auth"])

# Customers and pujaris: the accounts that may sign in with a phone code.
SELF_SERVICE_ROLES = ("customer", "pujari", "head_pujari")


def _method_disabled():
    return coded_http(status.HTTP_403_FORBIDDEN, "OTP_CHANNEL_DISABLED", "Codes are not being sent this way right now. Use your email instead.")


def _require_login_code(db: Session) -> None:
    """Sign-in with a code is a Super Admin switch, off by default (password only). Registration codes never ask."""
    if not login_methods.login_code_enabled(db):
        raise coded_http(
            status.HTTP_403_FORBIDDEN, "LOGIN_CODE_DISABLED", "Sign in with a code is turned off. Please sign in with your password."
        )


OTP_ATTEMPTS_MESSAGE = "Too many incorrect codes. Please request a new OTP."


def _check_otp_verify_ip(db: Session, ip: str) -> None:
    if rate_limit.is_blocked(db, rate_limit.OTP_VERIFY_FAIL_IP, ip):
        raise rate_limit.too_many()


def _raise_otp_failure(db: Session, ip: str, result: dict, status_code: int) -> None:
    rate_limit.record(db, rate_limit.OTP_VERIFY_FAIL_IP, ip)
    db.commit()
    if result.get("error") == "too_many_attempts":
        raise coded_http(429, "OTP_ATTEMPTS_EXCEEDED", OTP_ATTEMPTS_MESSAGE)
    raise coded_http(status_code, "INVALID_OTP", "Invalid or expired OTP")


def _verify_registration_otp(db: Session, body: RegisterIn, ip: str = "unknown") -> None:
    from app.otp_service import verify_email_otp

    _check_otp_verify_ip(db, ip)
    if body.phone_otp_token:
        # WhatsApp code from the MSG91 widget (the main or fallback channel): it must be for this phone number.
        if not login_methods.allowed(db, "widget"):
            raise _method_disabled()
        claims = _phone_otp_claims(body.phone_otp_token)
        phone10 = _check_phone_code(db, ip, claims, body.otp, "register")
        if phone10 != _phone10(body.phone) or (claims.get("at") and claims.get("at") != body.account_type):
            _raise_otp_failure(db, ip, {"error": "invalid"}, 400)
        return
    result = verify_email_otp(
        db,
        email=str(body.email),
        code=body.otp,
        purpose="register",
        consume=True,
    )
    if not result.get("ok"):
        _raise_otp_failure(db, ip, result, 400)
    # A code requested for one account type (and its CAPTCHA switch) cannot register the other.
    bound = result.get("account_type")
    if bound and bound != body.account_type:
        _raise_otp_failure(db, ip, {"error": "invalid"}, 400)


def _public(row: dict) -> dict:
    from app.name_parts import split_display_name

    f = (row.get("first_name") or "").strip()
    m = (row.get("middle_name") or "").strip()
    l = (row.get("last_name") or "").strip()
    if not f and not l:
        f, m, l = split_display_name(row.get("name"))
    return {
        "id": str(row["id"]),
        "public_id": row.get("public_id"),
        "name": row["name"],
        "first_name": f or None,
        "middle_name": m or None,
        "last_name": l or None,
        "email": row["email"],
        "phone": row["phone"],
        "role": row["role"],
        "blocked": row["blocked"],
        "preferred_language": row["preferred_language"],
        "calendar_preference": row["calendar_preference"],
    }


OTP_WAIT_MESSAGE = "Please wait before requesting another OTP"
OTP_DAILY_MESSAGE = "Too many codes were requested for this email today. Please try again later or contact BSeva support."


def _otp_refused(reason: str | None, retry_after: int | None):
    """The same refusal for every address, so limits never reveal whether an account exists."""
    if reason == "daily_limit":
        return coded_http(429, "OTP_DAILY_LIMIT", OTP_DAILY_MESSAGE)
    return HTTPException(429, OTP_WAIT_MESSAGE + (f" ({retry_after}s)" if retry_after else ""))


def _public_otp_circuit(db: Session, purpose: str = "login") -> None:
    """Whole-deployment cap on OTP mail anonymous callers can trigger; refuses rather than flood the mailbox.

    Registration and verify codes draw on their own budget so abusing them cannot block sign-in codes."""
    if purpose in ("register", "verify"):
        rate_limit.public_otp_circuit(
            db, int(settings.otp_register_emails_per_hour), rule=rate_limit.OTP_REGISTER_EMAILS_HOUR, kind="otp_register"
        )
    else:
        rate_limit.public_otp_circuit(db, int(settings.otp_public_emails_per_hour))


@router.post("/otp/request")
def request_otp(body: OtpRequestIn, request: Request, db: Session = Depends(get_db)):
    """Issue email OTP (5 minutes). Delivery via email provider; SMS reserved for later."""
    from app import captcha, captcha_settings
    from app.otp_service import OtpStoreUnavailable, issue_email_otp, mask_email, reserve_otp_send

    email = str(body.email).strip().lower() if body.email else None
    if not email:
        # Prefer email OTP; do not fall back to SMS for now
        raise HTTPException(400, "Email is required for OTP")
    ip = rate_limit.client_ip(request)
    # Per-email limits are counted below; these cap one client spraying many addresses.
    rate_limit.enforce_otp_request_ip(db, ip, settings.otp_requests_per_ip_per_day)

    purpose = body.purpose if body.purpose in ("register", "login", "verify") else "login"
    if purpose == "login":
        _require_login_code(db)
    if purpose in ("register", "verify"):
        bucket, _limit, window = rate_limit.OTP_REGISTER_IP_DAY
        rate_limit.enforce(db, (bucket, int(settings.otp_register_requests_per_ip_per_day), window), ip, fail_closed=True)
    account_type = body.account_type if purpose == "register" else None
    if purpose == "register" and captcha_settings.register_required(db, account_type):
        captcha.require(db, body.captcha_id, body.captcha_answer, purpose="register", ip=ip)
    # Sign-up codes: refuse a domain that cannot receive mail (gmail.con, test.hom) before "sending", instead of
    # reporting "OTP sent" for a message that bounces. QA's synthetic test domains are skipped.
    if purpose in ("register", "verify") and settings.email_domain_check:
        from app.email_domain import email_domain_can_receive

        test_domains = tuple(d.strip() for d in (settings.otp_test_email_domains or "").split(",") if d.strip())
        if not email_domain_can_receive(email, skip_domains=test_domains):
            from app.i18n import coded_http, customer_error_message, resolve_request_lang

            raise coded_http(
                400,
                "EMAIL_DOMAIN_UNDELIVERABLE",
                customer_error_message("EMAIL_DOMAIN_UNDELIVERABLE", resolve_request_lang(request=request)),
            )
    # Counted before the account lookup, for known and unknown addresses alike.
    try:
        gate = reserve_otp_send(db, email=email, scope=purpose, ip=ip)
    except OtpStoreUnavailable:
        raise rate_limit.unavailable() from None
    if not gate.get("allowed"):
        raise _otp_refused(gate.get("reason"), gate.get("retry_after_seconds"))
    _public_otp_circuit(db, purpose)

    user_row = db.execute(
        text("SELECT name, role, preferred_language, blocked FROM users WHERE lower(email) = :e LIMIT 1"),
        {"e": email},
    ).mappings().first()

    if purpose == "login":
        # Always return the same message; only send if a non-blocked user exists
        generic = {
            "ok": True,
            "message": "If an account exists for this email, an OTP has been sent.",
            "expires_in_minutes": OTP_TTL_MINUTES,
        }
        # Admins and Super Admins sign in with their password (a Super Admin then gets the code), so a code
        # alone is never sent to them here.
        if not user_row or user_row.get("blocked") or user_row.get("role") in ("admin", "super_admin"):
            logger.info("OTP_REQUEST_NO_SEND purpose=login to=%s", mask_email(email))
            return generic
        issue_email_otp(
            db,
            email=email,
            purpose="login",
            customer_name=str(user_row.get("name") or ""),
            language=str(user_row.get("preferred_language") or "en"),
            phone=body.phone,
            deliver=True,
            reserved=True,
            ip=ip,
        )
        return generic

    # register / verify — send to provided email (existence checked later on register)
    name = str(user_row.get("name") or "") if user_row else ""
    lang = str(user_row.get("preferred_language") or "en") if user_row else "en"
    result = issue_email_otp(
        db,
        email=email,
        purpose=purpose,
        customer_name=name,
        language=lang,
        phone=body.phone,
        deliver=True,
        reserved=True,
        ip=ip,
        account_type=account_type,
    )
    if not result.get("ok"):
        if result.get("error") == "recipient_not_allowed":
            raise HTTPException(403, result["message"])
        raise HTTPException(
            502,
            result.get("message")
            or "Could not send OTP to your email. Please try again or contact support.",
        )
    out = {
        "ok": True,
        "message": result.get("message") or f"OTP sent to {email}. Valid for {OTP_TTL_MINUTES} minutes.",
        "expires_in_minutes": int(result.get("expires_in_minutes") or OTP_TTL_MINUTES),
        "email": email,
    }
    if result.get("dev_hint"):
        out["dev_hint"] = result["dev_hint"]
    return out


@router.post("/otp/verify")
def verify_otp_ep(body: OtpVerifyIn, request: Request, db: Session = Depends(get_db)):
    from app.otp_service import verify_email_otp

    email = str(body.email).strip().lower() if body.email else None
    if not email:
        raise HTTPException(400, "Email is required")
    ip = rate_limit.client_ip(request)
    _check_otp_verify_ip(db, ip)
    purpose = body.purpose if body.purpose in ("register", "login", "verify") else None
    result = verify_email_otp(db, email=email, code=body.code, purpose=purpose, consume=True)
    if not result.get("ok"):
        _raise_otp_failure(db, ip, result, 400)
    return {"ok": True}


@router.post("/login/otp", response_model=TokenOut)
def login_with_otp(body: OtpVerifyIn, request: Request, db: Session = Depends(get_db)):
    """Email OTP login — replaces SMS OTP login delivery for now."""
    from app.otp_service import verify_email_otp

    _require_login_code(db)
    email = str(body.email).strip().lower() if body.email else None
    if not email:
        raise HTTPException(400, "Email is required")
    ip = rate_limit.client_ip(request)
    _check_otp_verify_ip(db, ip)
    verified = verify_email_otp(db, email=email, code=body.code, purpose="login", consume=True)
    if not verified.get("ok"):
        _raise_otp_failure(db, ip, verified, status.HTTP_401_UNAUTHORIZED)
    row = db.execute(
        text("SELECT * FROM users WHERE lower(email) = :e LIMIT 1"),
        {"e": email},
    ).mappings().first()
    if not row:
        raise coded_http(status.HTTP_401_UNAUTHORIZED, "INVALID_OTP", "Invalid or expired OTP")
    if row["blocked"]:
        raise coded_http(status.HTTP_403_FORBIDDEN, "ACCOUNT_BLOCKED", ACCOUNT_BLOCKED)
    state_error = account_state_error(row)
    if state_error:
        raise state_error
    if row["role"] in ("admin", "super_admin"):
        # No code is ever sent to these accounts here; refuse in the same words as any wrong code.
        raise coded_http(status.HTTP_401_UNAUTHORIZED, "INVALID_OTP", "Invalid or expired OTP")
    return TokenOut(access_token=create_access_token(str(row["id"]), row["role"], row["password_hash"]), user=_public(dict(row)))


PHONE_OTP_AUDIENCE = "bseva-phone-otp"
PHONE_OTP_MINUTES = 15  # matches the BSevaOTP widget's expiry
PHONE_OTP_RESEND_SECONDS = 60


def _phone10(raw: str) -> str:
    from app.validation_rules import normalize_mobile

    phone = normalize_mobile(raw)
    if phone.startswith("+"):
        raise HTTPException(400, "Enter a valid 10-digit Indian mobile number")
    return phone


def _phone_login_user(db: Session, phone10: str, portal: str | None) -> dict | None:
    from app.validation_rules import phone_lookup_variants

    roles = PORTAL_ROLES[portal] if portal else SELF_SERVICE_ROLES
    row = db.execute(
        text("SELECT * FROM users WHERE phone = ANY(:ps) AND role = ANY(:roles) ORDER BY created_at LIMIT 1"),
        {"ps": phone_lookup_variants(phone10), "roles": list(roles)},
    ).mappings().first()
    return dict(row) if row else None


def _phone_otp_token(purpose: str, phone10: str, req_id: str, portal: str | None, account_type: str | None) -> str:
    import jwt
    from datetime import timedelta

    claims = {
        "aud": PHONE_OTP_AUDIENCE,
        "pu": purpose,
        "ph": phone10,
        "rid": req_id,
        "po": portal,
        "at": account_type,
        "exp": datetime.now(timezone.utc) + timedelta(minutes=PHONE_OTP_MINUTES),
    }
    return jwt.encode(claims, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def _phone_otp_claims(token: str) -> dict:
    import jwt

    try:
        return jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm], audience=PHONE_OTP_AUDIENCE)
    except jwt.PyJWTError:
        raise coded_http(status.HTTP_401_UNAUTHORIZED, "LOGIN_EXPIRED", "Your code expired. Please request a new one.") from None


def _check_phone_code(db: Session, ip: str, claims: dict, code: str, purpose: str) -> str:
    """Verify a widget code for the number in the signed request token; returns that 10-digit number."""
    from app import msg91_otp

    if claims.get("pu") != purpose:
        _raise_otp_failure(db, ip, {}, status.HTTP_401_UNAUTHORIZED)
    req_id = str(claims.get("rid") or "")
    if not req_id:
        # Nothing was sent (no account for this number): the same answer as a wrong code.
        _raise_otp_failure(db, ip, {}, status.HTTP_401_UNAUTHORIZED)
    try:
        msg91_otp.verify_otp(req_id, code.strip())
    except msg91_otp.Msg91OtpError as e:
        if e.kind == "invalid_otp":
            _raise_otp_failure(db, ip, {}, status.HTTP_401_UNAUTHORIZED)
        if e.kind == "limit":
            _raise_otp_failure(db, ip, {"error": "too_many_attempts"}, status.HTTP_429_TOO_MANY_REQUESTS)
        raise coded_http(503, "OTP_VERIFY_FAILED", "We couldn't check the code right now. Please try again.") from None
    return str(claims.get("ph") or "")


@router.post("/phone-otp/request")
def request_phone_otp(body: PhoneOtpRequestIn, request: Request, db: Session = Depends(get_db)):
    """Send a code on WhatsApp through the MSG91 OTP widget, when it is the main or the fallback channel.

    purpose=login: the answer is the same whether or not an account uses this number (a code is only sent when a
    customer or pujari does). purpose=register: the code goes to the number being registered. The request token
    binds MSG91's request id to this number and purpose.
    """
    from app import msg91_otp
    from app.otp_service import OtpStoreUnavailable, reserve_otp_send

    if not login_methods.allowed(db, "widget"):
        raise _method_disabled()
    if body.purpose == "login":
        _require_login_code(db)
    phone10 = _phone10(body.phone)
    ip = rate_limit.client_ip(request)
    rate_limit.enforce_otp_request_ip(db, ip, settings.otp_requests_per_ip_per_day)
    if body.purpose == "register":
        from app import captcha, captcha_settings

        bucket, _limit, window = rate_limit.OTP_REGISTER_IP_DAY
        rate_limit.enforce(db, (bucket, int(settings.otp_register_requests_per_ip_per_day), window), ip, fail_closed=True)
        if captcha_settings.register_required(db, body.account_type):
            captcha.require(db, body.captcha_id, body.captcha_answer, purpose="register", ip=ip)
    try:
        gate = reserve_otp_send(
            db, email=f"phone:{phone10}", scope=f"phone_{body.purpose}", cooldown_seconds=PHONE_OTP_RESEND_SECONDS, ip=ip
        )
    except OtpStoreUnavailable:
        raise rate_limit.unavailable() from None
    if not gate.get("allowed"):
        raise _otp_refused(gate.get("reason"), gate.get("retry_after_seconds"))
    send = True
    if body.purpose in ("login", "reset"):
        # Only to a customer or pujari who uses this number (a password reset also needs an active account).
        user = _phone_login_user(db, phone10, body.portal)
        send = bool(
            user
            and not user.get("blocked")
            and (body.purpose != "reset" or (user.get("account_state") or "active") == "active")
        )
    req_id = ""
    if send:
        try:
            req_id = msg91_otp.send_otp(phone10)
        except msg91_otp.Msg91OtpError as e:
            if e.kind == "limit":
                raise _otp_refused("hourly_limit", None) from None
            raise coded_http(503, "OTP_SEND_FAILED", "We couldn't send the code right now. Please try again shortly.") from None
    else:
        logger.info("PHONE_OTP_NO_SEND purpose=%s", body.purpose)
    return {
        "ok": True,
        "message": (
            "If an account uses this number, a code has been sent on WhatsApp."
            if body.purpose in ("login", "reset")
            else "A 6-digit code has been sent on WhatsApp."
        ),
        "request_token": _phone_otp_token(body.purpose, phone10, req_id, body.portal, body.account_type),
        "expires_in_minutes": PHONE_OTP_MINUTES,
        "resend_after_seconds": PHONE_OTP_RESEND_SECONDS,
    }


@router.post("/phone-otp/verify", response_model=TokenOut)
def verify_phone_otp(body: PhoneOtpVerifyIn, request: Request, db: Session = Depends(get_db)):
    """Sign a customer or pujari in with a WhatsApp code from the MSG91 widget."""
    ip = rate_limit.client_ip(request)
    _check_otp_verify_ip(db, ip)
    claims = _phone_otp_claims(body.request_token)
    if not login_methods.allowed(db, "widget"):
        raise _method_disabled()
    _require_login_code(db)
    phone10 = _check_phone_code(db, ip, claims, body.code, "login")
    row = _phone_login_user(db, phone10, claims.get("po"))
    if not row:
        _raise_otp_failure(db, ip, {}, status.HTTP_401_UNAUTHORIZED)
    if row["blocked"]:
        raise coded_http(status.HTTP_403_FORBIDDEN, "ACCOUNT_BLOCKED", ACCOUNT_BLOCKED)
    state_error = account_state_error(row)
    if state_error:
        raise state_error
    if not (row.get("public_id") or "").strip():
        from app.public_ids import ensure_public_id

        ensure_public_id(db, str(row["id"]))
        db.commit()
        row = dict(db.execute(text("SELECT * FROM users WHERE id = CAST(:id AS uuid)"), {"id": str(row["id"])}).mappings().one())
    return TokenOut(access_token=create_access_token(str(row["id"]), row["role"], row["password_hash"]), user=_public(row))


@router.post("/password/reset-phone")
def reset_password_with_phone_code(body: PhonePasswordResetIn, request: Request, db: Session = Depends(get_db)):
    """Forgot password with a WhatsApp code from the MSG91 widget (main or fallback channel). Signs every session out,
    like the email reset. A wrong code, an unknown number or an inactive account all get the same answer."""
    from app import account_lifecycle as al

    ip = rate_limit.client_ip(request)
    _check_otp_verify_ip(db, ip)
    claims = _phone_otp_claims(body.request_token)
    if not login_methods.allowed(db, "widget"):
        raise _method_disabled()
    phone10 = _check_phone_code(db, ip, claims, body.code, "reset")
    row = _phone_login_user(db, phone10, claims.get("po"))
    if not row or row["blocked"] or (row.get("account_state") or "active") != "active":
        raise coded_http(400, "INVALID_CODE", "The code is incorrect or has expired.")
    db.execute(
        text(
            """
            UPDATE users SET password_hash = :pw, sessions_revoked_at = NOW(), updated_at = NOW()
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"pw": hash_password(body.new_password), "id": str(row["id"])},
    )
    db.commit()
    al.notify_password_changed(db, row)
    return {"ok": True, "message": "Your password was reset. Please sign in with your new password."}


@router.post("/register", response_model=TokenOut)
def register(body: RegisterIn, request: Request, db: Session = Depends(get_db)):
    if not body.registration_consent:
        raise HTTPException(400, "You must accept the Terms & Conditions and Privacy Policy")
    if body.account_type not in ("customer", "pujari"):
        raise HTTPException(400, "Invalid account type")
    # Validate the referral before consuming the OTP so a bad code does not burn it.
    if body.referral_code:
        from app.referrals import find_referrer_by_code

        referrer_ok = find_referrer_by_code(db, body.referral_code)
        if not referrer_ok or referrer_ok.get("blocked"):
            raise HTTPException(400, "Invalid referral code")
    from app.name_parts import compose_display_name, split_display_name, validate_name_parts

    reg_first = (body.first_name or "").strip()
    reg_middle = (body.middle_name or "").strip()
    reg_last = (body.last_name or "").strip()
    display_name = body.name.strip()
    if body.account_type == "pujari" and (reg_first or reg_last):
        reg_first, reg_middle, reg_last = validate_name_parts(
            first=reg_first or None,
            middle=reg_middle or None,
            last=reg_last or None,
            require_last=True,
            min_last_length=3,
        )
        display_name = compose_display_name(reg_first, reg_middle, reg_last)
    elif body.account_type == "pujari":
        cf, cm, cl = split_display_name(display_name)
        reg_first, reg_middle, reg_last = validate_name_parts(
            first=cf or None,
            middle=cm or None,
            last=cl or None,
            require_last=True,
            min_last_length=3,
        )
        display_name = compose_display_name(reg_first, reg_middle, reg_last)

    # Production schema_migrate is not run on Vercel cold start — heal calendar check if needed.
    from app.schema_migrate import ensure_calendar_preference_schema

    ensure_calendar_preference_schema()
    # The emailed code is checked first, so only someone who controls the mailbox learns whether an account
    # already uses this email or phone (otherwise /register answers "already exists" to anyone who asks).
    _verify_registration_otp(db, body, rate_limit.client_ip(request))
    exists = db.execute(
        text("SELECT id FROM users WHERE email = :e OR phone = :p"),
        {"e": str(body.email), "p": body.phone},
    ).first()
    if exists:
        db.commit()  # the code stays used: a new attempt needs a new OTP
        raise HTTPException(409, "An account with this email or phone already exists")

    user_id = str(uuid4())
    db.execute(
        text(
            """
            INSERT INTO users (id, name, first_name, middle_name, last_name, email, phone, password_hash, role, preferred_language, calendar_preference, phone_verified,
              registration_consent, registration_consent_at, terms_version, privacy_version)
            VALUES (CAST(:id AS uuid), :name, :fn, :mn, :ln, :email, :phone, :pw, :role, :lang, :cal, TRUE,
              TRUE, NOW(), :tv, :pv)
            """
        ),
        {
            "id": user_id,
            "name": display_name,
            "fn": reg_first or None,
            "mn": reg_middle or None,
            "ln": reg_last or None,
            "email": str(body.email),
            "phone": body.phone,
            "pw": hash_password(body.password),
            "role": body.account_type,
            "lang": body.language,
            "cal": body.calendar_preference,
            "tv": body.terms_version or CURRENT_TERMS_VERSION,
            "pv": body.privacy_version or CURRENT_PRIVACY_VERSION,
        },
    )
    db.execute(text("INSERT INTO wallets (user_id) VALUES (CAST(:id AS uuid))"), {"id": user_id})
    if body.account_type == "customer":
        db.execute(
            text(
                """
                INSERT INTO customer_profiles
                  (user_id, location_label, address, address_line1, address_line2, city, district, state, pincode, country,
                   latitude, longitude, preferred_language, calendar_preference)
                VALUES (CAST(:id AS uuid), :loc, :addr, :a1, :a2, :city, :district, :state, :pin, :country, :lat, :lng, :lang, :cal)
                """
            ),
            {
                "id": user_id,
                "loc": body.location,
                "addr": body.address,
                "a1": body.address_line1,
                "a2": body.address_line2,
                "city": body.city,
                "district": body.district,
                "state": body.state,
                "pin": body.pincode,
                "country": body.country or "India",
                "lat": body.latitude,
                "lng": body.longitude,
                "lang": body.language,
                "cal": body.calendar_preference,
            },
        )
    else:
        from app.platform_config import get_setting

        fee_enabled = bool(get_setting(db, "pujari_joining_fee_enabled", False))
        fee_amt = int(get_setting(db, "pujari_joining_fee_paise", 0) or 0) if fee_enabled else 0
        fee_status = "pending" if fee_enabled and fee_amt > 0 else "not_required"
        db.execute(
            text(
                """
                INSERT INTO pujari_profiles
                  (user_id, full_name, first_name, middle_name, last_name, mobile_number,
                   requested_level, verification_status, location_label, address, address_line1, address_line2,
                   city, district, state, pincode, country, latitude, longitude, backup_phone,
                   joining_fee_status, joining_fee_paise)
                VALUES (CAST(:id AS uuid), :full_name, :fn, :mn, :ln, :mobile,
                        :lvl, 'pending', :loc, :addr, :a1, :a2, :city, :district, :state, :pin, :country, :lat, :lng, :backup,
                        :jfs, :jfa)
                """
            ),
            {
                "id": user_id,
                "full_name": display_name,
                "fn": reg_first or None,
                "mn": reg_middle or None,
                "ln": reg_last or None,
                "mobile": body.phone,
                "lvl": body.requested_level or 1,
                "loc": body.location,
                "addr": body.address,
                "a1": body.address_line1,
                "a2": body.address_line2,
                "city": body.city,
                "district": body.district,
                "state": body.state,
                "pin": body.pincode,
                "country": body.country or "India",
                "lat": body.latitude,
                "lng": body.longitude,
                "backup": body.backup_phone,
                "jfs": fee_status,
                "jfa": fee_amt,
            },
        )
    if body.account_type == "pujari":
        from app.referrals import ensure_pujari_referral_code

        ensure_pujari_referral_code(db, user_id)
    else:
        from app.referrals import ensure_customer_referral_code

        ensure_customer_referral_code(db, user_id)
    from app.public_ids import ensure_public_id

    ensure_public_id(db, user_id)
    if body.referral_code:
        from app.referrals import apply_referral_code

        apply_referral_code(db, user_id, body.referral_code)
    try:
        from app.routers.notifications import notify_head_pujaris, notify_ops_staff

        if body.account_type == "pujari":
            notify_ops_staff(
                db,
                title="New Pujari Registration",
                body=f"{display_name} registered as a pujari.",
                category="kyc",
                link="/admin/pujaris",
            )
            notify_head_pujaris(db, pujari_id=user_id, pujari_name=display_name)
        else:
            notify_ops_staff(
                db,
                title="New Customer",
                body=f"{display_name} created a customer account.",
                category="ops",
                link="/admin/customers",
            )
    except Exception:
        pass
    db.commit()
    row = db.execute(text("SELECT * FROM users WHERE id = CAST(:id AS uuid)"), {"id": user_id}).mappings().one()
    try:
        from app.mail.senders import send_welcome_email

        if row.get("email"):
            send_welcome_email(
                to=str(row["email"]),
                customer_name=str(row.get("name") or ""),
                language=str(row.get("preferred_language") or body.language or "en"),
            )
    except Exception:
        pass
    return TokenOut(access_token=create_access_token(user_id, body.account_type), user=_public(dict(row)))


def _mask_email(email: str) -> str:
    name, _, domain = str(email).partition("@")
    return f"{name[:2]}***@{domain}"


def _send_super_admin_otp(db: Session, row: dict) -> None:
    from app.otp_service import issue_email_otp
    from app.sensitive_auth import SUPER_ADMIN_OTP_PER_HOUR

    result = issue_email_otp(
        db,
        email=str(row["email"]),
        purpose="login",
        customer_name=str(row.get("name") or ""),
        language=str(row.get("preferred_language") or "en"),
        # Its own counter, so public OTP requests for this address cannot use up the Super Admin's sends.
        limit_scope="super_admin_login",
        daily_limit=None,
        hourly_limit=SUPER_ADMIN_OTP_PER_HOUR,
    )
    if result.get("ok"):
        return
    if result.get("error") in ("cooldown", "hourly_limit", "rate_limited"):
        wait = result.get("retry_after_seconds")
        raise HTTPException(429, f"Please wait before requesting another OTP{f' ({wait}s)' if wait else ''}")
    if result.get("error") == "unavailable":
        raise rate_limit.unavailable()
    # No OTP means no sign-in: this step never falls back to password alone.
    raise HTTPException(502, result.get("message") or "Could not send your OTP. Please try again shortly.")


def _super_admin_challenge(db: Session, token: str) -> dict:
    try:
        claims = decode_login_challenge(token)
    except ValueError:
        raise coded_http(status.HTTP_401_UNAUTHORIZED, "LOGIN_EXPIRED", "Your sign-in expired. Please start again.") from None
    row = db.execute(
        text("SELECT * FROM users WHERE id = CAST(:id AS uuid)"), {"id": claims.get("sub")}
    ).mappings().first()
    if not row or row["role"] != "super_admin" or claims.get("pv") != password_version(row["password_hash"]):
        raise coded_http(status.HTTP_401_UNAUTHORIZED, "LOGIN_EXPIRED", "Your sign-in expired. Please start again.")
    if row["blocked"]:
        raise coded_http(status.HTTP_403_FORBIDDEN, "ACCOUNT_BLOCKED", ACCOUNT_BLOCKED)
    return dict(row)


PORTAL_ROLES = {
    "customer": ("customer",),
    "pujari": ("pujari", "head_pujari"),
    "admin": ("admin", "super_admin"),
}


@router.post("/login", response_model=LoginOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    identifier = body.identifier.strip()
    ip = rate_limit.client_ip(request)
    # Lock out repeated failures per account and per client before checking the password.
    if rate_limit.is_blocked(db, rate_limit.LOGIN_FAIL_IDENTIFIER, identifier) or rate_limit.is_blocked(
        db, rate_limit.LOGIN_FAIL_IP, ip
    ):
        raise rate_limit.too_many(
            "Too many failed sign-in attempts. Please wait 15 minutes or sign in with a code."
            if login_methods.login_code_enabled(db)
            else "Too many failed sign-in attempts. Please wait 15 minutes, or reset your password."
        )
    phones = [identifier]
    if "@" not in identifier:
        from app.validation_rules import normalize_mobile, phone_lookup_variants

        # A phone may be typed with or without +91 and stored either way (older accounts hold 10 digits).
        try:
            phones = phone_lookup_variants(normalize_mobile(identifier))
        except HTTPException:
            pass
    row = db.execute(
        text("SELECT * FROM users WHERE email = :id OR phone = ANY(:ps) ORDER BY created_at LIMIT 1"),
        {"id": identifier, "ps": phones},
    ).mappings().first()
    from app import captcha_settings

    # Chosen by the sign-in page, never by the account looked up, so asking or not reveals nothing about it.
    if captcha_settings.login_required(db, body.portal):
        from app import captcha

        captcha.require(db, body.captcha_id, body.captcha_answer, purpose="login", ip=ip)
    # An account signs in only through its own portal. Anything else is the same failure as a wrong password,
    # so naming a portal whose switch is off cannot be used to try passwords for another portal's accounts.
    password_ok = bool(row) and verify_password(body.password, row["password_hash"])
    wrong_portal = bool(row) and body.portal is not None and row["role"] not in PORTAL_ROLES[body.portal]
    if not password_ok or wrong_portal:
        rate_limit.record(db, rate_limit.LOGIN_FAIL_IDENTIFIER, identifier)
        rate_limit.record(db, rate_limit.LOGIN_FAIL_IP, ip)
        db.commit()
        raise coded_http(status.HTTP_401_UNAUTHORIZED, "LOGIN_FAILED", "Invalid email/phone or password")
    rate_limit.reset(db, rate_limit.LOGIN_FAIL_IDENTIFIER, identifier)
    db.commit()
    if row["blocked"]:
        raise coded_http(status.HTTP_403_FORBIDDEN, "ACCOUNT_BLOCKED", ACCOUNT_BLOCKED)
    state_error = account_state_error(row)
    if state_error:
        raise state_error
    if row["role"] in ("customer", "pujari", "head_pujari") and not (row.get("public_id") or "").strip():
        from app.public_ids import ensure_public_id

        ensure_public_id(db, str(row["id"]))
        db.commit()
        row = db.execute(text("SELECT * FROM users WHERE id = CAST(:id AS uuid)"), {"id": str(row["id"])}).mappings().one()
    if row["role"] == "super_admin":
        from app import totp
        from app.security import SUPER_ADMIN_LOGIN_MINUTES

        challenge = create_login_challenge(str(row["id"]), row["password_hash"])
        if totp.is_enabled(dict(row)):
            # The code comes from the authenticator app: nothing is emailed. email_hint is worded for app versions
            # that only show "Enter the 6-digit OTP sent to <hint>".
            return LoginOut(
                otp_required=True,
                method="totp",
                challenge_token=challenge,
                email_hint="your authenticator app",
                expires_in_minutes=SUPER_ADMIN_LOGIN_MINUTES,
            )
        _send_super_admin_otp(db, dict(row))
        if not totp.available():
            logger.warning("DATA_ENCRYPTION_KEY is not set: Super Admin authenticator setup is off, emailed code used")
        return LoginOut(
            otp_required=True,
            method="email",
            totp_setup_required=totp.available(),
            challenge_token=challenge,
            email_hint=_mask_email(row["email"]),
            expires_in_minutes=OTP_TTL_MINUTES,
        )
    return LoginOut(access_token=create_access_token(str(row["id"]), row["role"], row["password_hash"]), user=_public(dict(row)))


@router.post("/login/otp/resend")
def resend_super_admin_otp(body: LoginChallengeIn, request: Request, db: Session = Depends(get_db)):
    rate_limit.enforce(db, rate_limit.OTP_REQUEST_IP, rate_limit.client_ip(request))
    from app import totp

    row = _super_admin_challenge(db, body.challenge_token)
    if totp.is_enabled(row):
        # Once the authenticator app is set up, the emailed code no longer signs this account in.
        raise coded_http(400, "TOTP_ENABLED", "Use the 6-digit code from your authenticator app.")
    _send_super_admin_otp(db, row)
    return {"ok": True}


TOTP_ATTEMPTS_MESSAGE = "Too many incorrect codes. Please wait 15 minutes and try again."


def _check_totp_attempts(db: Session, row: dict) -> None:
    if rate_limit.is_blocked(db, rate_limit.TOTP_FAIL_USER, str(row["id"])):
        raise coded_http(429, "OTP_ATTEMPTS_EXCEEDED", TOTP_ATTEMPTS_MESSAGE)


def _totp_failure(db: Session, row: dict, ip: str, reason: str) -> None:
    """Count the wrong code against the address and the account, record it, and refuse."""
    from app.sensitive_auth import log_failure

    log_failure(db, row, "super_admin_login", reason, ip=ip)
    rate_limit.record(db, rate_limit.OTP_VERIFY_FAIL_IP, ip)
    count = rate_limit.record(db, rate_limit.TOTP_FAIL_USER, str(row["id"]))
    db.commit()
    if count >= rate_limit.TOTP_FAIL_USER[1]:
        raise coded_http(429, "OTP_ATTEMPTS_EXCEEDED", TOTP_ATTEMPTS_MESSAGE)
    raise coded_http(status.HTTP_401_UNAUTHORIZED, "INVALID_OTP", "Invalid or expired code")


def _super_admin_session(db: Session, row: dict) -> str:
    return create_access_token(str(row["id"]), row["role"], row["password_hash"], mfa=True)


@router.post("/login/otp/complete", response_model=LoginCompleteOut, response_model_exclude_none=True)
def complete_super_admin_login(body: LoginOtpIn, request: Request, db: Session = Depends(get_db)):
    """Second step of Super Admin sign-in; only this and /login/totp/enroll mint a Super Admin session.

    With the authenticator app set up, the code is the app's 6-digit code or a recovery code. Before that it is
    the emailed code, and a client that sends totp_setup gets the authenticator setup instead of a session."""
    from app import totp
    from app.otp_service import verify_email_otp
    from app.sensitive_auth import log_event, log_failure

    ip = rate_limit.client_ip(request)
    _check_otp_verify_ip(db, ip)
    row = _super_admin_challenge(db, body.challenge_token)

    if totp.is_enabled(row):
        _check_totp_attempts(db, row)
        code = body.code.strip()
        if totp.looks_like_recovery_code(code):
            if not totp.claim_recovery_code(db, str(row["id"]), code):
                _totp_failure(db, row, ip, "wrong_recovery_code")
            log_event(db, row, "super_admin_login", "success", reason="recovery_code_used", ip=ip)
        else:
            if not totp.claim_code(db, row, code):
                _totp_failure(db, row, ip, "wrong_totp")
            log_event(db, row, "super_admin_login", "success", reason="totp", ip=ip)
        rate_limit.reset(db, rate_limit.TOTP_FAIL_USER, str(row["id"]))
        left = totp.recovery_codes_left(db, str(row["id"]))
        db.commit()
        return LoginCompleteOut(access_token=_super_admin_session(db, row), user=_public(row), recovery_codes_left=left)

    verified = verify_email_otp(db, email=str(row["email"]), code=body.code, purpose="login", consume=True)
    if not verified.get("ok"):
        log_failure(db, row, "super_admin_login", "wrong_otp", ip=ip)
        _raise_otp_failure(db, ip, verified, status.HTTP_401_UNAUTHORIZED)
    if body.totp_setup and totp.available():
        # The emailed code proved the account; the session comes only after the authenticator app is set up.
        secret = totp.new_secret()
        uri = totp.provisioning_uri(secret, str(row["email"]))
        log_event(db, row, "super_admin_login", "pending", reason="totp_setup_started", ip=ip)
        db.commit()
        return LoginCompleteOut(
            totp_enrollment={
                "enroll_token": totp.create_enroll_token(row, secret),
                "otpauth_uri": uri,
                "qr_svg": totp.qr_data_uri(uri),
                "secret": secret,
                "expires_in_minutes": totp.ENROLL_MINUTES,
            }
        )
    log_event(db, row, "super_admin_login", "success", ip=ip)
    db.commit()
    return LoginCompleteOut(access_token=_super_admin_session(db, row), user=_public(row))


@router.post("/login/totp/enroll", response_model=TotpEnrollOut)
def enroll_super_admin_totp(body: TotpEnrollIn, request: Request, db: Session = Depends(get_db)):
    """Last step of the first sign-in: the first code from the app turns TOTP on. Recovery codes are shown once."""
    from app import totp
    from app.sensitive_auth import log_event

    ip = rate_limit.client_ip(request)
    _check_otp_verify_ip(db, ip)
    expired = coded_http(status.HTTP_401_UNAUTHORIZED, "LOGIN_EXPIRED", "Your sign-in expired. Please start again.")
    try:
        claims = totp.decode_enroll_token(body.enroll_token)
    except ValueError:
        raise expired from None
    row = db.execute(text("SELECT * FROM users WHERE id = CAST(:id AS uuid)"), {"id": claims.get("sub")}).mappings().first()
    if not row or row["role"] != "super_admin" or claims.get("pv") != password_version(row["password_hash"]):
        raise expired
    row = dict(row)
    if row["blocked"]:
        raise coded_http(status.HTTP_403_FORBIDDEN, "ACCOUNT_BLOCKED", ACCOUNT_BLOCKED)
    if totp.is_enabled(row):
        # Set up already (another tab, or a replayed request): this secret is not the saved one.
        raise expired
    _check_totp_attempts(db, row)
    step = totp.matching_step(claims["secret"], body.code)
    if step is None:
        _totp_failure(db, row, ip, "wrong_totp_setup")
    if not totp.save_secret(db, str(row["id"]), claims["secret"], step):
        db.rollback()
        raise expired
    codes = totp.replace_recovery_codes(db, str(row["id"]))
    rate_limit.reset(db, rate_limit.TOTP_FAIL_USER, str(row["id"]))
    log_event(db, row, "super_admin_login", "success", reason="totp_enrolled", ip=ip)
    db.commit()
    return TotpEnrollOut(access_token=_super_admin_session(db, row), user=_public(row), recovery_codes=codes)


@router.get("/me")
def me(user=Depends(current_user), db: Session = Depends(get_db), creds=Depends(bearer)):
    if user["role"] in ("customer", "pujari", "head_pujari") and not (user.get("public_id") or "").strip():
        from app.public_ids import ensure_public_id

        ensure_public_id(db, str(user["id"]))
        db.commit()
        refreshed = db.execute(text("SELECT * FROM users WHERE id = CAST(:id AS uuid)"), {"id": user["id"]}).mappings().one()
        user = dict(refreshed)
    extra: dict = {}
    if user["role"] == "customer":
        p = db.execute(text("SELECT * FROM customer_profiles WHERE user_id = :id"), {"id": user["id"]}).mappings().first()
        extra["profile"] = row_dict(p) if p else None
    elif user["role"] in ("pujari", "head_pujari"):
        p = db.execute(text("SELECT * FROM pujari_profiles WHERE user_id = :id"), {"id": user["id"]}).mappings().first()
        extra["profile"] = row_dict(p) if p else None
        from app.booking_reschedule import pujari_rating_summary

        extra["rating"] = pujari_rating_summary(db, str(user["id"]))
    # Keep people signed in while they use B-Seva: once a day, hand back a fresh 90-day token to save.
    renewed = _renewed_token(creds, user)
    if renewed:
        extra["renewed_token"] = renewed
    return {**_public(user), **extra}


def _renewed_token(creds, user: dict) -> str | None:
    import jwt as pyjwt

    from app.security import renewed_access_token

    if not creds or not creds.credentials:
        return None
    try:
        payload = pyjwt.decode(creds.credentials, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except pyjwt.PyJWTError:
        return None
    return renewed_access_token(payload, user)


@router.patch("/me")
def patch_me(body: MePatchIn, user=Depends(current_user), db: Session = Depends(get_db)):
    from app.name_parts import compose_display_name, split_display_name, validate_name_parts

    name_keys = {"first_name", "middle_name", "last_name"}
    if name_keys & body.model_fields_set:
        cur = db.execute(
            text(
                "SELECT first_name, middle_name, last_name, name FROM users WHERE id = CAST(:id AS uuid)"
            ),
            {"id": user["id"]},
        ).mappings().first()
        cf, cm, cl = split_display_name((cur or {}).get("name"))
        f = body.first_name if "first_name" in body.model_fields_set else ((cur or {}).get("first_name") or cf)
        m = body.middle_name if "middle_name" in body.model_fields_set else ((cur or {}).get("middle_name") or cm)
        l = body.last_name if "last_name" in body.model_fields_set else ((cur or {}).get("last_name") or cl)
        f, m, l = validate_name_parts(first=f, middle=m, last=l, require_last=True)
        display = compose_display_name(f, m, l)
        db.execute(
            text(
                """
                UPDATE users SET
                  first_name = :f, middle_name = :m, last_name = :l, name = :n, updated_at = NOW()
                WHERE id = CAST(:id AS uuid)
                """
            ),
            {"f": f, "m": m or None, "l": l, "n": display, "id": user["id"]},
        )
    elif body.name:
        db.execute(text("UPDATE users SET name = :v WHERE id = CAST(:id AS uuid)"), {"v": body.name, "id": user["id"]})
    if body.preferred_language:
        db.execute(text("UPDATE users SET preferred_language = :v WHERE id = CAST(:id AS uuid)"), {"v": body.preferred_language, "id": user["id"]})
        if user["role"] == "customer":
            db.execute(
                text("UPDATE customer_profiles SET preferred_language = :v WHERE user_id = CAST(:id AS uuid)"),
                {"v": body.preferred_language, "id": user["id"]},
            )
    if body.calendar_preference:
        db.execute(text("UPDATE users SET calendar_preference = :v WHERE id = CAST(:id AS uuid)"), {"v": body.calendar_preference, "id": user["id"]})
        if user["role"] == "customer":
            db.execute(
                text("UPDATE customer_profiles SET calendar_preference = :v WHERE user_id = CAST(:id AS uuid)"),
                {"v": body.calendar_preference, "id": user["id"]},
            )
    if body.phone is not None:
        from app.validation_rules import normalize_mobile, phone_for_user_account

        mobile = phone_for_user_account(normalize_mobile(body.phone))
        taken = db.execute(
            text("SELECT id FROM users WHERE phone = :p AND id <> CAST(:id AS uuid)"),
            {"p": mobile, "id": user["id"]},
        ).first()
        if taken:
            raise HTTPException(409, "This phone number is already registered")
        db.execute(
            text("UPDATE users SET phone = :p, updated_at = NOW() WHERE id = CAST(:id AS uuid)"),
            {"p": mobile, "id": user["id"]},
        )
        if user["role"] in ("pujari", "head_pujari"):
            # Keep profile mobile in sync (national 10-digit for India, E.164 otherwise)
            profile_mobile = normalize_mobile(body.phone)
            db.execute(
                text("UPDATE pujari_profiles SET mobile_number = :p WHERE user_id = CAST(:id AS uuid)"),
                {"p": profile_mobile, "id": user["id"]},
            )
    db.commit()
    return {"ok": True}


@router.post("/change-password")
def change_password(body: ChangePasswordIn, user=Depends(current_user), db: Session = Depends(get_db)):
    row = db.execute(text("SELECT password_hash FROM users WHERE id = CAST(:id AS uuid)"), {"id": user["id"]}).mappings().one()
    if not verify_password(body.current_password, row["password_hash"]):
        raise HTTPException(400, "Current password is incorrect")
    if body.current_password == body.new_password:
        raise HTTPException(400, "New password must be different from current password")
    from app.account_lifecycle import notify_password_changed

    new_hash = hash_password(body.new_password)
    # Ends every other session; the caller gets a fresh token below, issued after this moment.
    db.execute(
        text(
            """
            UPDATE users SET password_hash = :pw, updated_at = NOW(), sessions_revoked_at = :revoked
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"pw": new_hash, "id": user["id"], "revoked": datetime.now(timezone.utc)},
    )
    db.commit()
    notify_password_changed(db, user)
    return {
        "ok": True,
        "message": "Password updated successfully",
        "access_token": create_access_token(str(user["id"]), user["role"], new_hash, mfa=user["role"] == "super_admin"),
    }
