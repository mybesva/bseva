"""Support tickets as chats against a real PostgreSQL database. Run one by name from
tests/test_support_chat_pg.py, each in its own process."""
from __future__ import annotations

import json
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
# Attachments go to the local file store in these checks, never to a configured cloud bucket.
import os  # noqa: E402
import tempfile  # noqa: E402

from app import storage as _storage  # noqa: E402
from app.config import settings as _settings  # noqa: E402

os.environ.pop("S3_BUCKET", None)
_settings.supabase_url = ""
_storage.DOC_ROOT = Path(tempfile.mkdtemp(prefix="bseva-chat-files-"))
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


def expect(cond, msg):
    if not cond:
        raise AssertionError(msg)


def _user(role: str, *, perms: tuple[str, ...] = (), name: str | None = None) -> dict:
    uid = str(uuid.uuid4())
    with engine.begin() as c:
        c.execute(
            text("""INSERT INTO users (id, name, email, phone, role, password_hash, account_state)
                    VALUES (CAST(:id AS uuid), :n, :e, :ph, :r, :pw, 'active')"""),
            {"id": uid, "n": name or f"Chat {role} {uid[:4]}", "e": f"chat-{uid[:8]}@example.com",
             "ph": f"+9190{uid.replace('-', '')[:8].translate(str.maketrans('abcdef', '123456'))}", "r": role, "pw": hash_password("Chat@Check123")},
        )
        for p in perms:
            c.execute(text("INSERT INTO admin_permissions (user_id, permission) VALUES (CAST(:u AS uuid), :p)"), {"u": uid, "p": p})
        return dict(c.execute(text("SELECT * FROM users WHERE id = CAST(:id AS uuid)"), {"id": uid}).mappings().one())


def _h(u: dict) -> dict:
    return {"Authorization": f"Bearer {create_access_token(str(u['id']), u['role'], u['password_hash'], mfa=True)}"}


def _sql(q: str, **kw):
    with engine.begin() as c:
        return c.execute(text(q), kw)


def _one(q: str, **kw) -> dict:
    with engine.connect() as c:
        return dict(c.execute(text(q), kw).mappings().one())


def _notes(user_id) -> list[dict]:
    with engine.connect() as c:
        return [dict(r) for r in c.execute(text(
            "SELECT title, body, category, link FROM notifications WHERE user_id = CAST(:u AS uuid) ORDER BY created_at"),
            {"u": str(user_id)}).mappings()]


def _team():
    """A Super Admin, a support admin and an admin without support permission."""
    return _user("super_admin", name="Chat Super"), _user("admin", perms=("manage_support",), name="Chat Agent"), _user("admin", perms=("view_bookings",), name="No Support")


def _start(customer: dict, message: str = "Is the pujari bringing the kalash or should I arrange it?", **extra) -> dict:
    r = client.post("/api/v1/support/tickets", headers=_h(customer), json={"category": "booking", "description": message, **extra})
    expect(r.status_code == 200, f"start chat {r.status_code} {r.text[:300]}")
    return r.json()


def _get(u: dict, tid: str) -> dict:
    r = client.get(f"/api/v1/support/tickets/{tid}", headers=_h(u))
    expect(r.status_code == 200, f"get {r.status_code} {r.text[:300]}")
    return r.json()


def _say(u: dict, tid: str, body: str, kind: str | None = None):
    return client.post(f"/api/v1/support/tickets/{tid}/messages", headers=_h(u), json={"body": body, **({"kind": kind} if kind else {})})


def _list(u: dict, **params) -> dict:
    r = client.get("/api/v1/support/tickets", headers=_h(u), params=params)
    expect(r.status_code == 200, f"list {r.status_code} {r.text[:300]}")
    return r.json()


def check_customer_starts_chat_and_support_team_is_told():
    sup, agent, other = _team()
    cust = _user("customer", name="Sam Chat")
    t = _start(cust)
    row = _one("SELECT subject, status, reporter_last_read_at, team_last_read_at FROM support_tickets WHERE id = CAST(:i AS uuid)", i=t["id"])
    expect(row["subject"].startswith("Is the pujari bringing") and row["status"] == "open", row)
    expect(row["reporter_last_read_at"] is not None and row["team_last_read_at"] is None, row)
    for who in (sup, agent):
        n = [x for x in _notes(who["id"]) if t["ticket_number"] in x["body"]]
        expect(n and n[-1]["link"] == f"/admin/support/{t['id']}" and n[-1]["category"] == "support", f"team not told {who['name']} {n}")
    expect(not [x for x in _notes(other["id"]) if t["ticket_number"] in x["body"]], "admin without support permission was told")
    # Too-short first message is refused (the chat needs something to work on).
    bad = client.post("/api/v1/support/tickets", headers=_h(cust), json={"category": "booking", "description": "hi"})
    expect(bad.status_code == 422, f"short message {bad.status_code}")


def check_reply_note_visibility_names_and_unread():
    sup, agent, _ = _team()
    cust = _user("customer", name="Sam Chat")
    t = _start(cust)
    tid = t["id"]
    # Team side: unread until an agent opens it.
    row = next(i for i in _list(agent, sort="last_activity_at")["items"] if i["id"] == tid)
    expect(row["unread_count"] == 1 and row["last_message"]["author_kind"] == "reporter", row)
    _get(agent, tid)
    row = next(i for i in _list(agent)["items"] if i["id"] == tid)
    expect(row["unread_count"] == 0, f"still unread after opening {row['unread_count']}")
    expect(_say(agent, tid, "Namaste Sam ji, the kalash is on your list.").status_code == 200, "reply")
    expect(_say(agent, tid, "Called, no answer.", "internal_note").status_code == 200, "note")
    note = [x for x in _notes(cust["id"]) if x["category"] == "support"]
    expect(note and note[-1]["link"] == f"/customer/support/{tid}" and "kalash" in note[-1]["body"], f"customer not told {note}")
    expect(not any("no answer" in x["body"] for x in note), "internal note was sent to the customer")
    # Customer side: one unread reply from "B-Seva Support", never the note or the agent's own name.
    mine = next(i for i in _list(cust)["items"] if i["id"] == tid)
    expect(mine["unread_count"] == 1 and mine["last_message"]["author_kind"] == "agent", mine)
    expect("assigned_admin_id" not in mine and "assigned_agent_name" not in mine, "assignment leaked to customer")
    got = _get(cust, tid)
    bodies = [e["body"] for e in got["events"]]
    expect(not any("no answer" in (b or "") for b in bodies), "internal note visible to customer")
    reply = next(e for e in got["events"] if e["event_type"] == "admin_reply")
    expect(reply["author"] == {"kind": "agent", "name": "B-Seva Support"} and reply["actor_name"] == "B-Seva Support", reply)
    expect(next(i for i in _list(cust)["items"] if i["id"] == tid)["unread_count"] == 0, "customer unread after opening")
    # Admin sees the real agent name and the note; status moved to In progress on the first reply.
    adm = _get(sup, tid)
    expect(adm["status"] == "in_progress" and any(e["event_type"] == "internal_note" for e in adm["events"]), adm["status"])
    expect(next(e for e in adm["events"] if e["event_type"] == "admin_reply")["author"]["name"] == "Chat Agent", "agent name")
    # Someone else's chat is off limits.
    stranger = _user("customer")
    expect(client.get(f"/api/v1/support/tickets/{tid}", headers=_h(stranger)).status_code == 403, "stranger read chat")
    expect(_say(stranger, tid, "Let me in please").status_code == 403, "stranger wrote in chat")


def check_assign_only_to_support_admins_and_tell_them():
    sup, agent, other = _team()
    cust = _user("customer")
    tid = _start(cust)["id"]
    bad = client.patch(f"/api/v1/support/tickets/{tid}", headers=_h(sup), json={"assigned_admin_id": str(other["id"])})
    expect(bad.status_code == 400 and "support" in bad.text, f"assigned to non-support admin {bad.status_code}")
    bad2 = client.patch(f"/api/v1/support/tickets/{tid}", headers=_h(sup), json={"assigned_admin_id": str(cust["id"])})
    expect(bad2.status_code == 400, "assigned to a customer")
    ok = client.patch(f"/api/v1/support/tickets/{tid}", headers=_h(sup), json={"assigned_admin_id": str(agent["id"])})
    expect(ok.status_code == 200 and ok.json()["assigned_admin_id"] == str(agent["id"]), ok.text[:200])
    n = [x for x in _notes(agent["id"]) if "assigned to you" in x["title"]]
    expect(n and n[-1]["link"] == f"/admin/support/{tid}" and "Chat Super" in n[-1]["body"], f"assignee not told {n}")
    seen = _get(cust, tid)["events"]
    expect(any(e["event_type"] == "chat_notice" and "joined" in e["body"] for e in seen), "customer not shown agent joined")
    expect(not any(e["event_type"] == "agent_assigned" for e in seen), "assignment event leaked")
    # Inbox "Mine" for the agent; a new customer message now goes to the agent only.
    expect(any(i["id"] == tid for i in _list(agent, mine="true")["items"]), "mine filter")
    expect(_list(agent)["inbox"]["mine"] >= 1, "mine count")
    before_sup = len(_notes(sup["id"]))
    expect(_say(cust, tid, "Any update on this please?").status_code == 200, "customer reply")
    expect(len(_notes(sup["id"])) == before_sup, "unassigned team told although an agent owns it")
    expect(any("replied" in x["title"] for x in _notes(agent["id"])), "agent not told of reply")


def check_escalate_to_super_admin_locks_and_hands_back():
    sup, agent, _ = _team()
    sup2 = _user("super_admin", name="Chat Super Two")
    cust = _user("customer")
    tid = _start(cust)["id"]
    client.patch(f"/api/v1/support/tickets/{tid}", headers=_h(sup), json={"assigned_admin_id": str(agent["id"])})
    r = client.post(f"/api/v1/support/tickets/{tid}/escalate", headers=_h(agent),
                    json={"escalated_to": "super_admin", "reason": "Customer wants a refund beyond policy"})
    expect(r.status_code == 200 and r.json()["status"] == "escalated" and r.json()["escalated_to_label"] == "Super Admin", r.text[:200])
    for s in (sup, sup2):
        n = [x for x in _notes(s["id"]) if "Escalated to you" in x["title"]]
        expect(n and "beyond policy" in n[-1]["body"] and n[-1]["link"] == f"/admin/support/{tid}", f"super admin not told {n}")
    seen = _get(cust, tid)
    expect(any(e["event_type"] == "chat_notice" and "senior team member" in e["body"] for e in seen["events"]), "customer notice")
    expect(not any("beyond policy" in (e["body"] or "") for e in seen["events"]), "escalation reason leaked")
    # The admin can no longer change it, but can still add notes and reply.
    for body in ({"status": "in_progress"}, {"priority": "low"}, {"unassign": True}):
        lock = client.patch(f"/api/v1/support/tickets/{tid}", headers=_h(agent), json=body)
        expect(lock.status_code == 403 and "Super Admin" in lock.text, f"admin changed escalated ticket {body} {lock.status_code}")
    res = client.post(f"/api/v1/support/tickets/{tid}/resolve", headers=_h(agent),
                      json={"resolution_type": "other", "resolution_details": "closing it myself"})
    expect(res.status_code == 403, f"admin resolved escalated ticket {res.status_code}")
    expect(_say(agent, tid, "Adding context for the Super Admin", "internal_note").status_code == 200, "note while escalated")
    # A customer message on an escalated ticket goes to the Super Admins.
    _say(cust, tid, "Please help, it has been two days")
    expect(any("replied" in x["title"] for x in _notes(sup2["id"])), "super admin not told of customer reply")
    # Escalated-to-me: Super Admins only.
    expect(any(i["id"] == tid for i in _list(sup, escalated_to_me="true")["items"]), "escalated_to_me for super admin")
    expect(_list(agent, escalated_to_me="true")["items"] == [], "escalated_to_me for admin")
    expect(_list(sup)["inbox"]["escalated_to_me"] >= 1 and _list(agent)["inbox"]["escalated_to_me"] == 0, "inbox counts")
    # Super Admin hands it back to the agent.
    back = client.patch(f"/api/v1/support/tickets/{tid}", headers=_h(sup), json={"status": "in_progress", "assigned_admin_id": str(agent["id"])})
    expect(back.status_code == 200 and back.json()["status"] == "in_progress", back.text[:200])
    expect(client.patch(f"/api/v1/support/tickets/{tid}", headers=_h(agent), json={"priority": "low"}).status_code == 200, "agent after hand back")


def check_attachments_access_and_limits():
    sup, agent, _ = _team()
    cust = _user("customer")
    tid = _start(cust)["id"]
    up = client.post(f"/api/v1/support/tickets/{tid}/attachments", headers=_h(cust),
                     files={"file": ("receipt photo.png", PNG, "image/png")}, data={"caption": "My payment receipt"})
    expect(up.status_code == 200, f"customer upload {up.status_code} {up.text[:200]}")
    note = client.post(f"/api/v1/support/tickets/{tid}/attachments", headers=_h(agent),
                       files={"file": ("call-log.pdf", b"%PDF-1.4 test", "application/pdf")}, data={"internal": "true"})
    expect(note.status_code == 200, f"internal upload {note.status_code}")
    seen = _get(cust, tid)["events"]
    att = [e for e in seen if e.get("message_kind") == "attachment"]
    expect(len(att) == 1 and att[0]["attachment"]["name"] == "receipt photo.png" and att[0]["body"] == "My payment receipt", att)
    url = "/api/v1" + att[0]["attachment"]["url"]
    got = client.get(url, headers=_h(cust))
    expect(got.status_code == 200 and got.content == PNG, f"customer download {got.status_code}")
    expect(client.get(url, headers=_h(_user("customer"))).status_code == 403, "stranger downloaded")
    expect(client.get(url).status_code in (401, 403), "anonymous downloaded")
    internal_url = f"/api/v1/support/tickets/{tid}/attachments/{note.json()['id']}"
    expect(client.get(internal_url, headers=_h(cust)).status_code == 404, "customer downloaded internal file")
    expect(client.get(internal_url, headers=_h(sup)).status_code == 200, "admin download internal")
    expect(any(e.get("message_kind") == "attachment" and e["event_type"] == "internal_note" for e in _get(sup, tid)["events"]), "admin sees internal file")
    bad = client.post(f"/api/v1/support/tickets/{tid}/attachments", headers=_h(cust), files={"file": ("run.exe", b"MZ", "application/octet-stream")})
    expect(bad.status_code == 400 and "photo" in bad.text, f"exe accepted {bad.status_code}")
    big = client.post(f"/api/v1/support/tickets/{tid}/attachments", headers=_h(cust), files={"file": ("big.png", b"0" * (8 * 1024 * 1024 + 1), "image/png")})
    expect(big.status_code == 400 and "8 MB" in big.text, f"big file accepted {big.status_code}")
    # The customer can't mark their own upload internal.
    sneaky = client.post(f"/api/v1/support/tickets/{tid}/attachments", headers=_h(cust), files={"file": ("a.png", PNG, "image/png")}, data={"internal": "true"})
    expect(sneaky.status_code == 200, "customer upload with internal flag")
    expect(_one("SELECT visibility FROM support_ticket_messages WHERE id = CAST(:i AS uuid)", i=sneaky.json()["id"])["visibility"] == "public", "customer made an internal file")


def check_resolved_chat_reopens_by_reply_for_seven_days():
    sup, agent, _ = _team()
    cust = _user("customer")
    tid = _start(cust)["id"]
    r = client.post(f"/api/v1/support/tickets/{tid}/resolve", headers=_h(agent),
                    json={"resolution_type": "information_provided", "resolution_details": "Kalash is on the customer's list."})
    expect(r.status_code == 200 and r.json()["status"] == "resolved", r.text[:200])
    told = [x for x in _notes(cust["id"]) if "resolved" in x["title"]]
    expect(told and told[-1]["link"] == f"/customer/support/{tid}", told)
    mine = _get(cust, tid)
    expect(mine["can_reply"] is True and mine["reopen_until"], mine.get("reopen_until"))
    expect(_say(cust, tid, "Actually one more question about the kit").status_code == 200, "reply on resolved")
    expect(_one("SELECT status FROM support_tickets WHERE id = CAST(:i AS uuid)", i=tid)["status"] == "open", "not reopened")
    client.post(f"/api/v1/support/tickets/{tid}/resolve", headers=_h(agent),
                json={"resolution_type": "information_provided", "resolution_details": "Answered the kit question."})
    _sql("UPDATE support_tickets SET resolved_at = NOW() - INTERVAL '8 days' WHERE id = CAST(:i AS uuid)", i=tid)
    expect(_get(cust, tid)["can_reply"] is False, "can_reply after 7 days")
    late = _say(cust, tid, "Hello again after a long time")
    expect(late.status_code == 400 and "new ticket" in late.text, f"late reply {late.status_code} {late.text[:150]}")
    _sql("UPDATE support_tickets SET status = 'closed' WHERE id = CAST(:i AS uuid)", i=tid)
    closed = _say(cust, tid, "Is anyone there?")
    expect(closed.status_code == 400 and "closed" in closed.text, "reply on closed")
    expect(_say(agent, tid, "Admins may still write here").status_code == 200, "admin on closed")


def check_pujari_chat_links_settlement_and_pujari_paths():
    sup, agent, _ = _team()
    pujari, cust = _user("pujari", name="Pandit Chat"), _user("customer")
    with engine.begin() as c:
        sid = c.execute(text("SELECT id::text FROM services ORDER BY name LIMIT 1")).scalar_one()
        bid = str(uuid.uuid4())
        c.execute(text("""INSERT INTO bookings (id, booking_number, customer_id, pujari_id, service_id, package_type, mode,
                            booking_date, start_time, end_time, status, payment_status, settlement_status, rating_status,
                            base_price_paise, total_paise, gst_amount_paise, gst_percent, terms_accepted)
                          VALUES (CAST(:id AS uuid), :n, CAST(:c AS uuid), CAST(:p AS uuid), CAST(:s AS uuid), 'standard', 'in_person',
                            CURRENT_DATE - 3, '10:00', '12:00', 'completed', 'paid', 'settled', 'not_applicable', 10000, 11800, 1800, 18, TRUE)"""),
                  {"id": bid, "n": f"BSV-CHAT-{bid[:6]}", "c": str(cust["id"]), "p": str(pujari["id"]), "s": sid})
        c.execute(text("""INSERT INTO settlements (booking_id, pujari_id, customer_payment_paise, base_puja_paise, platform_fee_paise,
                            pujari_payable_paise, settlement_amount_paise, due_date, status, payment_method, payment_reference, paid_offline_on, samagri_kit_paise)
                          VALUES (CAST(:b AS uuid), CAST(:p AS uuid), 11800, 10000, 3000, 7000, 7000, CURRENT_DATE, 'settled', 'neft', 'SBIN526348123456', CURRENT_DATE, 0)"""),
                  {"b": bid, "p": str(pujari["id"])})
    t = _start(pujari, "Settlement for my completed puja is not received yet", related_booking_id=bid)
    mine = _get(pujari, t["id"])
    setl = mine["booking"]["settlement"]
    expect(setl and setl["status"] == "settled" and setl["payment_reference"] == "SBIN526348123456" and setl["settlement_amount_paise"] == 7000, setl)
    _say(agent, t["id"], "Paid today by NEFT.")
    told = [x for x in _notes(pujari["id"]) if x["category"] == "support"]
    expect(told and told[-1]["link"] == f"/pujari/support/{t['id']}", told)
    # A customer's chat never carries settlement details.
    ct = _start(cust, "Question about my completed puja booking", related_booking_id=bid)
    expect("settlement" not in (_get(cust, ct["id"])["booking"] or {}) or _get(cust, ct["id"])["booking"].get("settlement") is None, "settlement shown to customer")


def check_assistant_messages_render_without_app_changes():
    sup, agent, _ = _team()
    cust = _user("customer")
    tid = _start(cust)["id"]
    # What an AI assistant would post later: a bot reply with tap-to-reply buttons and a card.
    _sql("""INSERT INTO support_ticket_messages (id, ticket_id, author_id, body, visibility, event_type, actor_role, meta)
            VALUES (CAST(:id AS uuid), CAST(:t AS uuid), NULL, 'You can add the kit from your booking page.', 'public', 'bot_reply', 'bot',
                    CAST(:m AS jsonb))""",
         id=str(uuid.uuid4()), t=tid, m=json.dumps({"quick_replies": ["Yes, add the kit", "Talk to a person"],
                                                     "card": {"title": "Samagri kit", "subtitle": "₹1,000 · 32 items", "link": "/customer/bookings"}}))
    got = _get(cust, tid)["events"]
    bot = next(e for e in got if e["event_type"] == "bot_reply")
    expect(bot["author"] == {"kind": "bot", "name": "B-Seva Assistant"}, bot["author"])
    expect(bot["quick_replies"] == ["Yes, add the kit", "Talk to a person"] and bot["card"]["title"] == "Samagri kit", bot)
    expect(next(i for i in _list(cust)["items"] if i["id"] == tid)["last_message"]["author_kind"] == "bot", "bot last message")
    # Tapping a button is an ordinary customer message.
    expect(_say(cust, tid, "Talk to a person").status_code == 200, "quick reply tap")


def check_meta_lists_support_agents_and_quick_replies():
    sup, agent, other = _team()
    m = client.get("/api/v1/support/tickets/meta", headers=_h(agent)).json()
    ids = {a["id"] for a in m["agents"]}
    expect(str(agent["id"]) in ids and str(sup["id"]) in ids and str(other["id"]) not in ids, "agents list")
    expect(any(t["id"] == "super_admin" for t in m["escalation_teams"]), "super admin escalation team")
    expect(len(m["quick_replies"]) >= 4 and m["me"]["id"] == str(agent["id"]) and m["me"]["is_super_admin"] is False, m["me"])
    expect(client.get("/api/v1/support/tickets/meta", headers=_h(other)).status_code == 403, "meta without permission")


if __name__ == "__main__":
    name = sys.argv[1]
    globals()[f"check_{name}"]()
    print(f"PASS {name}")
