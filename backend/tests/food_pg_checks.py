"""Food against a real PostgreSQL database. Run one by name from tests/test_food_pg.py, each in its own process."""
from __future__ import annotations

import io
import os
import sys
import tempfile
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import payments_pg_checks as pay  # noqa: E402
from payments_pg_checks import client, expect, one, sql, webhook  # noqa: E402
from PIL import Image  # noqa: E402

from app import food  # noqa: E402
from app import storage as _storage  # noqa: E402
from app.config import settings as _settings  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.security import create_access_token, hash_password  # noqa: E402

os.environ.pop("S3_BUCKET", None)
_settings.supabase_url = ""
_storage.DOC_ROOT = Path(tempfile.mkdtemp(prefix="bseva-food-files-"))

LAT, LNG = 17.4400, 78.3480
PASSWORD_HASH = hash_password("Food@Check123")


def person(role: str = "customer", *perms: str) -> dict:
    uid = str(uuid.uuid4())
    phone = "9" + str(uuid.UUID(uid).int)[-9:]
    sql("""INSERT INTO users (id, name, email, phone, role, password_hash, account_state)
           VALUES (CAST(:id AS uuid), :n, :e, :p, :r, :pw, 'active')""",
        id=uid, n=f"Food {role}", e=f"food-{uid[:8]}@example.com", p=phone, r=role, pw=PASSWORD_HASH)
    for p in perms:
        sql("INSERT INTO admin_permissions (user_id, permission) VALUES (CAST(:u AS uuid), :p)", u=uid, p=p)
    return {"id": uid, "phone": phone, "h": {"Authorization": f"Bearer {create_access_token(uid, role, PASSWORD_HASH, mfa=True)}"}}


def insider() -> dict:
    """A Super Admin the owner let into Food."""
    who = person("super_admin")
    sql("""INSERT INTO platform_settings (key, value) VALUES ('food_admins', jsonb_build_array(CAST(:u AS text)))
           ON CONFLICT (key) DO UPDATE SET value = platform_settings.value || EXCLUDED.value""", u=who["id"])
    return who


def go_live(on: str = "true"):
    sql("INSERT INTO platform_settings (key, value) VALUES ('food_live', CAST(:v AS jsonb)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", v=on)


def api(method: str, path: str, who: dict | None = None, body=None, status: int = 200, **kw):
    res = client.request(method, f"/api/v1{path}", json=body, headers=(who or {}).get("h"), **kw)
    expect(res.status_code == status, f"{method} {path}: {res.status_code} (wanted {status}) {res.text[:300]}")
    return res.json() if res.headers.get("content-type", "").startswith("application/json") else res


def photo() -> dict:
    buf = io.BytesIO()
    Image.new("RGB", (800, 600), "orange").save(buf, "PNG")
    return {"file": ("photo.png", buf.getvalue(), "image/png")}


KITCHEN = {
    "name": "Annapurna Satvik Kitchen", "about": "Temple style food", "phone": "9876543210", "address": "12 Temple Road",
    "locality": "Gachibowli", "city": "Hyderabad", "state": "Telangana", "pincode": "500032", "latitude": LAT, "longitude": LNG,
    "fssai_number": "12345678901234", "delivery_radius_km": 8, "delivery_fee_paise": 4000, "satvik_agreed": True,
}
DISH = {"name": "Pulihora", "ingredients": "Rice, tamarind, peanuts", "category": "prasadam", "portion": "Serves 10", "price_paise": 50000}
UPI = {"holder": "Lakshmi Devi", "upi_id": "lakshmi@oksbi"}


def commission(percent=10):
    api("PUT", "/admin/food/commission", insider(), {"percent": percent})


def kitchen(approved: bool = True, **over) -> tuple[dict, str, str]:
    """(owner, kitchen id, dish id)"""
    owner, admin = person(), insider()
    kid = api("PUT", "/food/my-kitchen", owner, {**KITCHEN, **over})["id"]
    api("PUT", "/food/my-kitchen/payout", owner, UPI)
    for t in ("fssai", "id_proof"):
        api("POST", f"/food/my-kitchen/documents/{t}", owner, files=photo())
    dish = api("POST", "/food/my-kitchen/dishes", owner, DISH)["id"]
    if approved:
        api("POST", "/food/my-kitchen/submit", owner)
        api("POST", f"/admin/food/kitchens/{kid}/approve", admin, {})
        api("POST", f"/admin/food/dishes/{dish}/approve", admin, {})
    return owner, kid, dish


def address(who: dict, lat: float | None = LAT + 0.01, lng: float | None = LNG) -> str:
    return str(one("""INSERT INTO customer_addresses (user_id, address_line1, city, pincode, latitude, longitude)
                      VALUES (CAST(:u AS uuid), 'Flat 4', 'Hyderabad', '500081', :a, :b) RETURNING id""",
                   u=who["id"], a=lat, b=lng)["id"])


def order_body(who: dict, kid: str, dish: str, **over) -> dict:
    day = (datetime.now(food.IST) + timedelta(days=3)).date().isoformat()
    body = {"kitchen_id": kid, "items": [{"dish_id": dish, "quantity": 2}], "fulfilment": "delivery", "address_id": None,
            "date": day, "time": "09:00", "expected_total_paise": 104000, "idempotency_key": uuid.uuid4().hex, **over}
    if body["fulfilment"] == "delivery" and not body["address_id"]:
        body["address_id"] = address(who)
    return body


def paid_order(kid: str, dish: str, **over) -> tuple[dict, str, str]:
    """(customer, order id, gateway order id)"""
    who = person()
    out = api("POST", "/food/orders", who, order_body(who, kid, dish, **over))
    oid = out["checkout"]["order_id"]
    pay.FAKE.pay(oid)
    expect(webhook(oid).json()["outcome"] == "fulfilled", "webhook")
    return who, out["id"], oid


def row(order_id: str) -> dict:
    return dict(one("SELECT * FROM food_orders WHERE id = CAST(:id AS uuid)", id=order_id))


def step(owner: dict, order_id: str, to: str, status: int = 200, **extra):
    return api("POST", f"/food/my-kitchen/orders/{order_id}/step", owner, {"to": to, **extra}, status)


def check_kitchen_needs_everything_and_approval():
    owner, admin, buyer = person(), insider(), person()
    expect(api("GET", "/food/my-kitchen", owner)["kitchen"] is None, "no kitchen yet")
    k = api("PUT", "/food/my-kitchen", owner, {"name": "Half filled"})
    expect(k["status"] == "draft" and {"phone", "fssai_number", "location", "document_fssai", "payout", "satvik", "dishes"} <= set(k["missing"]), f"{k['missing']}")
    api("POST", "/food/my-kitchen/submit", owner, status=400)
    api("PUT", "/food/my-kitchen", owner, {**KITCHEN, "fssai_number": "123"}, 400)
    api("PUT", "/food/my-kitchen", owner, {**KITCHEN, "opens_at": "20:00", "closes_at": "06:00"}, 400)
    owner, kid, dish = kitchen(approved=False)
    listed = lambda: [x["id"] for x in api("GET", "/food/kitchens", buyer)["items"]]  # noqa: E731
    api("GET", f"/food/kitchens/{kid}", buyer, status=404)
    api("POST", "/food/my-kitchen/submit", owner)
    api("POST", "/food/my-kitchen/submit", owner, status=409)
    api("POST", f"/admin/food/kitchens/{kid}/reject", admin, {}, 400)
    r = api("POST", f"/admin/food/kitchens/{kid}/reject", admin, {"note": "Licence photo is not clear"})
    expect(r["status"] == "rejected", "rejected")
    expect(api("GET", "/food/my-kitchen", owner)["kitchen"]["status_note"] == "Licence photo is not clear", "reason shown")
    api("POST", "/food/my-kitchen/submit", owner)
    api("POST", f"/admin/food/kitchens/{kid}/approve", admin, {})
    expect(kid not in listed(), "a kitchen without an approved dish is listed")
    api("POST", f"/admin/food/dishes/{dish}/approve", admin, {})
    expect(kid in listed(), "approved kitchen missing")
    # Price and availability change freely; what was reviewed goes back for review.
    d = api("PUT", f"/food/my-kitchen/dishes/{dish}", owner, {**DISH, "price_paise": 60000})
    expect(d["status"] == "approved", "price change sent back for review")
    d = api("PUT", f"/food/my-kitchen/dishes/{dish}", owner, {**DISH, "ingredients": "Rice, onion"})
    expect(d["status"] == "pending" and kid not in listed(), "changed ingredients stayed on the menu")
    api("POST", f"/admin/food/dishes/{dish}/approve", admin, {})
    k = api("PUT", "/food/my-kitchen", owner, {**KITCHEN, "delivery_fee_paise": 5000})
    expect(k["status"] == "approved", "fee change sent back for review")
    k = api("PUT", "/food/my-kitchen", owner, {**KITCHEN, "address": "99 New Road"})
    expect(k["status"] == "pending" and kid not in listed(), "moved kitchen stayed listed")
    api("POST", f"/admin/food/kitchens/{kid}/approve", admin, {})
    api("POST", "/food/my-kitchen/open", owner, {"on": False})
    expect(kid not in listed(), "closed kitchen listed")
    api("POST", "/food/my-kitchen/open", owner, {"on": True})
    api("POST", f"/admin/food/kitchens/{kid}/suspend", admin, {"note": "Complaint"})
    expect(kid not in listed(), "suspended kitchen listed")
    api("POST", "/food/my-kitchen/submit", owner, status=409)
    api("PUT", "/food/my-kitchen", owner, KITCHEN)
    expect(api("GET", "/food/my-kitchen", owner)["kitchen"]["status"] == "suspended", "saving lifted a suspension")


def check_who_can_do_what():
    pay.enable_cashfree()
    commission()
    owner, kid, dish = kitchen()
    buyer, order_id, _ = paid_order(kid, dish)
    other_owner, _, _ = kitchen()
    stranger, viewer, plain, manager = person(), person("super_admin"), person("admin", "view_food", "manage_food"), insider()
    pujari = person("pujari")
    for who in (pujari, viewer, manager):
        api("GET", "/food/kitchens", who, status=403)
        api("PUT", "/food/my-kitchen", who, KITCHEN, 403)
    api("GET", "/food/kitchens", status=401)
    for who in (stranger, owner):
        api("GET", f"/food/orders/{order_id}", who, status=404)
        api("POST", f"/food/orders/{order_id}/cancel", who, {}, 404)
    for who in (stranger, buyer, other_owner):
        api("GET", f"/food/my-kitchen/orders/{order_id}", who, status=404)
        step(who, order_id, "accepted", 404)
    api("PUT", f"/food/my-kitchen/dishes/{dish}", other_owner, DISH, 404)
    api("DELETE", f"/food/my-kitchen/dishes/{dish}", other_owner, status=404)
    api("GET", "/admin/food/kitchens", manager)
    # "viewer" is a Super Admin the owner did not let in; "plain" is an ordinary admin with leftover food permissions.
    for who in (viewer, plain, buyer, owner):
        api("GET", "/admin/food/kitchens", who, status=403)
        api("GET", "/admin/food/orders", who, status=403)
    for who in (viewer, plain, owner):
        api("POST", f"/admin/food/kitchens/{kid}/suspend", who, {"note": "no"}, 403)
        api("POST", f"/admin/food/dishes/{dish}/reject", who, {"note": "no"}, 403)
        api("POST", f"/admin/food/orders/{order_id}/cancel", who, {"reason": "no"}, 403)
    for who in (viewer, plain, owner):
        api("PUT", "/admin/food/commission", who, {"percent": 0}, 403)
        api("PUT", f"/admin/food/kitchens/{kid}/commission", who, {"percent": 0}, 403)
        api("POST", f"/admin/food/kitchens/{kid}/pay", who, {"expected_paise": 1, "reference": "UTR1234"}, 403)
    # Bank details: masked for the owner, full only for the Super Admin who pays.
    api("PUT", "/food/my-kitchen/payout", owner, {"holder": "Lakshmi Devi", "bank_name": "SBI", "bank_account_number": "998877665544", "bank_ifsc": "SBIN0001234"})
    mine = api("GET", "/food/my-kitchen", owner)["kitchen"]
    expect(mine["bank_account_last4"] == "5544" and "998877665544" not in str(mine), "owner sees the full number")
    expect(api("GET", f"/admin/food/kitchens/{kid}", insider())["bank_account_number"] == "998877665544", "super admin")
    # Papers: the owner and reviewers only, never through the public picture address.
    doc = mine["documents"][0]["id"]
    for who, status in ((owner, 200), (manager, 200), (viewer, 404), (other_owner, 404), (buyer, 404)):
        api("GET", f"/food/documents/{doc}/file", who, status=status)
    api("GET", f"/food/documents/{doc}/file", status=401)
    path = one("SELECT storage_path FROM food_kitchen_documents WHERE id = CAST(:d AS uuid)", d=doc)["storage_path"]
    api("GET", f"/food/media/{path.rsplit('/', 1)[-1]}", status=404)
    res = client.post("/api/v1/food/my-kitchen/documents/fssai", headers=owner["h"], files={"file": ("x.pdf", b"<html>hi</html>", "application/pdf")})
    expect(res.status_code == 400, "a web page was accepted as a paper")


def check_hidden_food_takes_no_orders_but_finishes_paid_ones():
    pay.enable_cashfree()
    commission()
    owner, kid, dish = kitchen()
    who, paid, _ = paid_order(kid, dish)
    late = api("POST", "/food/orders", who, order_body(who, kid, dish))
    go_live("false")
    api("GET", "/food/kitchens", who, status=404)
    api("GET", f"/food/kitchens/{kid}", who, status=404)
    api("POST", "/food/orders", who, order_body(who, kid, dish), 404)
    api("POST", f"/food/orders/{late['id']}/pay", who, status=404)
    api("PUT", "/food/my-kitchen", person(), KITCHEN, 404)
    api("POST", "/food/my-kitchen/dishes", owner, DISH, 404)
    expect(api("GET", "/config/public")["food_live"] is False, "config")
    api("GET", "/admin/food/kitchens", insider())
    api("GET", f"/food/orders/{paid}", who)
    for to in ("accepted", "preparing", "ready", "out_for_delivery"):
        step(owner, paid, to)
    step(owner, paid, "completed", code=row(paid)["handover_code"])
    expect(api("GET", "/food/my-kitchen/earnings", owner)["due_paise"] == 94000, "the kitchen is still owed its money")


def check_menu_shows_no_private_details():
    owner, kid, _ = kitchen()
    buyer = person()
    near, far = address(buyer), address(buyer, LAT + 0.2)
    card = next(k for k in api("GET", f"/food/kitchens?address_id={near}", buyer)["items"] if k["id"] == kid)
    expect(card["can_deliver"] and 1 <= card["distance_km"] <= 1.3, f"near {card}")
    card = next(k for k in api("GET", f"/food/kitchens?address_id={far}", buyer)["items"] if k["id"] == kid)
    expect(not card["can_deliver"] and card["pickup"], "far")
    very_far = address(buyer, LAT + 3)
    expect(kid not in [k["id"] for k in api("GET", f"/food/kitchens?address_id={very_far}", buyer)["items"]], "300 km away")
    api("GET", f"/food/kitchens?address_id={address(person())}", buyer, status=404)
    seen = str(api("GET", f"/food/kitchens/{kid}", buyer))
    for secret in (KITCHEN["phone"], KITCHEN["address"], "oksbi", str(LAT), owner["phone"], "Lakshmi"):
        expect(secret not in seen, f"menu shows {secret}")
    expect(kid not in [k["id"] for k in api("GET", "/food/kitchens", owner)["items"]], "own kitchen offered")
    sql("UPDATE users SET blocked = TRUE WHERE id = CAST(:id AS uuid)", id=owner["id"])
    api("GET", f"/food/kitchens/{kid}", buyer, status=404)


def check_order_rules():
    pay.enable_cashfree()
    owner, kid, dish = kitchen(min_order_paise=60000, notice_hours=48)
    who = person()
    sql("DELETE FROM platform_settings WHERE key = 'food_commission_percent'")
    api("POST", "/food/orders", who, order_body(who, kid, dish), 503)
    expect(api("GET", f"/food/kitchens/{kid}", who)["ordering_open"] is False, "open without a commission")
    commission()
    bad = lambda status, **over: api("POST", "/food/orders", who, order_body(who, kid, dish, **over), status)  # noqa: E731
    day = lambda n: (datetime.now(food.IST) + timedelta(days=n)).date().isoformat()  # noqa: E731
    bad(400, date=day(1))
    bad(400, date=day(-1))
    bad(400, date=day(45))
    bad(400, time="23:00")
    bad(400, items=[{"dish_id": dish, "quantity": 1}], expected_total_paise=54000)
    bad(409, expected_total_paise=100)
    bad(409, items=[{"dish_id": str(uuid.uuid4()), "quantity": 2}])
    bad(422, items=[])
    bad(422, items=[{"dish_id": dish, "quantity": -2}])
    bad(400, address_id=address(who, LAT + 0.5))
    bad(400, address_id=address(who, None, None))
    bad(404, address_id=address(person()))
    api("POST", "/food/orders", owner, order_body(owner, kid, dish), 400)
    _, _, other_dish = kitchen()
    bad(409, items=[{"dish_id": other_dish, "quantity": 2}])
    expect(one("SELECT COUNT(*) AS n FROM food_orders WHERE kitchen_id = CAST(:k AS uuid)", k=kid)["n"] == 0, "a refused order was saved")
    # Pickup has no delivery fee and needs no address.
    out = bad(200, fulfilment="pickup", expected_total_paise=100000)
    r = row(out["id"])
    expect((r["total_paise"], r["commission_paise"], r["kitchen_paise"], r["address"]) == (100000, 10000, 90000, None), f"{r}")
    # One kitchen can have its own rate; empty goes back to the common one.
    boss = insider()
    for percent, cut in ((5, 5000), (0, 0), (None, 10000)):
        k = api("PUT", f"/admin/food/kitchens/{kid}/commission", boss, {"percent": percent})
        expect(k["own_commission_percent"] == percent, f"{k['own_commission_percent']}")
        out = api("POST", "/food/orders", person(), order_body(who, kid, dish, fulfilment="pickup", expected_total_paise=100000))
        r = row(out["id"])
        expect((r["commission_paise"], r["kitchen_paise"]) == (cut, 100000 - cut), f"{percent}: {r}")
    for percent in (-1, 51):
        api("PUT", f"/admin/food/kitchens/{kid}/commission", boss, {"percent": percent}, 422)
        api("PUT", "/admin/food/commission", boss, {"percent": percent}, 422)


def check_paid_order_from_start_to_payout():
    fake = pay.enable_cashfree()
    commission(12.5)
    owner, kid, dish = kitchen()
    who = person()
    body = order_body(who, kid, dish)
    first = api("POST", "/food/orders", who, body)
    again = api("POST", "/food/orders", who, body)
    expect(first["id"] == again["id"] and first["checkout"]["order_id"] == again["checkout"]["order_id"], "a double tap made two orders")
    oid, gw = first["id"], first["checkout"]["order_id"]
    expect(fake.orders[gw]["order_amount"] == 1040 and gw.startswith("FDO-FOOD-"), f"{fake.orders[gw]}")
    expect(api("GET", "/food/my-kitchen/orders", owner)["items"] == [], "the kitchen saw an unpaid order")
    api("GET", f"/food/my-kitchen/orders/{oid}", owner, status=404)
    fake.pay(gw)
    webhook(gw)
    webhook(gw)
    r = row(oid)
    expect((r["status"], r["payment_status"], r["commission_paise"], r["kitchen_paise"]) == ("placed", "paid", 12500, 91500), f"{r}")
    expect(one("SELECT COUNT(*) AS n FROM notifications WHERE user_id = CAST(:u AS uuid) AND link LIKE '/customer/food/kitchen/orders/%'", u=owner["id"])["n"] == 1, "the kitchen must be told once")
    status = api("GET", f"/payments/charges/{first['checkout']['payment_id']}/status", who)
    expect(status["status"] == "paid" and status["purpose"] == "food_order" and status["food_order_id"] == oid, f"{status}")
    mine = api("GET", f"/food/orders/{oid}", who)
    expect("handover_code" not in mine and mine["can_cancel"], "code shown before the kitchen accepted")
    # Later price and commission changes never touch this order.
    commission(50)
    api("PUT", f"/food/my-kitchen/dishes/{dish}", owner, {**DISH, "price_paise": 99900})
    expect(row(oid)["kitchen_paise"] == 91500, "a past order changed")
    step(owner, oid, "ready", 409)
    k = step(owner, oid, "accepted")
    expect(k["contact_phone"] == who["phone"] and "handover_code" not in str(k), "the kitchen can read the code")
    step(owner, oid, "accepted")
    api("POST", f"/food/orders/{oid}/cancel", who, {}, 409)
    code = api("GET", f"/food/orders/{oid}", who)["handover_code"]
    for to in ("preparing", "ready", "out_for_delivery"):
        step(owner, oid, to)
    wrong = "0000" if code != "0000" else "1111"
    step(owner, oid, "completed", 400)
    step(owner, oid, "completed", 400, code=wrong)
    expect(row(oid)["handover_attempts"] == 2, "wrong codes are not counted")
    done = step(owner, oid, "completed", code=code)
    expect(done["status"] == "completed" and "contact_phone" not in done and "address" not in done, "customer details stay after the order")
    expect("handover_code" not in api("GET", f"/food/orders/{oid}", who), "code after completion")
    # Payout: exact amount, once.
    boss = insider()
    e = api("GET", "/food/my-kitchen/earnings", owner)
    expect(e["due_paise"] == 91500 and e["paid_paise"] == 0, f"{e}")
    api("POST", f"/admin/food/kitchens/{kid}/pay", boss, {"expected_paise": 91499, "reference": "UTR123456"}, 409)
    out = api("POST", f"/admin/food/kitchens/{kid}/pay", boss, {"expected_paise": 91500, "reference": "UTR123456"})
    expect(out["earnings"]["due_paise"] == 0 and out["earnings"]["paid_paise"] == 91500, f"{out['earnings']}")
    api("POST", f"/admin/food/kitchens/{kid}/pay", boss, {"expected_paise": 91500, "reference": "UTR123456"}, 409)
    expect(api("GET", "/food/my-kitchen/earnings", owner)["payouts"][0]["reference"] == "UTR123456", "payout shown")


def refunded(order_id: str) -> int:
    return one("""SELECT COALESCE(SUM(r.amount_paise), 0) AS n FROM refunds r JOIN payments p ON p.id = r.payment_id
                  WHERE p.subject_id = CAST(:o AS uuid) AND r.status = 'successful'""", o=order_id)["n"]


def check_cancelling_returns_all_the_money_once():
    fake = pay.enable_cashfree()
    commission()
    owner, kid, dish = kitchen()
    who, oid, _ = paid_order(kid, dish)
    out = api("POST", f"/food/orders/{oid}/cancel", who, {"reason": "Puja moved"})
    expect(out["status"] == "cancelled" and out["refund_status"] == "successful", f"{out}")
    api("POST", f"/food/orders/{oid}/cancel", who, {}, 409)
    step(owner, oid, "accepted", 409)
    expect(refunded(oid) == 104000 and fake.refund_creates == 1, "customer cancel")
    # The kitchen, also after accepting; a reason is needed.
    _, oid, _ = paid_order(kid, dish)
    step(owner, oid, "accepted")
    api("POST", f"/food/my-kitchen/orders/{oid}/cancel", owner, {}, 400)
    api("POST", f"/food/my-kitchen/orders/{oid}/cancel", owner, {"reason": "Cook is unwell"})
    api("POST", f"/food/my-kitchen/orders/{oid}/cancel", owner, {"reason": "Cook is unwell"}, 409)
    expect(refunded(oid) == 104000, "kitchen cancel")
    # Nobody accepted in time.
    _, oid, _ = paid_order(kid, dish)
    _, fresh, _ = paid_order(kid, dish)
    sql("UPDATE food_orders SET accept_by = NOW() - INTERVAL '1 minute' WHERE id = CAST(:o AS uuid)", o=oid)
    db = SessionLocal()
    expect(food.cancel_unaccepted(db)["cancelled"] == 1 and food.cancel_unaccepted(db)["cancelled"] == 0, "auto cancel")
    db.close()
    expect(refunded(oid) == 104000 and row(oid)["cancelled_by"] == "system" and row(fresh)["status"] == "placed", "auto cancel refund")
    # An admin can cancel until the end; five wrong codes lock the order until an admin finishes it.
    admin = insider()
    api("POST", f"/admin/food/orders/{fresh}/complete", admin, {"reason": "x"}, 409)
    for to in ("accepted", "preparing", "ready", "out_for_delivery"):
        step(owner, fresh, to)
    code = row(fresh)["handover_code"]
    for _ in range(5):
        step(owner, fresh, "completed", 400, code="12a4")
    step(owner, fresh, "completed", 423, code=code)
    api("POST", f"/admin/food/orders/{fresh}/complete", admin, {"reason": "Customer confirmed by phone"})
    api("POST", f"/admin/food/orders/{fresh}/cancel", admin, {"reason": "x"}, 409)
    expect(api("GET", "/food/my-kitchen/earnings", owner)["due_paise"] == 94000, "cancelled orders must earn nothing")


def check_unpaid_late_and_stopped_kitchen():
    fake = pay.enable_cashfree()
    commission()
    owner, kid, dish = kitchen()
    # Given up before paying, then paid anyway: the money goes back.
    who = person()
    out = api("POST", "/food/orders", who, order_body(who, kid, dish))
    gw = out["checkout"]["order_id"]
    api("POST", f"/payments/charges/{out['checkout']['payment_id']}/abandon", who)
    expect(row(out["id"])["status"] == "cancelled" and row(out["id"])["payment_status"] == "failed", "abandon")
    expect(api("GET", "/food/orders", who)["items"] == [], "an unpaid, closed order is listed")
    api("POST", f"/food/orders/{out['id']}/pay", who, status=409)
    fake.pay(gw)
    expect(webhook(gw).json()["outcome"] == "refunded", "late payment")
    r = row(out["id"])
    expect(r["status"] == "cancelled" and r["payment_status"] == "refunded" and refunded(out["id"]) == 104000, f"{r}")
    # The kitchen was stopped while the customer was paying.
    out = api("POST", "/food/orders", who, order_body(who, kid, dish))
    api("POST", f"/admin/food/kitchens/{kid}/suspend", insider(), {"note": "Complaint"})
    fake.pay(out["checkout"]["order_id"])
    webhook(out["checkout"]["order_id"])
    expect(row(out["id"])["payment_status"] == "refunded" and refunded(out["id"]) == 104000, "stopped kitchen")
    expect(api("GET", "/food/my-kitchen/orders", owner)["items"] == [], "the kitchen got a refunded order")


def check_cancel_and_accept_at_the_same_moment():
    pay.enable_cashfree()
    commission()
    owner, kid, dish = kitchen()
    for _ in range(4):
        who, oid, _ = paid_order(kid, dish)
        codes = {}
        ts = [
            threading.Thread(target=lambda: codes.update(a=client.post(f"/api/v1/food/my-kitchen/orders/{oid}/step", json={"to": "accepted"}, headers=owner["h"]).status_code)),
            threading.Thread(target=lambda: codes.update(c=client.post(f"/api/v1/food/orders/{oid}/cancel", json={}, headers=who["h"]).status_code)),
        ]
        [t.start() for t in ts]
        [t.join() for t in ts]
        expect(sorted(codes.values()) == [200, 409], f"both won or both lost: {codes}")
        cancelled = row(oid)["status"] == "cancelled"
        expect(refunded(oid) == (104000 if cancelled else 0), "refund does not match the result")


def check_account_deletion():
    from app.account_lifecycle import anonymise_user, obligations

    pay.enable_cashfree()
    commission()
    owner, kid, dish = kitchen()
    who, oid, _ = paid_order(kid, dish)
    db = SessionLocal()
    user = lambda p: dict(one("SELECT * FROM users WHERE id = CAST(:id AS uuid)", id=p["id"]))  # noqa: E731
    expect(obligations(db, user(who))["food_orders_open"] and obligations(db, user(owner))["food_orders_open"], "open order ignored")
    for to in ("accepted", "preparing", "ready", "out_for_delivery"):
        step(owner, oid, to)
    step(owner, oid, "completed", code=row(oid)["handover_code"])
    ob = obligations(db, user(owner))
    expect(not ob["food_orders_open"] and ob["pending_settlement_paise"] == 94000, f"{ob}")
    expect(not obligations(db, user(who))["food_orders_open"], "finished order blocks")
    anonymise_user(db, owner["id"])
    anonymise_user(db, who["id"])
    db.commit()
    db.close()
    k = one("SELECT * FROM food_kitchens WHERE id = CAST(:k AS uuid)", k=kid)
    expect(k["upi_id"] is None and k["phone"] == "" and k["status"] == "suspended", "kitchen details kept")
    expect(one("SELECT COUNT(*) AS n FROM food_kitchen_documents WHERE kitchen_id = CAST(:k AS uuid)", k=kid)["n"] == 0, "papers kept")
    expect(not list((_storage.DOC_ROOT / "food-documents" / kid).glob("*")), "paper files kept")
    r = row(oid)
    expect(r["contact_phone"] is None and r["address"] is None and r["kitchen_paise"] == 94000, "order record")


if __name__ == "__main__":
    name = sys.argv[1]
    go_live()
    globals()[f"check_{name}"]()
    print(f"PASS {name}")
