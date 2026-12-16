"""Samagri Excel import and bulk actions against a real PostgreSQL database. Run one by name from
tests/test_samagri_import_pg.py, each in its own process."""
from __future__ import annotations

import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from app.db import engine  # noqa: E402
from app.main import app  # noqa: E402
from app.security import create_access_token, hash_password  # noqa: E402

client = TestClient(app)


def expect(cond, msg):
    if not cond:
        raise AssertionError(msg)


def _user(role: str) -> dict:
    uid = str(uuid.uuid4())
    with engine.begin() as c:
        c.execute(
            text("""INSERT INTO users (id, name, email, role, password_hash, account_state)
                    VALUES (CAST(:id AS uuid), :n, :e, :r, :pw, 'active')"""),
            {"id": uid, "n": f"Samagri {role}", "e": f"sam-{uid[:8]}@example.com", "r": role, "pw": hash_password("Sam@Check123")},
        )
        return dict(c.execute(text("SELECT * FROM users WHERE id = CAST(:id AS uuid)"), {"id": uid}).mappings().one())


def _auth(role: str = "super_admin") -> dict:
    u = _user(role)
    return {"Authorization": f"Bearer {create_access_token(str(u['id']), u['role'], u['password_hash'], mfa=True)}"}


def _service() -> str:
    """A fresh copy of a seeded service with an empty Samagri list."""
    with engine.begin() as c:
        src = c.execute(text("SELECT id::text FROM services ORDER BY name LIMIT 1")).scalar_one()
        sid = str(uuid.uuid4())
        cols = [r[0] for r in c.execute(text(
            "SELECT column_name FROM information_schema.columns WHERE table_name='services' AND column_name NOT IN ('id','slug')"))]
        cl = ", ".join(f'"{x}"' for x in cols)
        c.execute(text(f"INSERT INTO services (id, slug, {cl}) SELECT CAST(:n AS uuid), :slug, {cl} FROM services WHERE id = CAST(:s AS uuid)"),
                  {"n": sid, "slug": f"sam-check-{sid[:8]}", "s": src})
    return sid


def _item(name: str, te: str | None = None) -> str:
    iid = str(uuid.uuid4())
    with engine.begin() as c:
        c.execute(text("INSERT INTO samagri_items (id, name, unit, active) VALUES (CAST(:i AS uuid), :n, 'g', TRUE)"), {"i": iid, "n": name})
        if te:
            c.execute(text("INSERT INTO samagri_item_translations (samagri_item_id, language_code, item_name) VALUES (CAST(:i AS uuid), 'te', :t)"),
                      {"i": iid, "t": te})
    return iid


def _links(sid: str) -> dict[str, dict]:
    with engine.connect() as c:
        rows = c.execute(text("""SELECT si.name, ss.* FROM service_samagri ss JOIN samagri_items si ON si.id = ss.samagri_item_id
                                 WHERE ss.service_id = CAST(:s AS uuid)"""), {"s": sid}).mappings().all()
    return {r["name"]: dict(r) for r in rows}


def _rows(*items):
    return [{"row": n, "item_name": i[0], "qty": i[1], "unit": i[2], "provided_by": i[3], "optional": i[4],
             "item_name_te": i[5] if len(i) > 5 else None} for n, i in enumerate(items, 5)]


def check_preview_writes_nothing():
    sid, h = _service(), _auth()
    tag = uuid.uuid4().hex[:6]
    r = client.post(f"/api/v1/admin/services/{sid}/samagri/import", headers=h,
                    json={"rows": _rows((f"Brand new {tag}", "2", "pcs", "BSEVA", False)), "dry_run": True})
    expect(r.status_code == 200, r.text)
    body = r.json()
    expect(body["summary"]["new_items"] == 1 and body["rows"][0]["action"] == "new_item", body)
    expect(not _links(sid), "preview must not save")
    with engine.connect() as c:
        expect(not c.execute(text("SELECT 1 FROM samagri_items WHERE name = :n"), {"n": f"Brand new {tag}"}).first(), "preview created an item")


def check_import_matches_and_creates():
    sid, h = _service(), _auth()
    tag = uuid.uuid4().hex[:6]
    turmeric = _item(f"Turmeric {tag}")
    kumkum = _item(f"Kumkum {tag}", te=f"కుంకుమ {tag}")
    rows = _rows(
        (f"  turmeric   {tag} ", "100", "g", "BSEVA", False),          # matched by English name, any case/spaces
        (f"Red powder {tag}", "50", "g", "CUSTOMER", True, f"కుంకుమ {tag}"),  # matched by Telugu name
        (f"Ghee {tag}", "1/4", "L", "BSEVA", False, f"నెయ్యి {tag}"),   # not in catalogue -> created
    )
    r = client.post(f"/api/v1/admin/services/{sid}/samagri/import", headers=h, json={"rows": rows, "dry_run": False})
    expect(r.status_code == 200, r.text)
    s = r.json()["summary"]
    expect(s == {"items": 3, "new_items": 1, "added": 3, "updated": 0, "unchanged": 0, "removed": 0}, s)
    links = _links(sid)
    t = links[f"Turmeric {tag}"]
    expect(str(t["samagri_item_id"]) == turmeric and t["qty_small"] == "100" and t["provided_by"] == "BSEVA"
           and t["customer_provided"] is False and t["sort_order"] == 1 and float(t["quantity"]) == 100, t)
    k = links[f"Kumkum {tag}"]
    expect(str(k["samagri_item_id"]) == kumkum and k["optional"] is True and k["required"] is False
           and k["provided_by"] == "CUSTOMER" and k["customer_provided"] is True, k)
    g = links[f"Ghee {tag}"]
    expect(g["qty_small"] == "1/4" and g["unit"] == "L" and g["sort_order"] == 3, g)
    with engine.connect() as c:
        te = c.execute(text("SELECT item_name FROM samagri_item_translations WHERE samagri_item_id = :i AND language_code='te'"),
                       {"i": g["samagri_item_id"]}).scalar()
    expect(te == f"నెయ్యి {tag}", te)


def check_reimport_updates_and_replace_removes():
    sid, h = _service(), _auth()
    tag = uuid.uuid4().hex[:6]
    url = f"/api/v1/admin/services/{sid}/samagri/import"
    first = _rows((f"A {tag}", "1", "pcs", "BSEVA", False), (f"B {tag}", "2", "pcs", "BSEVA", False), (f"C {tag}", "3", "pcs", "CUSTOMER", False))
    expect(client.post(url, headers=h, json={"rows": first, "dry_run": False}).status_code == 200, "first import")
    with engine.begin() as c:  # a size-specific quantity set on the screen must survive a re-import
        c.execute(text("UPDATE service_samagri SET qty_large = '9' WHERE service_id = CAST(:s AS uuid)"), {"s": sid})
    second = _rows((f"A {tag}", "1", "pcs", "BSEVA", False), (f"B {tag}", "5", "pcs", "CUSTOMER", True))
    prev = client.post(url, headers=h, json={"rows": second, "dry_run": True, "replace": True}).json()["summary"]
    expect(prev == {"items": 2, "new_items": 0, "added": 0, "updated": 1, "unchanged": 1, "removed": 1}, prev)
    expect(len(_links(sid)) == 3, "preview changed the list")
    expect(client.post(url, headers=h, json={"rows": second, "dry_run": False, "replace": True}).status_code == 200, "second import")
    links = _links(sid)
    expect(set(links) == {f"A {tag}", f"B {tag}"}, links.keys())
    b = links[f"B {tag}"]
    expect(b["qty_small"] == "5" and b["provided_by"] == "CUSTOMER" and b["optional"] is True and b["qty_large"] == "9", b)
    # Without replace, items missing from the file stay.
    expect(client.post(url, headers=h, json={"rows": _rows((f"D {tag}", "1", None, "BSEVA", False)), "dry_run": False}).status_code == 200, "")
    expect(len(_links(sid)) == 3, "merge import removed items")


def check_bad_rows_are_rejected():
    sid, h = _service(), _auth()
    tag = uuid.uuid4().hex[:6]
    rows = _rows((f"X {tag}", "", "g", "BSEVA", False), (f"Y {tag}", "1", "g", "PUJARI", False),
                 (f"Z {tag}", "1", "g", "BSEVA", False), (f"z {tag}", "2", "g", "BSEVA", False), ("", "1", "g", "BSEVA", False))
    url = f"/api/v1/admin/services/{sid}/samagri/import"
    prev = client.post(url, headers=h, json={"rows": rows, "dry_run": True}).json()
    expect(prev["ok"] is False and len(prev["errors"]) == 2, prev["errors"])
    expect(any("Who Provides" in e for e in prev["errors"]) and any("already on row" in e for e in prev["errors"]), prev["errors"])
    # No quantity / no item name are warnings, not blockers.
    expect(any("no quantity" in w for w in prev["warnings"]) and any("no item name" in w for w in prev["warnings"]), prev)
    r = client.post(url, headers=h, json={"rows": rows, "dry_run": False})
    expect(r.status_code == 400 and not _links(sid), r.text)
    expect(client.post(url, headers=h, json={"rows": [], "dry_run": True}).json()["ok"] is False, "empty file accepted")


def check_no_quantity_and_nameless_rows_still_save():
    """QA: clothes etc. need no quantity, and a stray row with no item name should not block the whole file."""
    sid, h = _service(), _auth()
    tag = uuid.uuid4().hex[:6]
    rows = _rows((f"Cloth {tag}", "", None, "CUSTOMER", False), ("", "1", "g", "BSEVA", False),
                 (f"Rice {tag}", "1", "kg", "BSEVA", False))
    url = f"/api/v1/admin/services/{sid}/samagri/import"
    prev = client.post(url, headers=h, json={"rows": rows, "dry_run": True}).json()
    expect(prev["ok"] is True and not prev["errors"] and len(prev["warnings"]) == 2, prev)
    expect(prev["summary"]["items"] == 2, prev["summary"])
    expect(prev["skipped_rows"] == [6] and [q["row"] for q in prev["no_quantity"]] == [5], prev)
    r = client.post(url, headers=h, json={"rows": rows, "dry_run": False})
    expect(r.status_code == 200, r.text)
    with engine.connect() as c:
        got = c.execute(text(
            """SELECT si.name, ss.qty_small, ss.quantity FROM service_samagri ss
               JOIN samagri_items si ON si.id = ss.samagri_item_id WHERE ss.service_id = CAST(:s AS uuid)"""
        ), {"s": sid}).mappings().all()
    by = {g["name"]: g for g in got}
    expect(len(by) == 2 and by[f"Cloth {tag}"]["qty_small"] is None and by[f"Cloth {tag}"]["quantity"] is None, got)
    expect(by[f"Rice {tag}"]["qty_small"] == "1", got)
    # The same file again is "no change", also for the item without a quantity.
    again = client.post(url, headers=h, json={"rows": rows, "dry_run": True}).json()
    expect(again["summary"]["unchanged"] == 2, again["summary"])


def check_bulk_actions():
    sid, h = _service(), _auth()
    tag = uuid.uuid4().hex[:6]
    rows = _rows((f"P {tag}", "1", "g", "BSEVA", False), (f"Q {tag}", "2", "g", "BSEVA", False), (f"R {tag}", "3", "g", "CUSTOMER", False))
    client.post(f"/api/v1/admin/services/{sid}/samagri/import", headers=h, json={"rows": rows, "dry_run": False})
    ids = {n: str(v["samagri_item_id"]) for n, v in _links(sid).items()}
    with engine.begin() as c:
        c.execute(text("UPDATE service_samagri SET qty_medium = '7' WHERE service_id = CAST(:s AS uuid)"), {"s": sid})
    url = f"/api/v1/admin/services/{sid}/samagri/bulk"
    r = client.post(url, headers=h, json={"samagri_item_ids": [ids[f"P {tag}"], ids[f"Q {tag}"]], "action": "move_to_customer"})
    expect(r.status_code == 200 and r.json()["updated"] == 2, r.text)
    l = _links(sid)
    expect(all(l[n]["provided_by"] == "CUSTOMER" and l[n]["customer_provided"] is True and l[n]["qty_medium"] == "7"
               for n in (f"P {tag}", f"Q {tag}")), l)
    client.post(url, headers=h, json={"samagri_item_ids": [ids[f"R {tag}"]], "action": "move_to_kit"})
    client.post(url, headers=h, json={"samagri_item_ids": [ids[f"R {tag}"]], "action": "set_optional"})
    r_row = _links(sid)[f"R {tag}"]
    expect(r_row["provided_by"] == "BSEVA" and r_row["customer_provided"] is False and r_row["optional"] is True and r_row["required"] is False, r_row)
    client.post(url, headers=h, json={"samagri_item_ids": [ids[f"R {tag}"]], "action": "set_required"})
    expect(_links(sid)[f"R {tag}"]["optional"] is False, "set_required")
    r = client.post(url, headers=h, json={"samagri_item_ids": [ids[f"P {tag}"]], "action": "remove"})
    expect(r.json()["updated"] == 1 and f"P {tag}" not in _links(sid), r.text)
    expect(client.post(url, headers=h, json={"samagri_item_ids": [ids[f"Q {tag}"]], "action": "explode"}).status_code == 400, "bad action")
    expect(client.post(url, headers=h, json={"samagri_item_ids": ["not-a-uuid"], "action": "remove"}).status_code == 400, "bad id")
    # Another puja's items are never touched.
    other = _service()
    expect(client.post(f"/api/v1/admin/services/{other}/samagri/bulk", headers=h,
                       json={"samagri_item_ids": [ids[f"Q {tag}"]], "action": "remove"}).json()["updated"] == 0, "cross-puja")
    expect(f"Q {tag}" in _links(sid), "cross-puja removal")


def check_needs_samagri_permission():
    sid = _service()
    h = _auth("customer")
    expect(client.post(f"/api/v1/admin/services/{sid}/samagri/bulk", headers=h,
                       json={"samagri_item_ids": [str(uuid.uuid4())], "action": "remove"}).status_code in (401, 403), "bulk open")
    expect(client.post(f"/api/v1/admin/services/{sid}/samagri/import", headers=h, json={"rows": [], "dry_run": True}).status_code in (401, 403), "import open")


def check_premium_includes_samagri_kit():
    from app.db import SessionLocal
    from app.pricing import compute_quote, pujari_dakshina_paise

    sid = _service()
    with engine.begin() as c:
        c.execute(text("""UPDATE services SET samagri_available = TRUE, samagri_price_paise = 80000,
                          standard_price_paise = 300000, premium_price_paise = 500000, main_puja_price_paise = NULL
                          WHERE id = CAST(:s AS uuid)"""), {"s": sid})
    db = SessionLocal()
    svc = dict(db.execute(text("SELECT * FROM services WHERE id = CAST(:s AS uuid)"), {"s": sid}).mappings().one())

    prem = compute_quote(db, service=svc, package_type="premium", include_samagri=False, include_alankaram=False, include_food=False)
    share = pujari_dakshina_paise(svc, prem["basePrice"] + prem["locationAdjustment"], "premium")
    expect(prem["samagriIncludedInPremium"] is True and prem["includeSamagri"] is True, prem)
    expect(prem["samagri"] == 0 and prem["componentsTotal"] == 0, f"customer charged for kit: {prem['samagri']}")
    # The pujari brings the kit as part of Premium: nobody repays him for it and B-Seva's share is unchanged.
    expect(prem["pujariReimbursement"] == 0 and "samagriPaidByBseva" not in prem, prem)
    expect(prem["platformFee"] == prem["basePrice"] + prem["locationAdjustment"] - share, prem)

    # Ticking the kit on Premium never charges twice.
    both = compute_quote(db, service=svc, package_type="premium", include_samagri=True, include_alankaram=False, include_food=False)
    expect(both["samagri"] == 0 and both["pujariReimbursement"] == 0 and both["totalAmount"] == prem["totalAmount"], both)

    # Standard still charges the kit when the customer adds it.
    std = compute_quote(db, service=svc, package_type="standard", include_samagri=True, include_alankaram=False, include_food=False)
    expect(std["samagriIncludedInPremium"] is False and std["samagri"] == 80000 and std["pujariReimbursement"] == 80000, std)
    std_share = pujari_dakshina_paise(svc, std["basePrice"] + std["locationAdjustment"], "standard")
    expect(std["platformFee"] == std["basePrice"] + std["locationAdjustment"] - std_share, "standard platform share changed")

    # No kit offered for this puja: Premium stays as before.
    svc_off = {**svc, "samagri_available": False}
    off = compute_quote(db, service=svc_off, package_type="premium", include_samagri=False, include_alankaram=False, include_food=False)
    expect(off["samagriIncludedInPremium"] is False and off["pujariReimbursement"] == 0 and off["samagri"] == 0, off)
    db.close()


def _completed_booking(sid: str, package: str, *, kit_paise: int, reimb_paise: int, samreq: bool) -> str:
    cust, pujari = _user("customer"), _user("pujari")
    bid = str(uuid.uuid4())
    with engine.begin() as c:
        c.execute(text("""INSERT INTO bookings (id, booking_number, customer_id, pujari_id, service_id, package_type, mode,
                            booking_date, start_time, end_time, status, payment_status, settlement_status, rating_status,
                            base_price_paise, total_paise, gst_amount_paise, samagri_charge_paise, pujari_reimbursement_paise,
                            samagri_requested, terms_accepted, gst_percent)
                          VALUES (CAST(:id AS uuid), :num, CAST(:c AS uuid), CAST(:p AS uuid), CAST(:s AS uuid), :pkg, 'in_person',
                            CURRENT_DATE, '10:00', '12:00', 'completed', 'paid', 'pending', 'not_applicable',
                            :base, :total, 0, :kit, :reimb, :samreq, TRUE, 18)"""),
                  {"id": bid, "num": f"BSV-KIT-{bid[:8]}", "c": str(cust["id"]), "p": str(pujari["id"]), "s": sid, "pkg": package,
                   "base": 300000 if package == "standard" else 500000, "total": 400000, "kit": kit_paise, "reimb": reimb_paise,
                   "samreq": samreq})
    from app.db import SessionLocal
    from app.routers.lifecycle import _run_completion_pipeline

    db = SessionLocal()
    b = dict(db.execute(text("SELECT * FROM bookings WHERE id = CAST(:id AS uuid)"), {"id": bid}).mappings().one())
    _run_completion_pipeline(db, b, bid, str(cust["id"]))
    db.commit()
    db.close()
    return bid


def check_settlement_shows_standard_kit_for_offline_repayment():
    from app.pricing import pujari_dakshina_paise

    sid = _service()
    with engine.begin() as c:
        c.execute(text("""UPDATE services SET samagri_available = TRUE, samagri_price_paise = 80000, standard_price_paise = 300000,
                          premium_price_paise = 500000, main_puja_price_paise = NULL WHERE id = CAST(:s AS uuid)"""), {"s": sid})
        svc = dict(c.execute(text("SELECT * FROM services WHERE id = CAST(:s AS uuid)"), {"s": sid}).mappings().one())

    def settlement(bid):
        with engine.connect() as c:
            return dict(c.execute(text("SELECT * FROM settlements WHERE booking_id = CAST(:b AS uuid)"), {"b": bid}).mappings().one())

    # Standard + kit the customer paid for: the settlement is the pujari's share; the kit is shown beside it.
    std = settlement(_completed_booking(sid, "standard", kit_paise=80000, reimb_paise=80000, samreq=True))
    share = pujari_dakshina_paise(svc, 300000, "standard")
    expect(std["settlement_amount_paise"] == share and std["samagri_kit_paise"] == 80000 and std["reimbursement_paise"] == 0, std)
    expect(std["platform_fee_paise"] == 300000 - share, std)
    # Premium: the kit is included and not repaid; nothing extra shown.
    prem = settlement(_completed_booking(sid, "premium", kit_paise=0, reimb_paise=0, samreq=True))
    pshare = pujari_dakshina_paise(svc, 500000, "premium")
    expect(prem["settlement_amount_paise"] == pshare and prem["samagri_kit_paise"] == 0, prem)
    # No kit: unchanged.
    none = settlement(_completed_booking(sid, "standard", kit_paise=0, reimb_paise=0, samreq=False))
    expect(none["settlement_amount_paise"] == share and none["samagri_kit_paise"] == 0, none)


if __name__ == "__main__":
    name = sys.argv[1]
    globals()[f"check_{name}"]()
    print(f"PASS {name}")
