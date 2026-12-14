"""Central pricing: base + location + surge/weekend − discount + GST."""
from __future__ import annotations

import json
from datetime import date, datetime
from typing import Any

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.platform_config import get_setting

DEFAULT_DAKSHINA_SHARE_PERCENT = 85.0


def dakshina_share_percent(service: Any | None = None, package_type: str | None = None) -> float:
    """Pujari dakshina % for a puja. Default 85; admin can override per service.
    Premium bookings use the separate Premium % when one is set, else the Standard %."""
    raw = None
    if service is not None and hasattr(service, "get"):
        if str(package_type or "").lower() == "premium":
            raw = service.get("premium_dakshina_share_percent")
            if raw is not None:
                try:
                    if 0 <= float(raw) <= 100:
                        return float(raw)
                except (TypeError, ValueError):
                    pass
        raw = service.get("dakshina_share_percent")
    try:
        value = float(raw) if raw is not None else DEFAULT_DAKSHINA_SHARE_PERCENT
    except (TypeError, ValueError):
        value = DEFAULT_DAKSHINA_SHARE_PERCENT
    if value < 0 or value > 100:
        return DEFAULT_DAKSHINA_SHARE_PERCENT
    return value


def _positive_paise(service: Any | None, key: str) -> int | None:
    raw = service.get(key) if service is not None and hasattr(service, "get") else None
    try:
        value = int(raw) if raw is not None else 0
    except (TypeError, ValueError):
        return None
    return value if value > 0 else None


def dakshina_fixed_paise(service: Any | None = None, package_type: str | None = None) -> int | None:
    """Fixed pujari dakshina per booking (paise) when the admin set one, else None (use the %).
    Premium bookings use the separate Premium amount when one is set, else the Standard amount."""
    standard = _positive_paise(service, "dakshina_amount_paise")
    if standard is None:
        return None
    if str(package_type or "").lower() == "premium":
        return _positive_paise(service, "premium_dakshina_amount_paise") or standard
    return standard


def pujari_dakshina_paise(service: Any | None, base_paise: int, package_type: str | None = None) -> int:
    """Pujari's share of the main puja price: the admin's fixed amount for this package if set, else the %.
    Never more than the main puja price itself, so the platform share can't go negative."""
    base = max(0, int(base_paise or 0))
    fixed = dakshina_fixed_paise(service, package_type)
    if fixed is not None:
        return min(fixed, base)
    return int(round(base * dakshina_share_percent(service, package_type) / 100))


def premium_includes_samagri(service: Any, package_type: str | None, mode: str | None = None) -> bool:
    """Premium home pujas include the samagri kit at no extra cost, where the puja offers a kit
    (Offer on Booking = Yes). B-Seva pays the pujari for the kit out of its own share."""
    return (
        str(package_type or "").lower() == "premium"
        and str(mode or "") != "virtual"
        and bool(service.get("samagri_available"))
    )


def _weekend_days(db: Session) -> set[int]:
    """ISO weekday: Mon=1 … Sun=7. Default Sat+Sun."""
    raw = get_setting(db, "weekend_days", [6, 7])
    if isinstance(raw, list):
        return {int(x) for x in raw}
    return {6, 7}


def surge_amount_from_mode(
    base: int,
    mode: str | None,
    percent: float | None,
    paise: int | None,
) -> int:
    """Percent of base, or a fixed paise amount — never both."""
    mode_n = str(mode or "percent").strip().lower()
    if mode_n in {"amount", "fixed", "paise", "rupees"}:
        try:
            return max(0, int(paise or 0))
        except (TypeError, ValueError):
            return 0
    try:
        pct = float(percent or 0)
    except (TypeError, ValueError):
        pct = 0.0
    if pct <= 0:
        return 0
    return max(0, int(round(int(base or 0) * pct / 100.0)))


def festival_date_set(raw: Any) -> set[str]:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            raw = [p.strip() for p in raw.replace(";", ",").split(",")]
    if not isinstance(raw, (list, tuple, set)):
        return set()
    out: set[str] = set()
    for item in raw:
        s = str(item or "").strip()[:10]
        if len(s) == 10 and s[4] == "-" and s[7] == "-":
            out.add(s)
    return out


def location_adjustment_paise(db: Session, service_id: str, city: str | None) -> int:
    if not city:
        return 0
    row = db.execute(
        text(
            """
            SELECT adjustment_paise FROM location_prices
            WHERE active = TRUE
              AND (service_id IS NULL OR service_id = CAST(:sid AS uuid))
              AND lower(city) = lower(:city)
            ORDER BY service_id NULLS LAST
            LIMIT 1
            """
        ),
        {"sid": service_id, "city": city.strip()},
    ).first()
    return int(row[0]) if row else 0


def surge_paise(
    db: Session,
    *,
    service_id: str,
    base: int,
    city: str | None,
    booking_date: date | None,
) -> tuple[int, str | None]:
    """Return (surge_amount_paise, reason). Weekend + selected festival dates stack."""
    peak_fee = 0
    reason = None

    if booking_date and booking_date.isoweekday() in _weekend_days(db):
        amt = surge_amount_from_mode(
            base,
            get_setting(db, "weekend_surge_mode", "percent"),
            get_setting(db, "weekend_surge_percent", 0),
            get_setting(db, "weekend_surge_paise", 0),
        )
        if amt > 0:
            peak_fee += amt
            reason = "weekend"

    fest_dates = festival_date_set(get_setting(db, "festival_surge_dates", []))
    if booking_date and booking_date.isoformat() in fest_dates:
        amt = surge_amount_from_mode(
            base,
            get_setting(db, "festival_surge_mode", "amount"),
            get_setting(db, "festival_surge_percent", 0),
            get_setting(db, "festival_surge_paise", 0),
        )
        if amt > 0:
            peak_fee += amt
            reason = "festival" if reason is None else f"{reason}+festival"

    # Configurable surge rules table (optional)
    try:
        rows = db.execute(
            text(
                """
                SELECT percent_increase, fixed_paise, label, city, applies_weekend
                FROM surge_rules
                WHERE active = TRUE
                  AND (service_id IS NULL OR service_id = CAST(:sid AS uuid))
                  AND (valid_from IS NULL OR valid_from <= COALESCE(:d, CURRENT_DATE))
                  AND (valid_to IS NULL OR valid_to >= COALESCE(:d, CURRENT_DATE))
                ORDER BY priority DESC
                """
            ),
            {"sid": service_id, "d": booking_date},
        ).mappings().all()
    except Exception:
        rows = []

    for r in rows:
        if r.get("city") and city and str(r["city"]).lower() != city.strip().lower():
            continue
        if r.get("city") and not city:
            continue
        if r.get("applies_weekend") and booking_date and booking_date.isoweekday() not in _weekend_days(db):
            continue
        if r.get("applies_weekend") is False and booking_date and booking_date.isoweekday() in _weekend_days(db):
            # rule is for non-weekend only — skip on weekend if already have weekend
            pass
        pct = float(r.get("percent_increase") or 0)
        fixed = int(r.get("fixed_paise") or 0)
        amt = int(round(base * pct / 100)) + fixed
        if amt > peak_fee:
            peak_fee = amt
            reason = r.get("label") or "surge"

    return peak_fee, reason


def customer_fee_settings(db: Session) -> dict:
    """Admin-set fees added to every booking: a flat platform fee and a gateway fee percentage."""
    try:
        platform = max(0, int(get_setting(db, "customer_platform_fee_paise", 900)))
    except (TypeError, ValueError):
        platform = 900
    fee = gateway_fee_entry(db, applied_fee_gateway(db))
    return {"platform_fee_paise": platform, "gateway_fee_percent": fee["percent"], "gateway_name": fee["name"]}


# Gateway fee entries Super Admin edits: (name setting, percent setting, default name).
GATEWAY_FEE_KEYS = {
    "cashfree": ("cashfree_fee_name", "cashfree_fee_percent", "Cashfree"),
    "razorpay": ("payment_gateway_name", "payment_gateway_fee_percent", "Razorpay"),
}


def gateway_fee_entry(db: Session, key: str) -> dict:
    name_key, percent_key, default_name = GATEWAY_FEE_KEYS.get(key, GATEWAY_FEE_KEYS["razorpay"])
    try:
        percent = min(100.0, max(0.0, float(get_setting(db, percent_key, 2))))
    except (TypeError, ValueError):
        percent = 2.0
    name = str(get_setting(db, name_key, default_name) or "").strip() or default_name
    return {"key": key, "name": name, "percent": percent}


def applied_fee_gateway(db: Session) -> str:
    """Which gateway's fee customers pay. "auto" follows the gateway collecting payments (PAYMENT_GATEWAY)
    and, with none configured, keeps the Razorpay entry customers were charged before."""
    chosen = str(get_setting(db, "customer_fee_gateway", "auto") or "auto").strip().lower()
    if chosen in GATEWAY_FEE_KEYS:
        return chosen
    from app.payments.providers import active_gateway

    provider = active_gateway()
    return provider.name if provider and provider.name in GATEWAY_FEE_KEYS else "razorpay"


def compute_quote(
    db: Session,
    *,
    service: Any,
    package_type: str = "standard",
    city: str | None = None,
    booking_date: date | None = None,
    discount_paise: int = 0,
    wallet_credit_paise: int = 0,
    include_samagri: bool | None = None,
    include_alankaram: bool | None = None,
    include_food: bool | None = None,
    mode: str | None = None,
    country: str | None = None,
) -> dict:
    # Prefer explicit main_puja component when set; else basic/standard/premium package price.

    def _pkg(key: str) -> int:
        raw = service.get(key)
        if raw is not None:
            try:
                return int(raw)
            except (TypeError, ValueError):
                pass
        return 0

    virtual_tier = None
    if str(mode or "") == "virtual":
        from app.timezones import is_india_country

        virtual_tier = "domestic" if is_india_country(country) else "international"
        key = "virtual_domestic_price_paise" if virtual_tier == "domestic" else "virtual_international_price_paise"
        virt = _pkg(key) or _pkg("online_nri_price_paise")
        if virt <= 0:
            raise ValueError("Virtual Puja price is not configured for this service")
        base = virt
    else:
        main = service.get("main_puja_price_paise")
        if main is not None:
            base = int(main)
            std = _pkg("standard_price_paise")
            if package_type == "premium":
                prem = _pkg("premium_price_paise")
                if prem > std:
                    base = base + (prem - std)
            elif package_type == "basic":
                basic = _pkg("basic_price_paise")
                if basic > 0 and std > basic:
                    base = max(0, base - (std - basic))
        else:
            if package_type == "premium":
                base = _pkg("premium_price_paise")
            elif package_type == "basic":
                base = _pkg("basic_price_paise") or _pkg("standard_price_paise")
            else:
                base = _pkg("standard_price_paise")

    def _comp(key: str, default: int = 0) -> int:
        try:
            return max(0, int(service.get(key) if service.get(key) is not None else default))
        except (TypeError, ValueError):
            return default

    from app.service_addons import customer_samagri_price_paise

    samagri_list = customer_samagri_price_paise(db, service)
    alankaram = _comp("alankaram_price_paise")
    food = _comp("food_price_paise")
    alankaram_list = alankaram
    samagri_prov = (service.get("samagri_provider") or "included").lower()
    alankaram_prov = (service.get("alankaram_provider") or "included").lower()
    food_prov = (service.get("food_provider") or "included").lower()

    # Explicit customer opt-in (booking wizard): charge as reimbursable line items.
    # Always allow Samagri / Alankaram opt-in for every puja (availability flags no longer hide options).
    if include_samagri is not None or include_alankaram is not None or include_food is not None:
        food_on = bool(service.get("food_available"))
        samagri_charge = samagri_list if include_samagri and samagri_list > 0 else 0
        alankaram_charge = alankaram_list if include_alankaram and alankaram_list > 0 else 0
        food_charge = food if include_food and food_on and food > 0 else 0
        reimbursement = 0
        samagri_reimbursed = 0
        if include_samagri:
            samagri_prov = "reimbursable"
            if samagri_charge:
                reimbursement += samagri_charge
                samagri_reimbursed = samagri_charge
        if include_alankaram:
            alankaram_prov = "reimbursable"
            if alankaram_charge:
                reimbursement += alankaram_charge
        if include_food and food_charge:
            reimbursement += food_charge
            food_prov = "reimbursable"
    else:
        # Legacy: customer pays when included or reimbursable.
        chargeable_providers = {"included", "reimbursable"}
        samagri_charge = samagri_list if samagri_prov in chargeable_providers else 0
        alankaram_charge = alankaram if alankaram_prov in chargeable_providers else 0
        food_charge = food if food_prov in chargeable_providers else 0
        reimbursement = 0
        samagri_reimbursed = 0
        if samagri_prov == "reimbursable":
            reimbursement += samagri_list
            samagri_reimbursed = samagri_list
        if alankaram_prov == "reimbursable":
            reimbursement += alankaram
        if food_prov == "reimbursable":
            reimbursement += food

    # Premium includes the kit: the customer is not charged for it, the pujari is still repaid for buying it,
    # and that repayment comes out of B-Seva's share.
    samagri_in_premium = premium_includes_samagri(service, package_type, mode) and samagri_list > 0
    kit_paid_by_bseva = 0
    if samagri_in_premium:
        reimbursement = reimbursement - samagri_reimbursed + samagri_list
        samagri_charge = 0
        samagri_prov = "premium_included"
        kit_paid_by_bseva = samagri_list

    components_total = samagri_charge + alankaram_charge + food_charge

    loc_adj = location_adjustment_paise(db, str(service["id"]), city)
    adjusted_base = max(0, base + loc_adj)
    peak, peak_reason = surge_paise(
        db, service_id=str(service["id"]), base=adjusted_base, city=city, booking_date=booking_date
    )
    # Share split is on main puja only — components/reimbursements stay separate.
    subtotal = max(
        0,
        adjusted_base + peak + components_total - int(discount_paise or 0) - int(wallet_credit_paise or 0),
    )
    pujari_share = pujari_dakshina_paise(service, adjusted_base, package_type)
    platform_fee = adjusted_base - pujari_share - kit_paid_by_bseva
    pricing = db.execute(text("SELECT * FROM pricing_config WHERE id = 1")).mappings().one()
    from app.tax_config import quote_tax

    tax = quote_tax(
        db,
        amounts=[
            ("puja", f"{service.get('name') or 'Puja'} – {str(package_type or 'standard').title()} Package", adjusted_base),
            ("surge", "Weekend / festival surge", peak),
            ("samagri", "Samagri Package", samagri_charge),
            ("alankaram", "Alankaram", alankaram_charge),
            ("food", "Food / Prasadam", food_charge),
        ],
        discount_paise=int(discount_paise or 0) + int(wallet_credit_paise or 0),
        rate=float(pricing["gst_percent"]),
    )
    fees = customer_fee_settings(db)
    customer_platform_fee = fees["platform_fee_paise"]

    def fee_tax(line_type: str, description: str, paise: int) -> dict:
        # Fees are charged in full, so a puja discount never reduces them.
        return quote_tax(
            db,
            amounts=[(line_type, description, paise)],
            discount_paise=0,
            rate=float(pricing["gst_percent"]),
        )

    platform_tax = fee_tax("platform_fee", "Platform Fee", customer_platform_fee)
    gateway_label = f"{fees['gateway_name']} Transaction Fee"
    # The gateway charges on everything it collects, so the percentage covers tax and the platform fee too.
    before_gateway = subtotal + int(tax["tax_paise"]) + customer_platform_fee + int(platform_tax["tax_paise"])
    gateway_fee = int(round(before_gateway * fees["gateway_fee_percent"] / 100))
    gateway_tax = fee_tax("gateway_fee", gateway_label, gateway_fee)
    tax_lines = [*tax["lines"], *platform_tax["lines"], *gateway_tax["lines"]]
    gst_amt = int(tax["tax_paise"]) + int(platform_tax["tax_paise"]) + int(gateway_tax["tax_paise"])
    taxable_total = subtotal + customer_platform_fee + gateway_fee
    rates = {line["gst_rate"] for line in tax_lines}
    gst_pct = rates.pop() if len(rates) == 1 else round(gst_amt * 100 / taxable_total, 2) if taxable_total else 0.0
    total = taxable_total + gst_amt
    return {
        "basePrice": base,
        "mainPuja": base,
        "samagri": samagri_charge,
        "alankaram": alankaram_charge,
        "foodPrasadam": food_charge,
        "samagriListPrice": samagri_list,
        "alankaramListPrice": alankaram_list if include_alankaram is not None else alankaram,
        "foodListPrice": food,
        "componentsTotal": components_total,
        "pujariReimbursement": reimbursement,
        "samagriProvider": samagri_prov,
        "alankaramProvider": alankaram_prov,
        "foodProvider": food_prov,
        "includeSamagri": True if samagri_in_premium else (bool(include_samagri) if include_samagri is not None else None),
        "samagriIncludedInPremium": samagri_in_premium,
        "samagriPaidByBseva": kit_paid_by_bseva,
        "includeAlankaram": bool(include_alankaram) if include_alankaram is not None else None,
        "includeFood": bool(include_food) if include_food is not None else None,
        "locationAdjustment": loc_adj,
        "platformFee": platform_fee,
        "pujariShare": pujari_share,
        "peakFee": peak,
        "peakReason": peak_reason,
        "discount": int(discount_paise or 0),
        "walletCredit": int(wallet_credit_paise or 0),
        "subtotal": subtotal,
        "customerPlatformFee": customer_platform_fee,
        "gatewayFee": gateway_fee,
        "gatewayFeePercent": fees["gateway_fee_percent"],
        "gatewayName": fees["gateway_name"],
        "gstPercent": gst_pct,
        "gstAmount": gst_amt,
        "taxLines": tax_lines,
        "totalAmount": total,
        "currency": pricing.get("currency") or "INR",
        "mode": str(mode or ""),
        "virtualPriceTier": virtual_tier,
    }


def parse_booking_date(value) -> date | None:
    if value is None:
        return None
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, str):
        return date.fromisoformat(value[:10])
    return None
