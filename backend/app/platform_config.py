"""Central platform settings (DB-backed feature flags / business config)."""
from __future__ import annotations

import json
from typing import Any

from sqlalchemy import text
from sqlalchemy.orm import Session

_DEFAULTS: dict[str, Any] = {
    "virtual_puja_enabled": False,
    "seva_events_enabled": True,
    "chadhava_enabled": True,
    "pravachan_enabled": True,
    "service_area_unavailable_heading": "BSeva is not available in this area yet",
    "service_area_unavailable_description": (
        "We could not find an eligible BSeva pujari near this location. "
        "Please try another address or check again soon."
    ),
    # Note on the pujari's booking screen when the customer did not take B-Seva's Samagri/Alankaram kit.
    # Blank = the built-in translated text in the pujari's own language.
    "pujari_customer_arranges_samagri_text": "",
    # Puja time slots customers choose from (they may also enter another time): first and last start, and the gap.
    "booking_slot_start": "05:00",
    "booking_slot_end": "20:30",
    "booking_slot_minutes": 30,
    "pujari_settlement_days": 3,
    "reschedule_enabled": True,
    "reschedule_cutoff_hours": 48,
    "reschedule_fee_enabled": False,
    "reschedule_first_fee_paise": 0,
    "reschedule_subsequent_fee_paise": 0,
    "reschedule_performance_rule_enabled": False,
    "reschedule_performance_min_rating": 4,
    "reschedule_performance_fee_paise": 0,
    "customer_platform_fee_paise": 900,
    # Gateway fee added to customer bills. One name + percentage per gateway; customer_fee_gateway picks which
    # applies: "auto" (the gateway that collects payments, i.e. PAYMENT_GATEWAY), "cashfree" or "razorpay".
    # payment_gateway_name / payment_gateway_fee_percent are the Razorpay entry (their original keys).
    "payment_gateway_name": "Razorpay",
    "payment_gateway_fee_percent": 2,
    "cashfree_fee_name": "Cashfree",
    "cashfree_fee_percent": 2,
    "customer_fee_gateway": "auto",
    # Customer wallet: when off, customers pay only through the payment gateway (no wallet payments, top-ups
    # or wallet rewards). Pujari wallets are not affected. Not set (None) = automatic: off wherever an online gateway
    # is configured, on only where there is none (app.customer_wallet). A Super Admin may set it either way.
    "customer_wallet_enabled": None,
    # B-Seva app: open Cashfree's payment page inside the app instead of on the website. Turn on only after the app
    # names are approved in the Cashfree dashboard (live payments are refused otherwise). Older apps ignore it.
    "pay_inside_app_enabled": False,
    # Bank payouts go only to pujari bank / UPI details verified with Cashfree Secure ID (Super Admin only).
    "payout_require_verified_details": True,
    "loyalty_pujari_puja_count": 10,
    "loyalty_pujari_reward_paise": 50000,
    "loyalty_pujari_active": True,
    "referral_customer_reward_paise": 10000,
    "referral_pujari_reward_paise": 10000,
    "referral_customer_active": True,
    "referral_pujari_active": True,
    "puja_start_otp_before_minutes": 15,
    "pujari_location_tracking_before_minutes": 15,
    "pujari_full_booking_details_before_hours": 20,
    "pujari_gps_update_interval_seconds": 60,
    "customer_tracking_refresh_seconds": 60,
    "pujari_arrival_radius_meters": 50,
    "pujari_arrival_confirm_pings": 2,
    "puja_complete_otp_before_minutes": 15,
    "puja_otp_expiry_minutes": 240,
    "puja_complete_otp_expiry_minutes": 480,
    "puja_otp_resend_cooldown_seconds": 60,
    "puja_otp_max_requests_per_hour": 5,
    "puja_otp_max_verify_attempts": 5,
    "puja_otp_lock_minutes": 10,
    "bseva_whatsapp_number": "919014654994",
    "email_from_accounts": "accounts@b-seva.com",
    "email_from_support": "support@b-seva.com",
    "support_phone": "",
    "support_email": "",
    "email_from_admin": "admin@b-seva.com",
    "email_from_info": "info@b-seva.com",
    "email_from_contact": "contact@b-seva.com",
    "invoice_brand_name": "BSeva",
    "invoice_company_name": "B-SEVA PRIVATE LIMITED",
    "invoice_company_address": "Divyasree Holdings Pvt Ltd, Plot No. 5 & 43, HITEC City Layout, Madhapur, Shaikpet, Hyderabad – 500081, Telangana, India",
    "invoice_company_state": "Telangana",
    "invoice_company_pincode": "500081",
    "invoice_company_email": "support@b-seva.com",
    "invoice_company_phone": "",
    "invoice_gstin": "36AAPCB2396C1ZK",
    "invoice_pan": "",
    "invoice_website": "www.b-seva.com",
    "invoice_logo_path": "",
    "invoice_prefix_customer": "BSEVA",
    "invoice_prefix_settlement": "INV-S",
    "invoice_signatory_name": "",
    "invoice_signatory_designation": "Authorized Signatory",
    "invoice_sac_code": "999799",
    "invoice_hsn_code": "",
    "invoice_terms": "This invoice is issued for puja/religious services booked on BSeva. GST, if charged, is as applicable under Indian tax law. Disputes are subject to Hyderabad jurisdiction.",
    "invoice_notes": "Thank you for choosing BSeva.",
    # Pujari joining fee (optional)
    "pujari_joining_fee_enabled": False,
    "pujari_joining_fee_paise": 0,
    # Pujari no-show: 100% of that puja's cost is deducted from the pujari wallet
    "pujari_no_show_penalty_enabled": True,
    # Pujari cancelling an accepted booking: allow it on a zero or negative wallet, down to this limit
    "pujari_cancel_low_wallet_enabled": True,
    "pujari_cancel_wallet_negative_limit_paise": 300000,
    # Cancellation charges (customer) — % of booking total
    "customer_cancel_fee_over_48h_percent": 10,
    "customer_cancel_fee_24_48h_percent": 50,
    "customer_cancel_fee_under_24h_percent": 100,
    "customer_cancel_min_hours": 24,
    # Cancellation charges (pujari) — % of booking total; under 24h = 100% of puja cost (no-show)
    "pujari_cancel_fee_over_48h_percent": 10,
    "pujari_cancel_fee_24_48h_percent": 50,
    "pujari_cancel_fee_under_24h_percent": 100,
    "pujari_cancel_min_hours": 24,
    # CAPTCHA (public registration) — keys via env, not stored as secrets in DB
    # Suggested puja package list prices (paise) — Admin overrides per service
    "default_package_basic_paise": 249900,
    "default_package_standard_paise": 349900,
    "default_package_premium_paise": 449900,
    # Optional Samagri kit on booking when a puja has no per-service price set (₹500 default)
    "default_samagri_kit_price_paise": 50000,
    # Admin reassignment distance rings (km)
    "assign_distance_rings_km": [10, 15, 20, 30],
    # After puja end, pujari unavailable for this many hours (same before puja start)
    "pujari_schedule_buffer_hours": 4,
    "weekend_surge_mode": "percent",
    "weekend_surge_percent": 0,
    "weekend_surge_paise": 0,
    "festival_surge_mode": "amount",
    "festival_surge_percent": 0,
    "festival_surge_paise": 0,
    "festival_surge_dates": [],
    "support_categories": [
        "booking",
        "payment",
        "cancellation_refund",
        "puja_seva",
        "pujari",
        "customer",
        "samagri",
        "rescheduling",
        "technical",
        "other",
    ],
}


def get_setting(db: Session, key: str, default: Any = None) -> Any:
    row = db.execute(
        text("SELECT value FROM platform_settings WHERE key = :k"),
        {"k": key},
    ).first()
    if not row:
        return _DEFAULTS.get(key, default)
    val = row[0]
    if isinstance(val, str):
        try:
            return json.loads(val)
        except Exception:
            return val
    return val


def get_all_settings(db: Session) -> dict[str, Any]:
    out = dict(_DEFAULTS)
    try:
        rows = db.execute(text("SELECT key, value, description, updated_at FROM platform_settings")).mappings().all()
        for r in rows:
            out[r["key"]] = r["value"]
    except Exception:
        pass
    return out


def set_setting(db: Session, key: str, value: Any, user_id: str | None = None) -> None:
    db.execute(
        text(
            """
            INSERT INTO platform_settings (key, value, updated_by, updated_at)
            VALUES (:k, CAST(:v AS jsonb), CAST(:u AS uuid), NOW())
            ON CONFLICT (key) DO UPDATE SET
              value = EXCLUDED.value,
              updated_by = EXCLUDED.updated_by,
              updated_at = NOW()
            """
        ),
        {
            "k": key,
            "v": json.dumps(value),
            "u": user_id,
        },
    )
