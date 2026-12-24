"""Booking visibility: time-gated full details for pujaris; public pujari DTO."""
from __future__ import annotations

from datetime import date, datetime, time

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.domain import hours_until, row_dict
from app.meetings.service import public_invite_url_for
from app.platform_config import get_setting


def pujari_hours_before_full(db: Session) -> float:
    return float(get_setting(db, "pujari_full_booking_details_before_hours", 20))


def area_only(location_label: str | None) -> str | None:
    """The last part of an address (the area), which a pujari sees before the full details open."""
    return str(location_label).split(",")[-1].strip() if location_label else location_label


def can_pujari_see_full(db: Session, booking_date: date, start: time) -> bool:
    return hours_until(booking_date, start) <= pujari_hours_before_full(db)


def pujari_details_open(db: Session, booking: dict) -> bool:
    """booking_for_role's rule for a booking summary (booking_status, and dates as sent to the apps)."""
    if booking.get("booking_status") in ("in_progress", "completed", "cancelled"):
        return True
    day, start = booking.get("booking_date"), booking.get("start_time")
    if not day or not start:
        return False
    return can_pujari_see_full(db, date.fromisoformat(str(day)[:10]), time.fromisoformat(str(start)))


# What the customer pays and how. The pujari sees only their own amount (pujari_payable_paise) and the
# Samagri / Alankaram / Food amounts they are reimbursed for.
CUSTOMER_PRICE_KEYS = (
    "base_price_paise",
    "main_puja_charge_paise",
    "platform_fee_paise",
    "customer_platform_fee_paise",
    "gst_amount_paise",
    "gst_percent",
    "gateway_fee_paise",
    "gateway_fee_percent",
    "gateway_name",
    "discount_paise",
    "peak_fee_paise",
    "total_paise",
    "payment_status",
    "payment_provider",
    "payment_expires_at",
    "refund_paise",
    "wallet_credit_paise",
    "cancel_fee_paise",
)


def fallback_pujari_payable(data: dict) -> int:
    """For older bookings without a stored pujari amount: the same rule the web screens used (base price
    minus B-Seva's fee, 15% when the fee was not recorded)."""
    base = int(data.get("base_price_paise") or 0)
    fee = int(data.get("platform_fee_paise") or 0) or round(base * 0.15)
    return max(0, base - fee)


def hide_customer_prices(data: dict) -> None:
    """Keep the pujari's own Dakshina, drop the customer's prices and payment details."""
    if data.get("pujari_payable_paise") is None:
        data["pujari_payable_paise"] = fallback_pujari_payable(data)
    for key in CUSTOMER_PRICE_KEYS:
        data.pop(key, None)


PUBLIC_PUJARI_KEYS = {
    "id",
    "name",
    "approved_level",
    "verification_status",
    "available",
    "location_label",
    "distance_km",
    "experience_years",
    "languages",
    "specializations",
    "city",
}


def public_pujari(row: dict) -> dict:
    """Strip sensitive fields for pre-booking discovery."""
    out = {k: row.get(k) for k in PUBLIC_PUJARI_KEYS if k in row}
    # Never expose phone/bank/docs on public list
    out.pop("phone", None)
    return out


def _attach_invite_urls(db: Session, data: dict, *, reveal_meet: bool) -> None:
    token = data.get("meeting_invite_token")
    public = public_invite_url_for(str(token) if token else None)
    if reveal_meet:
        if public:
            data["public_invite_url"] = public
        data["meeting_link_visible"] = True
    else:
        data.pop("meeting_url", None)
        data.pop("public_invite_url", None)
        data.pop("meeting_invite_token", None)
        data.pop("google_calendar_event_id", None)
        data["meeting_link_visible"] = False
        if str(data.get("mode") or "") == "virtual":
            hours = int(pujari_hours_before_full(db))
            data["meeting_reveal_note"] = (
                f"Google Meet link unlocks within {hours} hours before your scheduled virtual puja."
            )


def booking_for_role(db: Session, booking: dict, user: dict) -> dict:
    """Return role/time-appropriate booking representation."""
    data = row_dict(booking) if not isinstance(booking, dict) else dict(booking)
    role = user.get("role")
    if role in ("pujari", "head_pujari") and data.get("status") == "awaiting_payment":
        # Not a booking yet for the pujari: it exists only once the customer's payment is verified.
        raise PermissionError("awaiting_payment")

    def _finish() -> dict:
        from app.pujari_team import enrich_booking_pujari_team

        enrich_booking_pujari_team(data)
        try:
            # The customer invoice is only linked for the customer and admins, never the Pujari.
            if role in ("pujari", "head_pujari"):
                raise LookupError
            inv = db.execute(
                text(
                    """
                    SELECT id, invoice_number FROM invoices
                    WHERE booking_id = CAST(:id AS uuid) AND invoice_type = 'customer'
                    ORDER BY created_at ASC LIMIT 1
                    """
                ),
                {"id": str(data.get("id"))},
            ).mappings().first()
            if inv:
                data["invoice_id"] = str(inv["id"])
                data["invoice_number"] = inv["invoice_number"]
        except Exception:
            pass
        if role in ("pujari", "head_pujari"):
            data.pop("invoice_id", None)
            data.pop("invoice_number", None)
        for secret in ("start_otp_code", "complete_otp_code"):
            data.pop(secret, None)
        return data

    # Read before the customer view below shows paid pending bookings as confirmed.
    awaiting_acceptance = data.get("status") in ("pending", "pending_acceptance")
    date_passed = False

    if role == "customer":
        from app.booking_attention import is_past_open_booking

        # Its day is over without the puja being started or closed: the team follows it up from the admin
        # "date passed" / "not completed" queues, so the customer sees "Date passed", not a live booking.
        date_passed = is_past_open_booking(
            data.get("status"), data.get("pujari_id"), data.get("needs_reassignment"), data.get("booking_date")
        )
        paid = str(data.get("payment_status") or "").lower() in ("paid", "successful", "completed")
        # A rescheduled puja has no pujari yet, so telling the customer it is confirmed would be untrue.
        waiting_after_reschedule = awaiting_acceptance and int(data.get("reschedule_count") or 0) > 0
        if paid and data.get("status") in ("pending", "pending_acceptance", "confirmed") and not waiting_after_reschedule:
            data["status"] = "confirmed"
            data["customer_display_status"] = "confirmed"
        else:
            data["customer_display_status"] = data.get("status")
        if date_passed:
            data["customer_display_status"] = "date_passed"
    else:
        # Operational roles retain the unmodified workflow state.
        data["internal_status"] = data.get("status")

    if role in ("admin", "super_admin"):
        data["details_level"] = "full"
        data["pujari_details_visible"] = True
        from app.head_bookings import head_who_assigned

        data["assigned_by_head_name"] = head_who_assigned(db, data)
        _attach_invite_urls(db, data, reveal_meet=True)
        return _finish()

    bd = data.get("booking_date")
    st = data.get("start_time")
    if isinstance(bd, str):
        bd = date.fromisoformat(bd[:10])
    if isinstance(st, str):
        parts = st.split(":")
        st = time(int(parts[0]), int(parts[1]))

    within_window = False
    if data.get("status") in ("in_progress", "completed"):
        within_window = True
    elif isinstance(bd, date) and isinstance(st, time):
        within_window = can_pujari_see_full(db, bd, st)

    if role == "customer" and str(data.get("customer_id")) == str(user.get("id")):
        reveal = within_window and not awaiting_acceptance
        data["details_level"] = "full" if reveal else "customer_basic"
        data["pujari_details_visible"] = reveal
        if not reveal:
            for k in (
                "pujari_name",
                "pujari_phone",
                "pujari_email",
                "pujari_id",
            ):
                data.pop(k, None)
            hours = int(pujari_hours_before_full(db))
            if not date_passed:
                data["pujari_reveal_note"] = (
                    "Pujari details will be shared once a pujari accepts your booking."
                    if within_window
                    else f"Pujari details will be shared within {hours} hours before your scheduled puja."
                )
        _attach_invite_urls(db, data, reveal_meet=reveal)
        if date_passed:
            data.pop("meeting_reveal_note", None)
        return _finish()

    if role in ("pujari", "head_pujari"):
        assigned = data.get("pujari_id") and str(data.get("pujari_id")) == str(user.get("id"))
        invited = False
        if not assigned:
            from app.booking_offers import pujari_invited_offer

            offer = pujari_invited_offer(db, str(data.get("id")), str(user.get("id")))
            if offer and data.get("pujari_id") is None and data.get("status") in (
                "pending",
                "pending_acceptance",
            ):
                invited = True
                data["offer_status"] = offer.get("status")
                data["offer_distance_km"] = offer.get("distance_km")
                data["pujari_offer_invited"] = True
            elif data.get("offer_status") == "invited" and data.get("pujari_id") is None:
                invited = True
                data["pujari_offer_invited"] = True
        if assigned or invited:
            full = within_window or data.get("status") in ("in_progress", "completed", "cancelled")
            data["details_level"] = "full" if full else "basic"
            data["pujari_details_visible"] = True
            data["location_unlock_hours"] = int(pujari_hours_before_full(db))
            raw_name = str(data.get("customer_name") or "").strip()
            if not within_window:
                # No customer name before the details window, also when the booking is cancelled before it.
                data.pop("customer_name", None)
                data.pop("customer_display_name", None)
            elif raw_name:
                parts = [p for p in raw_name.split() if p]
                if len(parts) == 1:
                    data["customer_name"] = parts[0][0].upper() + "." if parts[0] else "Customer"
                else:
                    data["customer_name"] = f"{parts[0]} {parts[-1][0].upper()}."
                data["customer_display_name"] = data["customer_name"]
            data.pop("customer_email", None)
            if not full:
                for k in (
                    "address",
                    "customer_phone",
                    "latitude",
                    "longitude",
                ):
                    data.pop(k, None)
                if data.get("location_label"):
                    data["location_label"] = area_only(data["location_label"])
                    data["location_area"] = data["location_label"]
            if invited:
                data["pujari_accept_required"] = True
            hide_customer_prices(data)
            _attach_invite_urls(db, data, reveal_meet=full)
            return _finish()
    raise PermissionError("Not allowed")
