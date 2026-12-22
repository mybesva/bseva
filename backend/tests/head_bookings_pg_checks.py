"""Head Pujari assignment checks. Run by tests/test_head_bookings_pg.py in its own process."""
from __future__ import annotations

import json
import sys
import threading
import uuid
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from app.db import SessionLocal, engine  # noqa: E402
from app.mail import senders, smtp_client  # noqa: E402

smtp_client.send_email = senders.send_email = lambda **kw: {"ok": True, "status": "sent", "to": kw.get("to")}

from app.main import app  # noqa: E402
from app.security import create_access_token, hash_password  # noqa: E402

client = TestClient(app)
PW = hash_password("Head@Check123")
DAY = [40]


def run(sql, **p):
    with engine.begin() as c:
        return c.execute(text(sql), p)


def user(role, name, *, lat=None, lng=None, services=()):
    uid = str(uuid.uuid4())
    run("""INSERT INTO users (id, name, email, role, password_hash, account_state)
           VALUES (CAST(:id AS uuid), :n, :e, :r, :pw, 'active')""", id=uid, n=name, e=f"hb-{uid[:8]}@example.com", r=role, pw=PW)
    if role in ("pujari", "head_pujari"):
        run("""INSERT INTO pujari_profiles (user_id, requested_level, approved_level, verification_status, available,
                 profile_complete, is_head_pujari, latitude, longitude, city)
               VALUES (CAST(:id AS uuid), 2, 2, 'approved', TRUE, TRUE, :h, :la, :lo, 'Bengaluru')""",
            id=uid, h=role == "head_pujari", la=lat, lo=lng)
        for s in services:
            run("INSERT INTO pujari_verified_services (pujari_id, service_id) VALUES (CAST(:p AS uuid), CAST(:s AS uuid))", p=uid, s=s)
    return uid, {"Authorization": f"Bearer {create_access_token(uid, role, PW, mfa=role == 'super_admin')}"}


SVC, OTHER_SVC = [str(r) for r in run("SELECT id FROM services ORDER BY name LIMIT 2").scalars().all()]
HERE, FAR = (12.97, 77.59), (17.38, 78.48)
_, boss = user("super_admin", "Boss")
cust, cust_auth = user("customer", "Ravi Kumar")
head, head_auth = user("head_pujari", "Head One", lat=FAR[0], lng=FAR[1], services=[SVC])  # about 500 km away
head2, head2_auth = user("head_pujari", "Head Two", lat=FAR[0], lng=FAR[1])  # not verified for the puja
near, near_auth = user("pujari", "Near Pujari", lat=12.98, lng=77.60, services=[SVC])
far, far_auth = user("pujari", "Far Pujari", lat=13.4, lng=77.59, services=[SVC])
unver, _ = user("pujari", "Unverified Pujari", lat=12.97, lng=77.59, services=[OTHER_SVC])


def booking(*, status="pending_acceptance", paid="paid", pujari=None, mode="in_person", day=None, start="10:00", end="12:00"):
    if day is None:
        DAY[0] += 1
        day = date.today() + timedelta(days=DAY[0])
    bid = str(uuid.uuid4())
    run("""INSERT INTO bookings (id, booking_number, customer_id, pujari_id, service_id, package_type, mode, booking_date,
             start_time, end_time, status, payment_status, base_price_paise, gst_percent, gst_amount_paise, total_paise,
             address, location_label, latitude, longitude)
           VALUES (CAST(:id AS uuid), :num, CAST(:c AS uuid), CAST(:p AS uuid), CAST(:s AS uuid), 'standard', :m, :d,
             CAST(:st AS time), CAST(:en AS time), :status, :paid, 100000, 0, 0, 100000,
             '12 Secret Street', '12 Secret Street, Jayanagar', :la, :lo)""",
        id=bid, num=f"BSV-HB-{bid[:8].upper()}", c=cust, p=pujari, s=SVC, m=mode, d=day, st=start, en=end, status=status,
        paid=paid, la=HERE[0], lo=HERE[1])
    return bid


def offer(bid, pujari):
    from app.booking_offers import ensure_offers_table

    with SessionLocal() as db:
        ensure_offers_table(db)
        db.commit()
    run("INSERT INTO booking_pujari_offers (booking_id, pujari_id, status) VALUES (CAST(:b AS uuid), CAST(:p AS uuid), 'invited')", b=bid, p=pujari)


def row(bid):
    return run("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)", id=bid).mappings().one()


def post(path, auth, body=None):
    return client.post(f"/api/v1{path}", headers=auth, json=body or {})


def tab(name, auth=None, q=""):
    r = client.get(f"/api/v1/head/bookings?tab={name}&page_size=100&q={q}", headers=auth or head_auth)
    assert r.status_code == 200, r.text
    return {i["id"]: i for i in r.json()["items"]}


def notes(uid, title):
    return run("SELECT COUNT(*) FROM notifications WHERE user_id = CAST(:u AS uuid) AND title = :t", u=uid, t=title).scalar()


assign = lambda bid, pid, auth=None, **x: post(f"/head/bookings/{bid}/assign", auth or head_auth, {"pujari_id": pid, **x})  # noqa: E731
take = lambda bid, auth=None: post(f"/head/bookings/{bid}/take", auth or head_auth, {"terms_accepted": True})  # noqa: E731

# --- who may use it
b1 = booking()
for auth in (near_auth, cust_auth, boss):
    assert client.get("/api/v1/head/bookings", headers=auth).status_code == 403
    assert assign(b1, near, auth).status_code == 403 and take(b1, auth).status_code == 403
assert client.get("/api/v1/head/bookings").status_code == 401

# --- every paid puja is listed, at any distance, virtual too; customer details are never sent
virtual, unpaid = booking(mode="virtual"), booking(paid="pending", status="awaiting_payment")
past = booking(day=date.today() - timedelta(days=2))
needs = tab("needs")
assert b1 in needs and virtual in needs and unpaid not in needs and past not in needs
raw = json.dumps(needs)
assert not any(x in raw for x in ("Secret", "Ravi", "total_paise", "customer", "otp", "latitude")), "customer details leaked"
assert needs[b1]["area"] == "Jayanagar" and needs[b1]["can_change"] and needs[b1]["can_take"]
assert not tab("needs", head2_auth)[b1]["can_take"], "not verified for this puja"
assert list(tab("needs", q=needs[b1]["booking_number"])) == [b1]
assert client.get("/api/v1/head/bookings?tab=x", headers=head_auth).status_code == 400

# --- the pujari list: nearest first, only pujaris who can be assigned
r = client.get(f"/api/v1/head/bookings/{b1}/available-pujaris", headers=head_auth).json()
ids = [p["id"] for p in r["pujaris"]]
assert ids.index(near) < ids.index(far) and unver not in ids and head not in ids
assert near in [p["id"] for p in r["nearby_pujaris"]] and far in [p["id"] for p in r["other_pujaris"]]

# --- assign to myself: confirmed at once from 500 km away; open requests are closed
offer(b1, near)
assert post(f"/head/bookings/{b1}/take", head_auth, {}).status_code == 400, "terms needed"
assert take(b1, head2_auth).status_code == 400, "not verified for this puja"
r = take(b1)
assert r.status_code == 200, r.text
b = row(b1)
assert str(b["pujari_id"]) == head and b["status"] == "confirmed" and b["accepted_at"]
assert notes(cust, "Booking Accepted") == 1
assert post(f"/bookings/{b1}/accept", near_auth, {"terms_accepted": True}).status_code in (403, 409)
assert b1 in tab("mine") and b1 in tab("others", head2_auth) and b1 not in tab("needs")
assert take(b1).status_code == 400, "already mine"
clash = booking(day=b["booking_date"], start="11:00", end="13:00")
assert take(clash).status_code == 409 and row(clash)["pujari_id"] is None, "schedule clash changes nothing"

# --- a head may hand over a puja they hold; the pujari must accept, and the head is told
r = assign(b1, near)
assert r.status_code == 200, r.text
b = row(b1)
assert str(b["pujari_id"]) == near and b["status"] == "pending_acceptance"
last = b["assignment_history"][-1]
assert last["by"] == head and last["by_role"] == "head_pujari" and last["from"] == head
item = tab("others")[b1]
assert item["assigned_by_me"] and item["can_change"] and item["pujari_name"] == "Near Pujari"
assert assign(b1, near).status_code == 400
assert not tab("others", head2_auth)[b1]["can_change"] and assign(b1, far, head2_auth).status_code == 409
assert post(f"/bookings/{b1}/accept", near_auth, {"terms_accepted": True}).status_code == 200
assert notes(head, "Pujari Accepted") == 1
assert assign(b1, far).status_code == 409 and take(b1).status_code == 409, "accepted: only Admin"
assert not tab("others")[b1]["can_change"]

# --- rejected: heads are told and can assign again
b2 = booking()
assert assign(b2, near).status_code == 200
before = notes(head, "Puja Needs A Pujari")
assert post(f"/bookings/{b2}/reject", near_auth, {"reason": "Not free that day"}).status_code == 200
assert notes(head, "Puja Needs A Pujari") == before + 1
assert tab("needs")[b2]["can_change"] and tab("needs")[b2]["pujari_name"] is None
r = client.get(f"/api/v1/head/bookings/{b2}/available-pujaris", headers=head_auth).json()
assert r["current_pujari_id"] is None and r["declined_pujari_id"] == near, "the pujari who rejected is not shown as assigned"
assert assign(b2, near).status_code == 200, "the same pujari can be asked again"
assert post(f"/bookings/{b2}/reject", near_auth, {"reason": "Not free that day"}).status_code == 200
assert assign(b2, far).status_code == 200 and str(row(b2)["pujari_id"]) == far
assert post(f"/bookings/{b2}/reject", far_auth, {"reason": "Not free that day"}).status_code == 200
assert take(b2).status_code == 200 and row(b2)["status"] == "confirmed", "take a rejected puja"

# --- Admin gives it to the head: accept it or hand it over. Admin gives it to someone else: locked.
b3, b4 = booking(), booking()
admin = lambda bid, pid: post(f"/admin/bookings/{bid}/assign", boss, {"pujari_id": pid})  # noqa: E731
assert admin(b3, head).status_code == 200 and tab("mine")[b3]["can_change"]
assert assign(b3, far).status_code == 200 and str(row(b3)["pujari_id"]) == far
assert admin(b4, near).status_code == 200
assert assign(b4, far).status_code == 409 and take(b4).status_code == 409
b5 = booking()
assert admin(b5, head).status_code == 200 and take(b5).status_code == 200 and row(b5)["status"] == "confirmed"
assert admin(b5, near).status_code == 200, "Admin can still change it"

# --- Admin sees which Head Pujari assigned it, in the list and in the details
found = client.get("/api/v1/bookings?limit=200", headers=boss).json()["items"]
who = {i["id"]: i.get("assigned_by_head_name") for i in found}
assert who[b3] == "Head One" and who[b4] is None and who[b5] is None
assert client.get(f"/api/v1/bookings/{b3}", headers=boss).json()["assigned_by_head_name"] == "Head One"
assert client.get(f"/api/v1/bookings/{b4}", headers=boss).json()["assigned_by_head_name"] is None

# --- closed pujas and wrong pujaris
for state in ("in_progress", "completed", "cancelled"):
    x = booking(status=state)
    assert assign(x, near).status_code == 409 and take(x).status_code == 409, state
assert assign(past, near).status_code == 409 and assign(unpaid, near).status_code in (404, 409)
b6 = booking()
assert assign(b6, unver).status_code == 400 and assign(b6, head).status_code == 400
assert assign(b6, str(uuid.uuid4())).status_code == 400 and assign(str(uuid.uuid4()), near).status_code == 404

# --- a schedule clash warns first, then can be overridden, as for Admin
day = row(b1)["booking_date"]
b7 = booking(day=day, start="11:00", end="13:00")
assert assign(b7, near).status_code == 409 and assign(b7, near, force_assign=True).status_code == 200

# --- head and a nearby pujari at the same moment: exactly one gets it
b8 = booking()
offer(b8, near)
codes = {}
jobs = [threading.Thread(target=lambda: codes.update(head=take(b8).status_code)),
        threading.Thread(target=lambda: codes.update(near=post(f"/bookings/{b8}/accept", near_auth, {"terms_accepted": True}).status_code))]
[j.start() for j in jobs], [j.join() for j in jobs]
assert sorted(codes.values())[0] == 200 and sorted(codes.values())[1] in (403, 409), codes
assert str(row(b8)["pujari_id"]) == (head if codes["head"] == 200 else near)

# --- new paid puja: heads are told once, except one already asked as a nearby pujari
from app.head_bookings import notify_heads_new_puja  # noqa: E402

b9 = booking()
offer(b9, head2)
with SessionLocal() as db:
    notify_heads_new_puja(db, dict(row(b9)))
    db.commit()
assert notes(head, "New Puja Booked") == 1 and notes(head2, "New Puja Booked") == 0

# --- everyone nearby declined: heads are told
assert notes(head2, "Puja Needs A Pujari") >= 1
b10 = booking()
offer(b10, near)
before = notes(head, "Puja Needs A Pujari")
assert post(f"/bookings/{b10}/reject", near_auth, {"reason": "Not free that day"}).status_code == 200
assert notes(head, "Puja Needs A Pujari") == before + 1

# --- a head taking pujas anywhere does not open customer booking anywhere: that still needs a pujari in range
from app.domain import service_available_near  # noqa: E402

with SessionLocal() as db:
    assert service_available_near(db, *HERE, service_id=SVC), "a verified pujari is near"
    assert not service_available_near(db, 26.91, 75.78, service_id=SVC), "nobody near, though heads take any distance"

run("UPDATE pujari_profiles SET is_head_pujari = FALSE WHERE user_id = CAST(:id AS uuid)", id=head)
assert client.get("/api/v1/head/bookings", headers=head_auth).status_code == 403, "no longer a head"
print("PASS")
