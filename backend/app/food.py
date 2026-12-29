"""Food: satvik food for pujas. Customers order from kitchens; a customer can also register a kitchen and sell.

- A kitchen is visible only while it is approved, switched on, and its owner's account is active. Every dish is approved
  by an admin too. Changing what was reviewed sends it back for review; price and availability can change freely.
- Orders are for a later day (at least the kitchen's notice) and are paid online first, through the same charge engine as
  other payments (app.payments.charges, purpose "food_order"). Amounts always come from the server.
- Money: food price = commission + the kitchen's share, fixed when ordering. The delivery fee goes to the kitchen in full.
  A Super Admin pays kitchens by hand and records it (food_kitchen_payouts).
- Until a Super Admin sets the commission (platform setting food_commission_percent) nobody can order.
- Food is handed over against a 4-digit code only the customer sees, so an order cannot be finished without them.
"""
from __future__ import annotations

import hmac
import logging
import re
import secrets
from datetime import date, datetime, time, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.domain import row_dict
from app.field_crypto import decrypt_value, encrypt_value
from app.geo import haversine_km
from app.news import clean_text, compress_image
from app.platform_config import get_setting
from app.storage import delete_object, upload_bytes
from app.validation_rules import normalize_mobile, validate_indian_pincode, validate_settlement_fields

logger = logging.getLogger("bseva.food")

IST = timezone(timedelta(hours=5, minutes=30))
COMMISSION_KEY = "food_commission_percent"
MAX_DAYS_AHEAD = 30
ACCEPT_HOURS = 12
MAX_DISHES = 100
MAX_LINES = 30
PICKUP_MAX_KM = 50
HANDOVER_TRIES = 5
IMAGE_MAX_UPLOAD = 8 * 1024 * 1024
MEDIA_NAME = re.compile(r"^[0-9a-f]{32}\.webp$")
DOC_TYPES = ("fssai", "id_proof")
_FSSAI = re.compile(r"^\d{14}$")

# Orders someone still has to act on.
OPEN = ("placed", "accepted", "preparing", "ready", "out_for_delivery")
# What a change here means for customers was checked by an admin, so a new value is checked again.
REVIEWED = (
    "name", "about", "kitchen_type", "address", "locality", "city", "state", "pincode", "latitude", "longitude",
    "fssai_number",
)
DISH_REVIEWED = ("name", "description", "ingredients", "category", "portion")


def money(paise: int) -> str:
    rupees = f"{paise / 100:,.2f}"
    return "₹" + rupees.removesuffix(".00")


def commission_rate(db: Session, kitchen: dict | None = None) -> Decimal | None:
    """None = not decided yet, so ordering is closed."""
    if kitchen and kitchen.get("commission_percent") is not None:
        return Decimal(str(kitchen["commission_percent"]))
    value = get_setting(db, COMMISSION_KEY, None)
    return None if value is None else Decimal(str(value))


def split(items_paise: int, fee_paise: int, percent: Decimal) -> tuple[int, int]:
    """(commission, kitchen share). They always add up to the total."""
    commission = int((Decimal(items_paise) * percent / 100).quantize(Decimal(1), ROUND_HALF_UP))
    return commission, items_paise + fee_paise - commission


# -- Files ------------------------------------------------------------------------------------------------------------
def image_url(path: str | None) -> str | None:
    return f"/api/v1/food/media/{path.rsplit('/', 1)[-1]}" if path else None


def store_image(data: bytes) -> str:
    return upload_bytes(f"food/{uuid4().hex}.webp", compress_image(data), "image/webp")


def remove_file(path: str | None) -> None:
    """After no row points at it. A storage problem must not undo what was saved."""
    if not path:
        return
    try:
        delete_object(path)
    except Exception:
        logger.warning("FOOD_FILE_DELETE_FAILED path=%s", path)


def store_document(kitchen_id: str, data: bytes) -> str:
    """A private PDF or photo. The type comes from the file itself, never from its name."""
    if not data:
        raise HTTPException(400, "Empty file. Choose a file and try again")
    if len(data) > IMAGE_MAX_UPLOAD:
        raise HTTPException(400, "The file must be under 8 MB")
    if data.startswith(b"%PDF-"):
        ext, kind = "pdf", "application/pdf"
    elif data.startswith(b"\xff\xd8\xff"):
        ext, kind = "jpg", "image/jpeg"
    elif data.startswith(b"\x89PNG\r\n\x1a\n"):
        ext, kind = "png", "image/png"
    elif data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        ext, kind = "webp", "image/webp"
    else:
        raise HTTPException(400, "Use a PDF, JPG, PNG or WebP file")
    return upload_bytes(f"food-documents/{kitchen_id}/{uuid4().hex}.{ext}", data, kind)


# -- Kitchens: the owner's side ---------------------------------------------------------------------------------------
def kitchen_of(db: Session, owner_id: str, *, lock: bool = False) -> dict | None:
    row = db.execute(
        text(f"SELECT * FROM food_kitchens WHERE owner_id = CAST(:o AS uuid) {'FOR UPDATE' if lock else ''}"), {"o": owner_id}
    ).mappings().first()
    return dict(row) if row else None


def my_kitchen(db: Session, owner_id: str, *, lock: bool = False) -> dict:
    kitchen = kitchen_of(db, owner_id, lock=lock)
    if not kitchen:
        raise HTTPException(404, "Fill in your kitchen details first")
    return kitchen


def _documents(db: Session, kitchen_id) -> list[dict]:
    rows = db.execute(
        text("""SELECT id, document_type, uploaded_at FROM food_kitchen_documents
                WHERE kitchen_id = CAST(:k AS uuid) ORDER BY document_type"""),
        {"k": str(kitchen_id)},
    ).mappings().all()
    return [row_dict(r) for r in rows]


def missing_for_review(kitchen: dict, documents: list[dict], dish_count: int) -> list[str]:
    """Field keys the apps turn into words. Empty = the kitchen can be sent for approval."""
    have = {d["document_type"] for d in documents}
    out = [f for f in ("name", "phone", "address", "city", "pincode", "fssai_number") if not kitchen[f]]
    if kitchen["latitude"] is None or kitchen["longitude"] is None:
        out.append("location")
    if not kitchen["delivers"] and not kitchen["pickup"]:
        out.append("fulfilment")
    out += [f"document_{t}" for t in DOC_TYPES if t not in have]
    if not kitchen["upi_id"] and not kitchen["bank_account_number"]:
        out.append("payout")
    if not kitchen["satvik_agreed_at"]:
        out.append("satvik")
    if not dish_count:
        out.append("dishes")
    return out


def owner_view(db: Session, kitchen: dict) -> dict:
    documents = _documents(db, kitchen["id"])
    dishes = db.execute(
        text("SELECT COUNT(*) FROM food_dishes WHERE kitchen_id = :k AND deleted_at IS NULL"), {"k": kitchen["id"]}
    ).scalar_one()
    rate = commission_rate(db, kitchen)
    out = row_dict({k: v for k, v in kitchen.items() if k not in (
        "bank_account_number", "photo_path", "owner_id", "reviewed_by", "commission_percent")})
    account = decrypt_value(kitchen["bank_account_number"]) or ""
    return {
        **out,
        "opens_at": kitchen["opens_at"].strftime("%H:%M"),
        "closes_at": kitchen["closes_at"].strftime("%H:%M"),
        "bank_account_last4": account[-4:] or None,
        "photo_url": image_url(kitchen["photo_path"]),
        "documents": documents,
        "missing": missing_for_review(kitchen, documents, dishes),
        "commission_percent": float(rate) if rate is not None else None,
    }


def save_kitchen(db: Session, owner: dict, fields: dict) -> dict:
    """Saves the whole form. Half-filled is fine until it is sent for approval; what is filled must be valid."""
    values = {
        k: clean_text(fields.get(k))
        for k in ("name", "about", "address", "locality", "city", "state", "fssai_number")
    }
    values["phone"] = normalize_mobile(fields["phone"]) if (fields.get("phone") or "").strip() else ""
    values["pincode"] = validate_indian_pincode(fields.get("pincode")) or ""
    if values["fssai_number"] and not _FSSAI.match(values["fssai_number"]):
        raise HTTPException(400, "The FSSAI licence number has 14 digits")
    if fields["opens_at"] >= fields["closes_at"]:
        raise HTTPException(400, "Closing time must be after opening time")
    if (fields.get("latitude") is None) != (fields.get("longitude") is None):
        raise HTTPException(400, "Choose the kitchen's place on the map")
    for k in ("kitchen_type", "latitude", "longitude", "delivers", "pickup", "delivery_radius_km", "delivery_fee_paise",
              "min_order_paise", "notice_hours", "opens_at", "closes_at"):
        values[k] = fields[k]
    # Two first saves at the same moment: the second one waits and then updates.
    db.execute(
        text("INSERT INTO food_kitchens (owner_id) VALUES (CAST(:o AS uuid)) ON CONFLICT (owner_id) DO NOTHING"),
        {"o": str(owner["id"])},
    )
    old = my_kitchen(db, str(owner["id"]), lock=True)
    sets = [f"{k} = :{k}" for k in values]
    if fields.get("satvik_agreed") and not old["satvik_agreed_at"]:
        sets.append("satvik_agreed_at = NOW()")
    if old["status"] == "approved":
        if missing_for_review({**old, **values}, _documents(db, old["id"]), 1):
            raise HTTPException(400, "Fill in every kitchen detail before saving")
        if any(old[k] != values[k] for k in REVIEWED):
            sets += ["status = 'pending'", "submitted_at = NOW()", "status_note = ''"]
    db.execute(
        text(f"UPDATE food_kitchens SET {', '.join(sets)}, updated_at = NOW() WHERE id = :id"), {**values, "id": old["id"]}
    )
    new = my_kitchen(db, str(owner["id"]))
    if old["status"] == "approved" and new["status"] == "pending":
        _tell_reviewers(db, f"{new['name']} changed its details and needs a new check.")
    return new


def save_payout(db: Session, kitchen: dict, fields: dict) -> None:
    # The holder's name is asked for UPI too, so on its own it does not mean a bank account.
    bank = any((fields.get(k) or "").strip() for k in ("bank_ifsc", "bank_name", "bank_account_number"))
    out = validate_settlement_fields(
        upi_id=fields.get("upi_id"), holder=fields.get("holder") if bank else None, ifsc=fields.get("bank_ifsc"),
        bank_name=fields.get("bank_name"), account_number=fields.get("bank_account_number"),
    )
    holder = clean_text(fields.get("holder"))
    if len(holder) < 2:
        raise HTTPException(400, "Enter the account holder's name")
    db.execute(
        text("""UPDATE food_kitchens SET payout_holder = :h, upi_id = :upi, bank_name = :bn, bank_account_number = :acc,
                bank_ifsc = :ifsc, payout_updated_at = NOW(), updated_at = NOW() WHERE id = :id"""),
        {"h": holder, "upi": out.get("upi_id"), "bn": out.get("bank_name"),
         "acc": encrypt_value(out.get("bank_account_number")), "ifsc": out.get("bank_ifsc"), "id": kitchen["id"]},
    )


def _back_to_review(db: Session, kitchen: dict) -> None:
    if kitchen["status"] == "approved":
        db.execute(
            text("UPDATE food_kitchens SET status = 'pending', submitted_at = NOW(), status_note = '' WHERE id = :id"),
            {"id": kitchen["id"]},
        )
        _tell_reviewers(db, f"{kitchen['name']} changed its photo or papers and needs a new check.")


def set_kitchen_photo(db: Session, kitchen: dict, path: str | None) -> str | None:
    db.execute(
        text("UPDATE food_kitchens SET photo_path = :p, updated_at = NOW() WHERE id = :id"), {"p": path, "id": kitchen["id"]}
    )
    if path:
        _back_to_review(db, kitchen)
    return kitchen["photo_path"]


def set_document(db: Session, kitchen: dict, document_type: str, path: str) -> str | None:
    """Returns the replaced file's path."""
    old = db.execute(
        text("SELECT storage_path FROM food_kitchen_documents WHERE kitchen_id = :k AND document_type = :t"),
        {"k": kitchen["id"], "t": document_type},
    ).scalar()
    db.execute(
        text("""INSERT INTO food_kitchen_documents (kitchen_id, document_type, storage_path) VALUES (:k, :t, :p)
                ON CONFLICT (kitchen_id, document_type) DO UPDATE SET storage_path = EXCLUDED.storage_path, uploaded_at = NOW()"""),
        {"k": kitchen["id"], "t": document_type, "p": path},
    )
    _back_to_review(db, kitchen)
    return old


def submit_kitchen(db: Session, kitchen: dict) -> None:
    if kitchen["status"] not in ("draft", "rejected"):
        raise HTTPException(409, "This kitchen was already sent for approval" if kitchen["status"] != "suspended"
                            else "This kitchen is stopped by B-Seva. Please contact support")
    if owner_view(db, kitchen)["missing"]:
        raise HTTPException(400, "Fill in every kitchen detail before sending it for approval")
    db.execute(
        text("""UPDATE food_kitchens SET status = 'pending', status_note = '', submitted_at = NOW(), updated_at = NOW()
                WHERE id = :id"""),
        {"id": kitchen["id"]},
    )
    _tell_reviewers(db, f"{kitchen['name']} ({kitchen['city']}) is waiting for approval.")


def set_open(db: Session, kitchen: dict, is_open: bool) -> None:
    db.execute(text("UPDATE food_kitchens SET is_open = :v, updated_at = NOW() WHERE id = :id"), {"v": is_open, "id": kitchen["id"]})


# -- Dishes: the owner's side -----------------------------------------------------------------------------------------
def dish_view(row) -> dict:
    d = {k: row[k] for k in ("name", "description", "ingredients", "category", "portion", "price_paise", "is_available",
                             "status", "status_note")}
    return {"id": str(row["id"]), **d, "photo_url": image_url(row["photo_path"])}


def my_dishes(db: Session, kitchen: dict) -> list[dict]:
    rows = db.execute(
        text("SELECT * FROM food_dishes WHERE kitchen_id = :k AND deleted_at IS NULL ORDER BY created_at DESC, id"),
        {"k": kitchen["id"]},
    ).mappings().all()
    return [dish_view(r) for r in rows]


def my_dish(db: Session, kitchen: dict, dish_id: str) -> dict:
    row = db.execute(
        text("""SELECT * FROM food_dishes WHERE id = CAST(:id AS uuid) AND kitchen_id = :k AND deleted_at IS NULL FOR UPDATE"""),
        {"id": dish_id, "k": kitchen["id"]},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Dish not found")
    return dict(row)


def save_dish(db: Session, kitchen: dict, dish_id: str | None, fields: dict) -> str:
    values = {k: clean_text(fields.get(k)) for k in ("name", "description", "ingredients", "portion")}
    if len(values["name"]) < 2:
        raise HTTPException(400, "Enter the dish name")
    if len(values["ingredients"]) < 3:
        raise HTTPException(400, "Write what the dish is made of")
    values |= {"category": fields["category"], "price_paise": fields["price_paise"]}
    if dish_id is None:
        count = db.execute(
            text("SELECT COUNT(*) FROM food_dishes WHERE kitchen_id = :k AND deleted_at IS NULL"), {"k": kitchen["id"]}
        ).scalar_one()
        if count >= MAX_DISHES:
            raise HTTPException(400, f"A kitchen can have up to {MAX_DISHES} dishes")
        new_id = db.execute(
            text(f"""INSERT INTO food_dishes (kitchen_id, {', '.join(values)}) VALUES (:k, {', '.join(':' + v for v in values)})
                     RETURNING id"""),
            {**values, "k": kitchen["id"]},
        ).scalar_one()
        if kitchen["status"] == "approved":
            _tell_reviewers(db, f"{kitchen['name']} added {values['name']}.")
        return str(new_id)
    old = my_dish(db, kitchen, dish_id)
    again = old["status"] == "rejected" or any(old[k] != values[k] for k in DISH_REVIEWED)
    db.execute(
        text(f"""UPDATE food_dishes SET {', '.join(f'{k} = :{k}' for k in values)},
                 {"status = 'pending', status_note = ''," if again else ""} updated_at = NOW() WHERE id = :id"""),
        {**values, "id": old["id"]},
    )
    if again and old["status"] != "pending" and kitchen["status"] == "approved":
        _tell_reviewers(db, f"{kitchen['name']} changed {values['name']}.")
    return dish_id


def set_dish_photo(db: Session, dish: dict, path: str) -> str | None:
    db.execute(
        text("""UPDATE food_dishes SET photo_path = :p, status = 'pending', status_note = '', updated_at = NOW()
                WHERE id = :id"""),
        {"p": path, "id": dish["id"]},
    )
    return dish["photo_path"]


# -- Menu: the customer's side ----------------------------------------------------------------------------------------
_VISIBLE = """k.status = 'approved' AND k.is_open AND COALESCE(u.blocked, FALSE) = FALSE
              AND COALESCE(u.account_state, 'active') = 'active'"""


def address_of(db: Session, user_id: str, address_id: str) -> dict:
    row = db.execute(
        text("SELECT * FROM customer_addresses WHERE id = CAST(:id AS uuid) AND user_id = CAST(:u AS uuid)"),
        {"id": address_id, "u": user_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Address not found")
    return dict(row)


def _distance(kitchen: dict, address: dict | None) -> float | None:
    points = (kitchen["latitude"], kitchen["longitude"], (address or {}).get("latitude"), (address or {}).get("longitude"))
    return None if any(p is None for p in points) else round(haversine_km(*map(float, points)), 1)


def kitchen_card(kitchen: dict, distance: float | None) -> dict:
    """What anyone may see. The phone and the exact address come only with a paid order."""
    return {
        "id": str(kitchen["id"]), "name": kitchen["name"], "about": kitchen["about"], "kitchen_type": kitchen["kitchen_type"],
        "locality": kitchen["locality"], "city": kitchen["city"], "photo_url": image_url(kitchen["photo_path"]),
        "fssai_number": kitchen["fssai_number"], "distance_km": distance,
        "delivers": kitchen["delivers"], "pickup": kitchen["pickup"], "delivery_radius_km": kitchen["delivery_radius_km"],
        "can_deliver": bool(kitchen["delivers"] and distance is not None and distance <= kitchen["delivery_radius_km"]),
        "delivery_fee_paise": kitchen["delivery_fee_paise"], "min_order_paise": kitchen["min_order_paise"],
        "notice_hours": kitchen["notice_hours"],
        "opens_at": kitchen["opens_at"].strftime("%H:%M"), "closes_at": kitchen["closes_at"].strftime("%H:%M"),
    }


def list_kitchens(db: Session, user: dict, address: dict | None) -> list[dict]:
    rows = db.execute(
        text(f"""SELECT k.*, d.dish_names, d.from_paise FROM food_kitchens k JOIN users u ON u.id = k.owner_id
                 JOIN LATERAL (
                   SELECT (ARRAY_AGG(name ORDER BY created_at))[1:4] AS dish_names, MIN(price_paise) AS from_paise,
                          COUNT(*) AS n
                   FROM food_dishes WHERE kitchen_id = k.id AND status = 'approved' AND is_available AND deleted_at IS NULL
                 ) d ON d.n > 0
                 WHERE {_VISIBLE} AND k.owner_id <> CAST(:me AS uuid) ORDER BY k.name LIMIT 500"""),
        {"me": str(user["id"])},
    ).mappings().all()
    out = []
    for r in rows:
        km = _distance(r, address)
        card = kitchen_card(r, km)
        if km is not None and not card["can_deliver"] and not (r["pickup"] and km <= PICKUP_MAX_KM):
            continue
        out.append({**card, "dish_names": r["dish_names"], "from_paise": r["from_paise"]})
    out.sort(key=lambda k: (k["distance_km"] is None, k["distance_km"] or 0, k["name"]))
    return out[:100]


def visible_kitchen(db: Session, kitchen_id: str) -> dict:
    row = db.execute(
        text(f"""SELECT k.* FROM food_kitchens k JOIN users u ON u.id = k.owner_id
                 WHERE k.id = CAST(:id AS uuid) AND {_VISIBLE}"""),
        {"id": kitchen_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "This kitchen is not taking orders now")
    return dict(row)


def menu(db: Session, kitchen_id: str, address: dict | None) -> dict:
    kitchen = visible_kitchen(db, kitchen_id)
    rows = db.execute(
        text("""SELECT * FROM food_dishes WHERE kitchen_id = :k AND status = 'approved' AND is_available
                AND deleted_at IS NULL ORDER BY category, name"""),
        {"k": kitchen["id"]},
    ).mappings().all()
    dishes = [{k: v for k, v in dish_view(r).items() if k not in ("status", "status_note", "is_available")} for r in rows]
    return {**kitchen_card(kitchen, _distance(kitchen, address)), "dishes": dishes,
            "ordering_open": commission_rate(db, kitchen) is not None}


# -- Orders -----------------------------------------------------------------------------------------------------------
def _event(db: Session, order_id, status: str, actor: str, actor_id: str | None = None, note: str = "") -> None:
    db.execute(
        text("""INSERT INTO food_order_events (order_id, status, actor, actor_id, note)
                VALUES (CAST(:o AS uuid), :s, :a, CAST(:u AS uuid), :n)"""),
        {"o": str(order_id), "s": status, "a": actor, "u": actor_id, "n": note},
    )


def _schedule(kitchen: dict, day: date, at: time) -> datetime:
    when = datetime.combine(day, at, IST)
    now = datetime.now(timezone.utc)
    if when < now + timedelta(hours=kitchen["notice_hours"]):
        raise HTTPException(400, f"This kitchen needs at least {kitchen['notice_hours']} hours. Choose a later time")
    if when > now + timedelta(days=MAX_DAYS_AHEAD):
        raise HTTPException(400, f"Choose a day within the next {MAX_DAYS_AHEAD} days")
    if not kitchen["opens_at"] <= at <= kitchen["closes_at"]:
        raise HTTPException(
            400, f"This kitchen gives food from {kitchen['opens_at']:%H:%M} to {kitchen['closes_at']:%H:%M}. Choose another time")
    return when


def create_order(db: Session, user: dict, body: dict) -> tuple[str, dict]:
    """(order id, checkout). Runs in the caller's transaction. The same key gives the same order back."""
    from app.payments import charges

    uid = str(user["id"])
    key = body["idempotency_key"]
    # One order at a time per customer, so a double tap can never make two.
    db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"), {"k": f"food_order:{uid}"})
    seen = db.execute(
        text("SELECT id FROM food_orders WHERE customer_id = CAST(:u AS uuid) AND idempotency_key = :k"), {"u": uid, "k": key}
    ).scalar()
    if seen:
        return str(seen), resume_payment(db, user, str(seen))

    kitchen = visible_kitchen(db, body["kitchen_id"])
    if str(kitchen["owner_id"]) == uid:
        raise HTTPException(400, "You cannot order from your own kitchen")
    rate = commission_rate(db, kitchen)
    if rate is None:
        raise HTTPException(503, "Food orders are not open yet. Please try again later")
    when = _schedule(kitchen, body["date"], body["time"])

    wanted: dict[str, int] = {}
    for line in body["items"]:
        wanted[str(line["dish_id"])] = wanted.get(str(line["dish_id"]), 0) + line["quantity"]
    if max(wanted.values()) > 500:
        raise HTTPException(400, "Order up to 500 of one dish")
    rows = db.execute(
        text("""SELECT * FROM food_dishes WHERE kitchen_id = :k AND id = ANY(CAST(:ids AS uuid[])) AND status = 'approved'
                AND is_available AND deleted_at IS NULL"""),
        {"k": kitchen["id"], "ids": list(wanted)},
    ).mappings().all()
    if len(rows) != len(wanted):
        raise HTTPException(409, "A dish in your order is no longer available. Please check the menu again")
    items = sum(r["price_paise"] * wanted[str(r["id"])] for r in rows)
    if items < kitchen["min_order_paise"]:
        raise HTTPException(400, f"The smallest order here is {money(kitchen['min_order_paise'])}")

    delivery = body["fulfilment"] == "delivery"
    place = {"address": None, "latitude": None, "longitude": None}
    distance = None
    if delivery:
        if not body.get("address_id"):
            raise HTTPException(400, "Choose the delivery address")
        address = address_of(db, uid, body["address_id"])
        distance = _distance(kitchen, address)
        if distance is None:
            raise HTTPException(400, "Mark this address on the map first, so the kitchen can find it")
        if not kitchen["delivers"] or distance > kitchen["delivery_radius_km"]:
            raise HTTPException(400, "This kitchen does not deliver to this address. Choose pickup or another kitchen")
        parts = [address.get(k) for k in ("address_line1", "address_line2", "city", "district", "state", "pincode")]
        place = {
            "address": ", ".join(dict.fromkeys(p.strip() for p in parts if p and p.strip())) or address.get("address"),
            "latitude": address["latitude"], "longitude": address["longitude"],
        }
    elif not kitchen["pickup"]:
        raise HTTPException(400, "This kitchen only delivers")
    fee = kitchen["delivery_fee_paise"] if delivery else 0
    total = items + fee
    if total != body["expected_total_paise"]:
        raise HTTPException(409, f"The price changed. The total is now {money(total)}. Please check the menu again")
    commission, share = split(items, fee, rate)
    serial = db.execute(text("SELECT nextval('food_order_number_seq')")).scalar_one()
    number = f"FOOD-{serial}"
    order_id = str(uuid4())
    db.execute(
        text("""INSERT INTO food_orders (id, order_number, customer_id, kitchen_id, fulfilment, scheduled_for, kitchen_name,
                  contact_name, contact_phone, address, latitude, longitude, distance_km, note, items_paise,
                  delivery_fee_paise, total_paise, commission_percent, commission_paise, kitchen_paise, handover_code,
                  idempotency_key)
                VALUES (CAST(:id AS uuid), :num, CAST(:u AS uuid), :k, :f, :at, :kname, :cname, :cphone, :address, :latitude,
                  :longitude, :km, :note, :items, :fee, :total, :rate, :com, :share, :code, :key)"""),
        {"id": order_id, "num": number, "u": uid, "k": kitchen["id"], "f": body["fulfilment"], "at": when,
         "kname": kitchen["name"], "cname": user.get("name"), "cphone": user.get("phone"), **place, "km": distance,
         "note": clean_text(body.get("note")), "items": items, "fee": fee, "total": total, "rate": rate, "com": commission,
         "share": share, "code": f"{secrets.randbelow(10000):04d}", "key": key},
    )
    for r in rows:
        db.execute(
            text("""INSERT INTO food_order_items (order_id, dish_id, name, portion, price_paise, quantity)
                    VALUES (CAST(:o AS uuid), :d, :n, :p, :pr, :q)"""),
            {"o": order_id, "d": r["id"], "n": r["name"], "p": r["portion"], "pr": r["price_paise"], "q": wanted[str(r["id"])]},
        )
    _event(db, order_id, "awaiting_payment", "customer", uid)
    checkout = charges.start_charge(
        db, purpose="food_order", customer=user, amount_paise=total, subject_id=order_id, reference=number,
    )
    return order_id, checkout


def resume_payment(db: Session, user: dict, order_id: str) -> dict:
    from app.payments import charges

    order = customer_order_row(db, str(user["id"]), order_id)
    charge = charges.open_charge_for(db, "food_order", order_id) if order["status"] == "awaiting_payment" else None
    if not charge:
        raise HTTPException(409, "This order is no longer waiting for payment")
    return charges.resume_charge(db, str(charge["id"]), user)


def payment_blocker(db: Session, order_id: str) -> str | None:
    status = db.execute(text("SELECT status FROM food_orders WHERE id = CAST(:id AS uuid)"), {"id": order_id}).scalar()
    return None if status == "awaiting_payment" else "This order is no longer waiting for payment."


def mark_paid(db: Session, order_id: str) -> str | None:
    """Called once by the charge engine with a verified payment. Returns why the order cannot go ahead (then it is
    refunded in full), or None."""
    order = db.execute(text("SELECT * FROM food_orders WHERE id = CAST(:id AS uuid) FOR UPDATE"), {"id": order_id}).mappings().first()
    if not order or order["status"] != "awaiting_payment":
        return "the order was closed"
    try:
        visible_kitchen(db, str(order["kitchen_id"]))
    except HTTPException:
        return "the kitchen stopped taking orders"
    db.execute(
        text("""UPDATE food_orders SET status = 'placed', payment_status = 'paid', paid_at = NOW(),
                accept_by = NOW() + make_interval(hours => :h), updated_at = NOW() WHERE id = CAST(:id AS uuid)"""),
        {"id": order_id, "h": ACCEPT_HOURS},
    )
    _event(db, order_id, "placed", "system")
    _tell_customer(db, order, "foodOrderPlaced")
    owner = db.execute(text("SELECT owner_id FROM food_kitchens WHERE id = :k"), {"k": order["kitchen_id"]}).scalar_one()
    _tell(db, owner, "foodOrderNew", {"number": order["order_number"], "time": _when(order["scheduled_for"])},
          f"/customer/food/kitchen/orders/{order_id}")
    return None


def close_unpaid(db: Session, order_id: str, *, refunded: bool = False) -> None:
    """The payment window passed, the customer gave up, or a late payment is going back."""
    done = db.execute(
        text("""UPDATE food_orders SET status = 'cancelled', payment_status = :p, cancelled_by = 'system',
                cancelled_at = NOW(), updated_at = NOW() WHERE id = CAST(:id AS uuid) AND status = 'awaiting_payment'
                RETURNING id"""),
        {"id": order_id, "p": "refunded" if refunded else "failed"},
    ).first()
    if done:
        _event(db, order_id, "cancelled", "system", note="refunded" if refunded else "not paid")
    elif refunded:
        db.execute(
            text("""UPDATE food_orders SET payment_status = 'refunded', updated_at = NOW()
                    WHERE id = CAST(:id AS uuid) AND status = 'cancelled' AND payment_status = 'failed'"""),
            {"id": order_id},
        )


def _lock_order(db: Session, where: str, **params) -> dict:
    row = db.execute(text(f"SELECT * FROM food_orders WHERE {where} FOR UPDATE"), params).mappings().first()
    if not row:
        raise HTTPException(404, "Order not found")
    return dict(row)


def customer_order_row(db: Session, user_id: str, order_id: str, *, lock: bool = False) -> dict:
    row = db.execute(
        text(f"""SELECT * FROM food_orders WHERE id = CAST(:id AS uuid) AND customer_id = CAST(:u AS uuid)
                 {'FOR UPDATE' if lock else ''}"""),
        {"id": order_id, "u": user_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Order not found")
    return dict(row)


def kitchen_order_row(db: Session, kitchen: dict, order_id: str, *, lock: bool = False) -> dict:
    row = db.execute(
        text(f"""SELECT * FROM food_orders WHERE id = CAST(:id AS uuid) AND kitchen_id = :k AND paid_at IS NOT NULL
                 {'FOR UPDATE' if lock else ''}"""),
        {"id": order_id, "k": kitchen["id"]},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Order not found")
    return dict(row)


def _cancel_paid(db: Session, order: dict, *, by: str, actor_id: str | None, reason: str) -> str | None:
    """Cancel a paid order and give all the money back the way it came. Caller holds the row lock, commits, then calls
    payments.service.submit_open_refunds with the returned payment id."""
    from app.payments import charges
    from app.payments.service import queue_refund

    paid = charges.paid_charge_for(db, "food_order", str(order["id"]))
    if paid:
        queue_refund(db, paid, order["total_paise"], kind="cancellation", reason=f"Food order {order['order_number']} cancelled")
    db.execute(
        text("""UPDATE food_orders SET status = 'cancelled', payment_status = 'refunded', cancelled_by = :by,
                cancel_reason = :r, cancelled_at = NOW(), updated_at = NOW() WHERE id = :id"""),
        {"by": by, "r": reason, "id": order["id"]},
    )
    _event(db, order["id"], "cancelled", by, actor_id, reason)
    if by != "customer":
        _tell_customer(db, order, "foodOrderCancelled")
    if by != "kitchen":
        owner = db.execute(text("SELECT owner_id FROM food_kitchens WHERE id = :k"), {"k": order["kitchen_id"]}).scalar_one()
        _tell(db, owner, "foodOrderCancelledKitchen", {"number": order["order_number"]},
              f"/customer/food/kitchen/orders/{order['id']}")
    return str(paid["id"]) if paid else None


def cancel_by_customer(db: Session, user: dict, order_id: str, reason: str) -> str | None:
    order = customer_order_row(db, str(user["id"]), order_id, lock=True)
    if order["status"] != "placed":
        raise HTTPException(409, "The kitchen has accepted this order, so it can no longer be cancelled here. Please contact support"
                            if order["status"] in OPEN else "This order can no longer be cancelled")
    return _cancel_paid(db, order, by="customer", actor_id=str(user["id"]), reason=clean_text(reason))


# What the kitchen may do next, by step.
NEXT = {"placed": "accepted", "accepted": "preparing", "preparing": "ready"}
TELL_ON = {"accepted": "foodOrderAccepted", "ready": "foodOrderReady", "out_for_delivery": "foodOrderOut"}


def next_step(order: dict) -> str | None:
    if order["status"] == "ready":
        return "out_for_delivery" if order["fulfilment"] == "delivery" else "completed"
    return "completed" if order["status"] == "out_for_delivery" else NEXT.get(order["status"])


def advance(db: Session, kitchen: dict, order_id: str, to: str, code: str | None, actor_id: str) -> None:
    order = kitchen_order_row(db, kitchen, order_id, lock=True)
    if order["status"] == to:
        return  # The same button pressed twice.
    if next_step(order) != to:
        raise HTTPException(409, "This order has moved on. Please refresh and try again")
    if to == "completed":
        if order["handover_attempts"] >= HANDOVER_TRIES:
            raise HTTPException(423, "Too many wrong codes. Please contact B-Seva support to finish this order")
        if not hmac.compare_digest((code or "").strip().encode(), order["handover_code"].encode()):
            db.execute(
                text("UPDATE food_orders SET handover_attempts = handover_attempts + 1 WHERE id = :id"), {"id": order["id"]}
            )
            db.commit()  # The wrong try must count even though this request fails.
            raise HTTPException(400, "Wrong code. Ask the customer for the 4-digit code in their app")
        _complete(db, order, "kitchen", actor_id)
        return
    db.execute(text("UPDATE food_orders SET status = :s, updated_at = NOW() WHERE id = :id"), {"s": to, "id": order["id"]})
    _event(db, order["id"], to, "kitchen", actor_id)
    if to in TELL_ON:
        _tell_customer(db, order, TELL_ON[to])


def _complete(db: Session, order: dict, actor: str, actor_id: str, note: str = "") -> None:
    db.execute(
        text("UPDATE food_orders SET status = 'completed', completed_at = NOW(), updated_at = NOW() WHERE id = :id"),
        {"id": order["id"]},
    )
    _event(db, order["id"], "completed", actor, actor_id, note)
    _tell_customer(db, order, "foodOrderCompleted")


def cancel_by_kitchen(db: Session, kitchen: dict, order_id: str, reason: str, actor_id: str) -> str | None:
    order = kitchen_order_row(db, kitchen, order_id, lock=True)
    if order["status"] not in ("placed", "accepted", "preparing"):
        raise HTTPException(409, "This order can no longer be cancelled here. Please contact support")
    if order["status"] != "placed":
        from app.routers.notifications import notify_ops_staff

        notify_ops_staff(db, title="Kitchen cancelled an accepted food order",
                         body=f"{order['order_number']} by {order['kitchen_name']}. The customer is being refunded.",
                         category="food", link="/admin/food")
    return _cancel_paid(db, order, by="kitchen", actor_id=actor_id, reason=reason)


def cancel_unaccepted(db: Session, *, limit: int = 50) -> dict:
    """Worker job: a kitchen that never answered. Commits per order."""
    from app.payments.service import submit_open_refunds

    ids = db.execute(
        text("SELECT id FROM food_orders WHERE status = 'placed' AND accept_by < NOW() ORDER BY accept_by LIMIT :n"), {"n": limit}
    ).scalars().all()
    done = 0
    for oid in ids:
        try:
            order = _lock_order(db, "id = :id", id=oid)
            if order["status"] != "placed":
                db.commit()
                continue
            payment = _cancel_paid(db, order, by="system", actor_id=None, reason="The kitchen did not accept in time")
            db.commit()
            done += 1
            if payment:
                submit_open_refunds(db, payment_id=payment)
        except Exception:
            db.rollback()
            logger.exception("food_auto_cancel_failed order=%s", oid)
    return {"cancelled": done}


# -- Order shapes -----------------------------------------------------------------------------------------------------
def _items(db: Session, ids: list) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {str(i): [] for i in ids}
    for r in db.execute(
        text("SELECT * FROM food_order_items WHERE order_id = ANY(CAST(:ids AS uuid[])) ORDER BY name"), {"ids": [str(i) for i in ids]}
    ).mappings():
        out[str(r["order_id"])].append({k: r[k] for k in ("name", "portion", "price_paise", "quantity")})
    return out


def _base(order: dict, items: list[dict]) -> dict:
    keep = ("id", "order_number", "status", "payment_status", "fulfilment", "scheduled_for", "kitchen_id", "kitchen_name", "note",
            "items_paise", "delivery_fee_paise", "total_paise", "cancelled_by", "cancel_reason", "accept_by", "created_at",
            "completed_at")
    return {**row_dict({k: order[k] for k in keep}), "items": items}


def _timeline(db: Session, order_id) -> list[dict]:
    rows = db.execute(
        text("SELECT status, actor, created_at FROM food_order_events WHERE order_id = :o ORDER BY id"), {"o": order_id}
    ).mappings().all()
    return [row_dict(r) for r in rows]


def customer_orders(db: Session, user_id: str) -> list[dict]:
    rows = db.execute(
        text("""SELECT * FROM food_orders WHERE customer_id = CAST(:u AS uuid) AND payment_status <> 'failed'
                ORDER BY created_at DESC LIMIT 100"""),
        {"u": user_id},
    ).mappings().all()
    items = _items(db, [r["id"] for r in rows])
    return [_base(r, items[str(r["id"])]) for r in rows]


def customer_order(db: Session, user_id: str, order_id: str) -> dict:
    order = customer_order_row(db, user_id, order_id)
    out = _base(order, _items(db, [order["id"]])[str(order["id"])])
    out |= {"address": order["address"], "events": _timeline(db, order["id"]), "can_cancel": order["status"] == "placed"}
    if order["status"] in OPEN:
        k = db.execute(text("SELECT * FROM food_kitchens WHERE id = :k"), {"k": order["kitchen_id"]}).mappings().one()
        out["kitchen_phone"] = k["phone"]
        if order["status"] != "placed":
            out["handover_code"] = order["handover_code"]
        if order["fulfilment"] == "pickup":
            out |= {"kitchen_address": ", ".join(p for p in (k["address"], k["locality"], k["city"], k["pincode"]) if p),
                    "kitchen_latitude": k["latitude"], "kitchen_longitude": k["longitude"]}
    if order["payment_status"] == "refunded":
        out["refund_status"] = db.execute(
            text("""SELECT r.status FROM refunds r JOIN payments p ON p.id = r.payment_id
                    WHERE p.purpose = 'food_order' AND p.subject_id = :o ORDER BY r.created_at DESC LIMIT 1"""),
            {"o": order["id"]},
        ).scalar()
    return out


def _kitchen_shape(order: dict, items: list[dict]) -> dict:
    out = _base(order, items) | {
        "kitchen_paise": order["kitchen_paise"], "commission_paise": order["commission_paise"],
        "commission_percent": float(order["commission_percent"]), "next_step": next_step(order), "paid_out": order["payout_id"] is not None,
    }
    # The customer's details are there while the kitchen needs them, not for ever.
    if order["status"] in OPEN:
        out |= {k: order[k] for k in ("contact_name", "contact_phone", "address", "latitude", "longitude")}
        out["distance_km"] = float(order["distance_km"]) if order["distance_km"] is not None else None
    return out


def kitchen_orders(db: Session, kitchen: dict, view: str) -> list[dict]:
    where, by = ("status = ANY(:open)", "scheduled_for") if view == "open" else ("status IN ('completed', 'cancelled')", "updated_at DESC")
    rows = db.execute(
        text(f"SELECT * FROM food_orders WHERE kitchen_id = :k AND paid_at IS NOT NULL AND {where} ORDER BY {by} LIMIT 200"),
        {"k": kitchen["id"], **({"open": list(OPEN)} if view == "open" else {})},
    ).mappings().all()
    items = _items(db, [r["id"] for r in rows])
    return [_kitchen_shape(r, items[str(r["id"])]) for r in rows]


def kitchen_order(db: Session, kitchen: dict, order_id: str) -> dict:
    order = kitchen_order_row(db, kitchen, order_id)
    return _kitchen_shape(order, _items(db, [order["id"]])[str(order["id"])]) | {"events": _timeline(db, order["id"])}


def earnings(db: Session, kitchen_id) -> dict:
    row = db.execute(
        text("""SELECT COALESCE(SUM(kitchen_paise) FILTER (WHERE status = 'completed' AND payout_id IS NULL), 0) AS due_paise,
                  COUNT(*) FILTER (WHERE status = 'completed' AND payout_id IS NULL) AS due_orders,
                  COALESCE(SUM(kitchen_paise) FILTER (WHERE payout_id IS NOT NULL), 0) AS paid_paise,
                  COALESCE(SUM(kitchen_paise) FILTER (WHERE status = ANY(:open)), 0) AS coming_paise,
                  COUNT(*) FILTER (WHERE status = 'completed') AS completed_orders
                FROM food_orders WHERE kitchen_id = :k AND payment_status = 'paid'"""),
        {"k": kitchen_id, "open": list(OPEN)},
    ).mappings().one()
    payouts = db.execute(
        text("SELECT id, amount_paise, reference, paid_at FROM food_kitchen_payouts WHERE kitchen_id = :k ORDER BY paid_at DESC LIMIT 50"),
        {"k": kitchen_id},
    ).mappings().all()
    return {k: int(v) for k, v in row.items()} | {"payouts": [row_dict(p) for p in payouts]}


# -- Admin ------------------------------------------------------------------------------------------------------------
def admin_kitchens(db: Session, status: str | None) -> list[dict]:
    rows = db.execute(
        text(f"""SELECT k.id, k.name, k.city, k.locality, k.status, k.is_open, k.photo_path, k.submitted_at, u.name AS owner_name,
                   d.dishes, d.dishes_pending
                 FROM food_kitchens k JOIN users u ON u.id = k.owner_id
                 LEFT JOIN LATERAL (SELECT COUNT(*) AS dishes, COUNT(*) FILTER (WHERE status = 'pending') AS dishes_pending
                   FROM food_dishes WHERE kitchen_id = k.id AND deleted_at IS NULL) d ON TRUE
                 WHERE k.status {'= :s' if status else "<> 'draft'"}
                 ORDER BY (k.status = 'pending') DESC, (d.dishes_pending > 0) DESC, k.submitted_at DESC NULLS LAST LIMIT 500"""),
        {"s": status} if status else {},
    ).mappings().all()
    return [{**row_dict({k: v for k, v in r.items() if k != "photo_path"}), "photo_url": image_url(r["photo_path"])} for r in rows]


def admin_kitchen_row(db: Session, kitchen_id: str, *, lock: bool = False) -> dict:
    row = db.execute(
        text(f"SELECT * FROM food_kitchens WHERE id = CAST(:id AS uuid) {'FOR UPDATE' if lock else ''}"), {"id": kitchen_id}
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Kitchen not found")
    return dict(row)


def admin_kitchen(db: Session, kitchen_id: str, *, show_payout: bool) -> dict:
    kitchen = admin_kitchen_row(db, kitchen_id)
    owner = db.execute(text("SELECT name, email, phone FROM users WHERE id = :o"), {"o": kitchen["owner_id"]}).mappings().one()
    out = owner_view(db, kitchen)
    bank = ("payout_holder", "upi_id", "bank_name", "bank_ifsc", "bank_account_last4", "payout_updated_at")
    if show_payout:
        out["bank_account_number"] = decrypt_value(kitchen["bank_account_number"])
        out["earnings"] = earnings(db, kitchen["id"])
    else:
        out = {k: v for k, v in out.items() if k not in bank}
    out["own_commission_percent"] = None if kitchen["commission_percent"] is None else float(kitchen["commission_percent"])
    return {**out, "owner": dict(owner), "dishes": my_dishes(db, kitchen)}


KITCHEN_REVIEW = {"approve": ("pending", "suspended"), "reject": ("pending",), "suspend": ("approved", "pending")}


def review_kitchen(db: Session, kitchen_id: str, action: str, note: str, admin_id: str) -> None:
    kitchen = admin_kitchen_row(db, kitchen_id, lock=True)
    if kitchen["status"] not in KITCHEN_REVIEW[action]:
        raise HTTPException(409, "This kitchen has already been reviewed. Please refresh")
    note = clean_text(note)
    if action != "approve" and not note:
        raise HTTPException(400, "Write the reason, so the kitchen knows what to change")
    if action == "approve" and owner_view(db, kitchen)["missing"]:
        raise HTTPException(400, "Some kitchen details are missing, so it cannot be approved yet")
    status = {"approve": "approved", "reject": "rejected", "suspend": "suspended"}[action]
    db.execute(
        text("""UPDATE food_kitchens SET status = :s, status_note = :n, reviewed_at = NOW(), reviewed_by = CAST(:by AS uuid),
                updated_at = NOW() WHERE id = :id"""),
        {"s": status, "n": "" if action == "approve" else note, "by": admin_id, "id": kitchen["id"]},
    )
    _tell(db, kitchen["owner_id"], "foodKitchenApproved" if action == "approve" else "foodKitchenRejected",
          {"kitchen": kitchen["name"], "reason": note}, "/customer/food/kitchen")


def review_dish(db: Session, dish_id: str, approve: bool, note: str, admin_id: str) -> str:
    dish = db.execute(
        text("""SELECT d.*, k.owner_id FROM food_dishes d JOIN food_kitchens k ON k.id = d.kitchen_id
                WHERE d.id = CAST(:id AS uuid) AND d.deleted_at IS NULL FOR UPDATE OF d"""),
        {"id": dish_id},
    ).mappings().first()
    if not dish:
        raise HTTPException(404, "Dish not found")
    note = clean_text(note)
    if not approve and not note:
        raise HTTPException(400, "Write the reason, so the kitchen knows what to change")
    db.execute(
        text("""UPDATE food_dishes SET status = :s, status_note = :n, reviewed_at = NOW(), reviewed_by = CAST(:by AS uuid),
                updated_at = NOW() WHERE id = :id"""),
        {"s": "approved" if approve else "rejected", "n": "" if approve else note, "by": admin_id, "id": dish["id"]},
    )
    if not approve:
        _tell(db, dish["owner_id"], "foodDishRejected", {"dish": dish["name"], "reason": note}, "/customer/food/kitchen")
    return str(dish["kitchen_id"])


def admin_orders(db: Session, status: str | None, page: int, limit: int) -> dict:
    where = {"open": "o.status = ANY(:open)", "completed": "o.status = 'completed'", "cancelled": "o.status = 'cancelled'"}.get(
        status or "", "TRUE")
    params = {"open": list(OPEN)} if status == "open" else {}
    total = db.execute(text(f"SELECT COUNT(*) FROM food_orders o WHERE o.paid_at IS NOT NULL AND {where}"), params).scalar_one()
    rows = db.execute(
        text(f"""SELECT o.*, u.name AS customer_name FROM food_orders o JOIN users u ON u.id = o.customer_id
                 WHERE o.paid_at IS NOT NULL AND {where} ORDER BY o.created_at DESC LIMIT :n OFFSET :off"""),
        {**params, "n": limit, "off": (page - 1) * limit},
    ).mappings().all()
    items = _items(db, [r["id"] for r in rows])
    return {
        "items": [{**_base(r, items[str(r["id"])]), "customer_name": r["customer_name"], "contact_phone": r["contact_phone"],
                   "address": r["address"], "handover_locked": r["handover_attempts"] >= HANDOVER_TRIES} for r in rows],
        "total": total, "page": page, "pages": max(1, -(-total // limit)),
    }


def admin_close_order(db: Session, order_id: str, action: str, reason: str, admin_id: str) -> str | None:
    order = _lock_order(db, "id = CAST(:id AS uuid)", id=order_id)
    reason = clean_text(reason)
    if not reason:
        raise HTTPException(400, "Write the reason")
    if order["status"] not in OPEN:
        raise HTTPException(409, "This order is already closed")
    if action == "cancel":
        return _cancel_paid(db, order, by="admin", actor_id=admin_id, reason=reason)
    if order["status"] not in ("ready", "out_for_delivery"):
        raise HTTPException(409, "Only an order that is ready or on the way can be marked as given")
    _complete(db, order, "admin", admin_id, reason)
    return None


def pay_kitchen(db: Session, kitchen_id: str, expected_paise: int, reference: str, admin_id: str) -> None:
    """Record money already sent by bank or UPI for every finished order not paid yet."""
    kitchen = admin_kitchen_row(db, kitchen_id, lock=True)
    reference = clean_text(reference)
    if len(reference) < 4:
        raise HTTPException(400, "Enter the bank or UPI reference number")
    rows = db.execute(
        text("""SELECT id, kitchen_paise FROM food_orders WHERE kitchen_id = :k AND status = 'completed'
                AND payment_status = 'paid' AND payout_id IS NULL FOR UPDATE"""),
        {"k": kitchen["id"]},
    ).all()
    amount = sum(r[1] for r in rows)
    if not amount:
        raise HTTPException(409, "Nothing is due to this kitchen")
    if amount != expected_paise:
        raise HTTPException(409, f"The amount due is now {money(amount)}. Please refresh and check before saving")
    payout = db.execute(
        text("""INSERT INTO food_kitchen_payouts (kitchen_id, amount_paise, reference, paid_by)
                VALUES (:k, :a, :r, CAST(:by AS uuid)) RETURNING id"""),
        {"k": kitchen["id"], "a": amount, "r": reference, "by": admin_id},
    ).scalar_one()
    db.execute(text("UPDATE food_orders SET payout_id = :p WHERE id = ANY(:ids)"), {"p": payout, "ids": [r[0] for r in rows]})
    _tell(db, kitchen["owner_id"], "foodPayout", {"amount": money(amount), "reference": reference}, "/customer/food/kitchen")


# -- Account deletion -------------------------------------------------------------------------------------------------
def deletion_obligations(db: Session, user_id: str) -> tuple[list[str], int]:
    """(what must finish first, paise still owed to this person's kitchen)."""
    out = []
    ordered = db.execute(
        text("SELECT order_number FROM food_orders WHERE customer_id = CAST(:u AS uuid) AND status = ANY(:open)"),
        {"u": user_id, "open": list(OPEN)},
    ).scalars().all()
    out += [f"Food order {n} is not finished yet." for n in ordered]
    due = 0
    kitchen = kitchen_of(db, user_id)
    if kitchen:
        selling = db.execute(
            text("SELECT order_number FROM food_orders WHERE kitchen_id = :k AND status = ANY(:open)"),
            {"k": kitchen["id"], "open": list(OPEN)},
        ).scalars().all()
        out += [f"Your kitchen's food order {n} is not finished yet." for n in selling]
        due = earnings(db, kitchen["id"])["due_paise"]
        if due:
            out.append(f"{money(due)} earned by your kitchen will be paid to you first.")
    return out, due


# -- Notifications ----------------------------------------------------------------------------------------------------
def _when(at: datetime) -> str:
    return at.astimezone(IST).strftime("%d/%m/%Y %H:%M")


def _tell(db: Session, user_id, key: str, values: dict, link: str) -> None:
    """A failed message never undoes an order."""
    from app.i18n import notify_copy
    from app.routers.notifications import create_notification

    title, body = notify_copy(key, "en", values)
    try:
        with db.begin_nested():
            create_notification(db, user_id=str(user_id), title=title, body=body, category="food", link=link,
                                message_key=key, message_vars=values)
    except Exception:
        logger.exception("food_notification_failed key=%s", key)


def _tell_customer(db: Session, order: dict, key: str) -> None:
    _tell(db, order["customer_id"], key,
          {"number": order["order_number"], "kitchen": order["kitchen_name"], "time": _when(order["scheduled_for"])},
          f"/customer/food/orders/{order['id']}")


def _tell_reviewers(db: Session, body: str) -> None:
    from app.routers.notifications import notify_ops_staff

    try:
        with db.begin_nested():
            notify_ops_staff(db, title="Food section: approval needed", body=body, category="food", link="/admin/food")
    except Exception:
        logger.exception("food_reviewer_notification_failed")
