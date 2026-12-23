"""Support ticket management APIs."""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app import rate_limit
from app.audit import write_audit
from app.booking_visibility import area_only, pujari_details_open
from app.db import get_db
from app.deps import current_user
from app.domain import row_dict
from app.rbac import ensure_admin_permission, has_permission, is_admin_like, is_super_admin, require_permission
from app.support_domain import (
    REOPEN_BY_REPLY_DAYS,
    URGENT_AFTER_START_HOURS,
    URGENT_BEFORE_START_HOURS,
    author_kind,
    CATEGORIES,
    CATEGORY_DEFAULT_PRIORITY,
    CATEGORY_LABELS,
    CONTACT_SOURCES,
    ESCALATION_LABELS,
    ESCALATION_TEAMS,
    MESSAGE_KINDS,
    OUTCOMES,
    PRIORITIES,
    REPORTER_TYPES,
    RESOLUTION_LABELS,
    RESOLUTION_TYPES,
    SLA_HOURS,
    STATUS_LABELS,
    TICKET_STATUSES,
    can_reopen,
    decorate_ticket,
    default_priority_for,
    empty_counts,
    event_is_public,
    normalize_category,
    normalize_contact_source,
    normalize_priority,
    normalize_reporter_type,
    parse_status,
    reporter_type_from_role,
    sanitize_ticket_for_user,
    sla_hours_for,
    sql_order,
    ticket_list_filters,
)

router = APIRouter(prefix="/support", tags=["support-tickets"])

_TICKET_SELECT = """
SELECT
  t.*,
  u.name AS reporter_name,
  u.public_id AS reporter_public_id,
  u.phone AS reporter_phone,
  u.email AS reporter_email,
  u.preferred_language AS reporter_language,
  u.role AS reporter_user_role,
  u.created_at AS reporter_since,
  a.name AS assigned_agent_name,
  ab.name AS assigned_by_name,
  b.booking_number,
  b.booking_date,
  b.start_time,
  b.location_label AS booking_location,
  b.address AS booking_address,
  b.customer_id AS booking_customer_id,
  b.pujari_id AS booking_pujari_id,
  s.name AS service_name,
  cu.name AS booking_customer_name,
  pu.name AS booking_pujari_name
FROM support_tickets t
LEFT JOIN users u ON u.id = t.user_id
LEFT JOIN users a ON a.id = t.assigned_admin_id
LEFT JOIN users ab ON ab.id = t.assigned_by
LEFT JOIN bookings b ON b.id = t.related_booking_id
LEFT JOIN services s ON s.id = b.service_id
LEFT JOIN users cu ON cu.id = b.customer_id
LEFT JOIN users pu ON pu.id = b.pujari_id
"""


class TicketCreateIn(BaseModel):
    category: str = "other"
    # Reporters start a chat with a topic and a first message; the subject is made from them when left out.
    subject: str | None = Field(default=None, max_length=200)
    description: str = Field(min_length=10, max_length=5000)
    related_booking_id: str | None = None
    related_settlement_id: str | None = None
    related_payment_id: str | None = None
    priority: str | None = None
    user_id: str | None = None
    reporter_type: str | None = None
    contact_source: str | None = None
    expected_resolution: str | None = Field(default=None, max_length=2000)
    additional_info: str | None = Field(default=None, max_length=5000)
    assigned_admin_id: str | None = None
    sla_hours: int | None = None
    conversation_id: str | None = None
    guest_name: str | None = Field(default=None, max_length=200)
    guest_phone: str | None = Field(default=None, max_length=30)
    guest_email: str | None = Field(default=None, max_length=200)
    temple_id: str | None = None


class TicketPatchIn(BaseModel):
    status: str | None = None
    priority: str | None = None
    category: str | None = None
    assigned_admin_id: str | None = None
    unassign: bool = False
    related_booking_id: str | None = None
    sla_hours: int | None = None
    expected_resolution: str | None = None
    additional_info: str | None = None


class TicketMessageIn(BaseModel):
    body: str = Field(min_length=1, max_length=5000)
    kind: str = "reply"


class EscalateIn(BaseModel):
    escalated_to: str
    reason: str = Field(min_length=5, max_length=2000)
    required_action: str | None = Field(default=None, max_length=2000)


class ResolveIn(BaseModel):
    resolution_type: str
    resolution_details: str = Field(min_length=5, max_length=5000)
    outcome: str | None = None


class FeedbackIn(BaseModel):
    rating: int | None = Field(default=None, ge=1, le=5)
    feedback: str | None = Field(default=None, max_length=2000)
    resolved: str | None = None


class LinkConversationIn(BaseModel):
    ticket_id: str | None = None
    subject: str | None = None
    category: str | None = None
    priority: str | None = None


def _admin(user: dict) -> bool:
    return is_admin_like(user)


def _uuid(val: str | None) -> str | None:
    v = (val or "").strip()
    return v or None


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _load_ticket(db: Session, ticket_id: str) -> dict | None:
    row = db.execute(
        text(_TICKET_SELECT + " WHERE t.id = CAST(:id AS uuid)"),
        {"id": ticket_id},
    ).mappings().first()
    return dict(row) if row else None


def _assert_access(ticket: dict, user: dict, *, staff: bool = False) -> None:
    if _admin(user):
        return
    if staff:
        raise HTTPException(403, "Not allowed")
    if not ticket.get("user_id") or str(ticket["user_id"]) != str(user["id"]):
        raise HTTPException(403, "Not allowed")


def _add_event(
    db: Session,
    *,
    ticket_id: str,
    actor: dict | None,
    event_type: str,
    body: str | None = None,
    visibility: str = "public",
    previous: str | None = None,
    new: str | None = None,
    meta: dict | None = None,
) -> str:
    eid = str(uuid4())
    role = None
    aid = None
    if actor:
        aid = str(actor["id"])
        role = actor.get("role")
        if _admin(actor) and event_type in ("admin_reply", "internal_note", "call_note", "agent_assigned"):
            role = "agent"
    db.execute(
        text(
            """
            INSERT INTO support_ticket_messages (
              id, ticket_id, author_id, body, visibility, event_type,
              previous_value, new_value, meta, actor_role
            ) VALUES (
              CAST(:id AS uuid), CAST(:tid AS uuid), CAST(:aid AS uuid), :body, :vis, :et,
              :prev, :new, CAST(:meta AS jsonb), :role
            )
            """
        ),
        {
            "id": eid,
            "tid": ticket_id,
            "aid": aid,
            "body": body or "",
            "vis": visibility,
            "et": event_type,
            "prev": previous,
            "new": new,
            "meta": json.dumps(meta or {}),
            "role": role,
        },
    )
    db.execute(
        text(
            """
            UPDATE support_tickets
            SET last_activity_at = NOW(), updated_at = NOW()
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"id": ticket_id},
    )
    return eid


def _events(db: Session, ticket_id: str, *, include_internal: bool) -> list[dict]:
    rows = db.execute(
        text(
            """
            SELECT m.*, u.name AS actor_name
            FROM support_ticket_messages m
            LEFT JOIN users u ON u.id = m.author_id
            WHERE m.ticket_id = CAST(:id AS uuid)
            ORDER BY m.created_at ASC
            """
        ),
        {"id": ticket_id},
    ).mappings().all()
    out = []
    for r in rows:
        d = row_dict(r)
        vis = d.get("visibility") or ("internal" if d.get("event_type") in ("internal_note", "call_note") else "public")
        et = d.get("event_type") or "message"
        if et == "message":
            et = "user_message"
            d["event_type"] = et
        if not include_internal and not event_is_public(str(et), vis):
            continue
        out.append(_chat_fields(d, ticket_id))
    return out


def _chat_fields(d: dict, ticket_id: str) -> dict:
    """What the chat screens draw for one message: who wrote it and what kind of message it is."""
    meta = d.get("meta") if isinstance(d.get("meta"), dict) else {}
    kind = author_kind(d.get("event_type"), d.get("actor_role"))
    d["author"] = {"kind": kind, "name": d.get("actor_name") or ("B-Seva Assistant" if kind == "bot" else "B-Seva")}
    if d.get("attachment_path"):
        d["message_kind"] = "attachment"
        d["attachment"] = {
            "name": d.get("attachment_name") or "file",
            "type": d.get("attachment_type") or "application/octet-stream",
            "size": d.get("attachment_size"),
            "url": f"/support/tickets/{ticket_id}/attachments/{d['id']}",
        }
    else:
        d["attachment"] = None
    d["card"] = meta.get("card") if isinstance(meta.get("card"), dict) else None
    qr = meta.get("quick_replies")
    d["quick_replies"] = [str(x)[:60] for x in qr][:6] if isinstance(qr, list) else None
    d["message_kind"] = d.get("message_kind") or ("card" if d["card"] else "quick_replies" if d["quick_replies"] else d.get("message_kind") or "text")
    d.pop("attachment_path", None)
    return d


def _booking_snapshot(db: Session, booking_id: str | None) -> dict | None:
    if not booking_id:
        return None
    row = db.execute(
        text(
            """
            SELECT b.id, b.booking_number, b.booking_date, b.start_time, b.end_time, b.mode,
                   b.location_label, b.address, b.status AS booking_status, b.customer_id, b.pujari_id,
                   s.name AS service_name, cu.name AS customer_name, cu.public_id AS customer_public_id,
                   pu.name AS pujari_name, pu.public_id AS pujari_public_id
            FROM bookings b
            JOIN services s ON s.id = b.service_id
            JOIN users cu ON cu.id = b.customer_id
            LEFT JOIN users pu ON pu.id = b.pujari_id
            WHERE b.id = CAST(:id AS uuid)
            """
        ),
        {"id": booking_id},
    ).mappings().first()
    return row_dict(row) if row else None


def _assert_booking_link(db: Session, booking_id: str, user: dict, reporter_user_id: str | None) -> dict:
    snap = _booking_snapshot(db, booking_id)
    if not snap:
        raise HTTPException(400, "Related booking not found")
    if _admin(user):
        return snap
    uid = str(user["id"])
    if str(snap.get("customer_id")) == uid or (snap.get("pujari_id") and str(snap["pujari_id"]) == uid):
        return snap
    raise HTTPException(403, "Booking does not belong to this account")


# Messages that count as "new" for each side, and those shown as the last message in a chat list.
_NEW_FOR_REPORTER = ("admin_reply", "bot_reply", "resolution_added")
_NEW_FOR_TEAM = ("user_message", "ticket_created")
_CHAT_TYPES = ("user_message", "ticket_created", "admin_created_ticket", "admin_reply", "bot_reply", "resolution_added")


def _chat_summaries(db: Session, ids: list[str], *, team: bool) -> dict[str, dict]:
    """Unread count and last message per ticket, for one side of the chat."""
    if not ids:
        return {}
    read_col = "team_last_read_at" if team else "reporter_last_read_at"
    rows = db.execute(
        text(
            f"""
            SELECT t.id::text AS id,
              (SELECT COUNT(*) FROM support_ticket_messages m
                WHERE m.ticket_id = t.id AND m.event_type = ANY(:new_types)
                  AND m.created_at > COALESCE(t.{read_col}, 'epoch'::timestamptz)) AS unread,
              lm.body, lm.event_type, lm.created_at, lm.attachment_name, lm.actor_role
            FROM support_tickets t
            LEFT JOIN LATERAL (
              SELECT body, event_type, created_at, attachment_name, actor_role FROM support_ticket_messages m
              WHERE m.ticket_id = t.id AND m.event_type = ANY(:chat_types) AND COALESCE(m.visibility, 'public') = 'public'
              ORDER BY m.created_at DESC LIMIT 1
            ) lm ON TRUE
            WHERE t.id = ANY(CAST(:ids AS uuid[]))
            """
        ),
        {"ids": ids, "new_types": list(_NEW_FOR_TEAM if team else _NEW_FOR_REPORTER), "chat_types": list(_CHAT_TYPES)},
    ).mappings().all()
    out = {}
    for r in rows:
        kind = author_kind(r["event_type"], r["actor_role"]) if r["event_type"] else None
        body = (r["body"] or "").strip() or (f"📎 {r['attachment_name']}" if r["attachment_name"] else "")
        out[r["id"]] = {
            "unread_count": int(r["unread"] or 0),
            "last_message": {"body": body[:160], "author_kind": kind, "created_at": r["created_at"]} if r["event_type"] else None,
        }
    return out


def _reply_window(d: dict) -> tuple[bool, object]:
    """Whether the reporter may still write in this chat, and until when a resolved one can be reopened by a reply."""
    status = str(d.get("status") or "open")
    if status == "closed":
        return False, None
    if status == "resolved":
        resolved = d.get("resolved_at") or d.get("updated_at")
        if isinstance(resolved, str):
            try:
                resolved = datetime.fromisoformat(resolved.replace("Z", "+00:00"))
            except ValueError:
                resolved = None
        if isinstance(resolved, datetime):
            until = (resolved if resolved.tzinfo else resolved.replace(tzinfo=timezone.utc)) + timedelta(days=REOPEN_BY_REPLY_DAYS)
            return _now() <= until, until
        return True, None
    return True, None


def _settlement_for_booking(db: Session, booking_id: str | None) -> dict | None:
    if not booking_id:
        return None
    row = db.execute(
        text(
            """
            SELECT status, settlement_amount_paise, samagri_kit_paise, payment_method, payment_reference,
                   paid_offline_on, settled_at, due_date
            FROM settlements WHERE booking_id = CAST(:b AS uuid)
            """
        ),
        {"b": booking_id},
    ).mappings().first()
    return row_dict(row) if row else None


def _serialize(db: Session, ticket: dict, user: dict) -> dict:
    d = decorate_ticket(row_dict(ticket))
    tid = str(d["id"])
    d["events"] = _events(db, tid, include_internal=_admin(user))
    d["booking"] = _booking_snapshot(db, d.get("related_booking_id"))
    # A pujari's chat about a booking shows that booking's settlement (amount, how it was paid).
    if d["booking"] and str(d.get("user_role") or "") in ("pujari", "head_pujari"):
        d["booking"]["settlement"] = _settlement_for_booking(db, d.get("related_booking_id"))
    d.update(_chat_summaries(db, [tid], team=_admin(user)).get(tid, {"unread_count": 0, "last_message": None}))
    can_reply, until = _reply_window(d)
    d["can_reply"] = can_reply
    d["reopen_until"] = until
    if _admin(user):
        return d
    b = d["booking"]
    if b and user.get("role") in ("pujari", "head_pujari") and not pujari_details_open(db, b):
        # Before the details open, the chat shows the pujari the area only, like the booking page.
        b["location_label"], b["address"] = area_only(b.get("location_label") or b.get("address")), None
    return sanitize_ticket_for_user(d)


def _mark_read(db: Session, ticket: dict, user: dict) -> None:
    col = "team_last_read_at" if _admin(user) else "reporter_last_read_at"
    if not _admin(user) and str(ticket.get("user_id") or "") != str(user["id"]):
        return
    db.execute(text(f"UPDATE support_tickets SET {col} = NOW() WHERE id = CAST(:id AS uuid)"), {"id": str(ticket["id"])})


def _reporter_link(ticket: dict) -> str:
    role = str(ticket.get("user_role") or ticket.get("reporter_user_role") or "customer")
    base = "/pujari/support" if role in ("pujari", "head_pujari") else "/customer/support"
    return f"{base}/{ticket['id']}"


def _support_team(db: Session) -> list[dict]:
    rows = db.execute(
        text(
            """
            SELECT id, name, email, role FROM users
            WHERE role IN ('admin', 'super_admin') AND COALESCE(blocked, FALSE) = FALSE
            ORDER BY CASE WHEN role = 'super_admin' THEN 1 ELSE 0 END, name
            """
        )
    ).mappings().all()
    return [row_dict(r) for r in rows if has_permission(db, dict(r), "manage_support")]


def _notify_admin(db: Session, admin_id: str, title: str, body: str, ticket_id: str) -> None:
    try:
        from app.routers.notifications import create_notification

        create_notification(db, user_id=str(admin_id), title=title, body=body, category="support",
                            link=f"/admin/support/{ticket_id}", extra_data={"ticket_id": ticket_id})
    except Exception:
        pass


def _notify_team(db: Session, ticket: dict, title: str, body: str, *, skip: str | None = None) -> int:
    """New message from the reporter: the assigned agent; Super Admins for a ticket escalated to them;
    otherwise everyone who handles support."""
    tid = str(ticket["id"])
    if str(ticket.get("status")) == "escalated" and str(ticket.get("escalated_to") or "") == "super_admin":
        targets = [str(u["id"]) for u in _support_team(db) if u["role"] == "super_admin"]
    elif ticket.get("assigned_admin_id"):
        targets = [str(ticket["assigned_admin_id"])]
    else:
        targets = [str(u["id"]) for u in _support_team(db)]
    n = 0
    for aid in dict.fromkeys(targets):
        if aid == skip:
            continue
        _notify_admin(db, aid, title, body, tid)
        n += 1
    return n


def _notify_user(db: Session, user_id: str | None, title: str, body: str, ticket_id: str, ticket: dict | None = None) -> None:
    if not user_id:
        return
    try:
        from app.routers.notifications import create_notification

        create_notification(
            db,
            user_id=str(user_id),
            title=title,
            body=body,
            category="support",
            link=_reporter_link(ticket) if ticket else f"/customer/support/{ticket_id}",
            extra_data={"ticket_id": ticket_id},
        )
    except Exception:
        pass


DEFAULT_QUICK_REPLIES = [
    {"label": "Greeting", "text": "Namaste 🙏 Thank you for reaching out to B-Seva. I'm looking into this now."},
    {"label": "Samagri list", "text": "You can see the full samagri list for your puja on the booking page under Samagri. Items marked \"You arrange\" are not in the kit."},
    {"label": "Refund timeline", "text": "Your refund has been sent to the account you paid from. It usually shows in 5–7 working days."},
    {"label": "Pujari details", "text": "Your pujari's name, photo and contact appear on the booking page 20 hours before the puja."},
    {"label": "Need more details", "text": "Could you please share your booking number and a screenshot, if you have one? That helps me check quickly."},
    {"label": "Close with thanks", "text": "Glad this is sorted 🙏 If you need anything else, just reply here. Thank you for choosing B-Seva."},
]


@router.get("/tickets/meta")
def ticket_meta(user=Depends(current_user), db: Session = Depends(get_db)):
    ensure_admin_permission(db, user, "manage_support")
    from app.platform_config import get_setting

    configured = get_setting(db, "support_categories", list(CATEGORIES))
    cats = []
    if isinstance(configured, list) and configured:
        for item in configured:
            key = normalize_category(str(item))
            cats.append({"id": key, "label": CATEGORY_LABELS.get(key, str(item))})
    else:
        cats = [{"id": c, "label": CATEGORY_LABELS[c]} for c in CATEGORIES]
    seen = set()
    uniq = []
    for c in cats:
        if c["id"] in seen:
            continue
        seen.add(c["id"])
        uniq.append(c)
    agents = _support_team(db) if _admin(user) else []
    quick = get_setting(db, "support_quick_replies", None)
    if not isinstance(quick, list) or not quick:
        quick = DEFAULT_QUICK_REPLIES
    return {
        "me": {"id": str(user["id"]), "role": user.get("role"), "is_super_admin": is_super_admin(user)},
        "quick_replies": [
            {"label": str(q.get("label") or "")[:40], "text": str(q.get("text") or "")[:1000]}
            for q in quick if isinstance(q, dict) and q.get("label") and q.get("text")
        ],
        "statuses": [{"id": s, "label": STATUS_LABELS[s]} for s in TICKET_STATUSES],
        "priorities": [{"id": p, "label": p.title()} for p in PRIORITIES],
        "categories": uniq,
        "reporter_types": [{"id": r, "label": r.title()} for r in REPORTER_TYPES],
        "contact_sources": [{"id": c, "label": c.replace("_", " ").title()} for c in CONTACT_SOURCES],
        "escalation_teams": [{"id": t, "label": ESCALATION_LABELS[t]} for t in ESCALATION_TEAMS],
        "resolution_types": [{"id": t, "label": RESOLUTION_LABELS[t]} for t in RESOLUTION_TYPES],
        "outcomes": list(OUTCOMES),
        "sla_hours": SLA_HOURS,
        "rules": {
            # Starting priority per category; categories not listed start at medium.
            "category_priority": [
                {"id": c, "label": CATEGORY_LABELS.get(c, c), "priority": CATEGORY_DEFAULT_PRIORITY.get(c, "medium")}
                for c in CATEGORIES
            ],
            "urgent_before_start_hours": URGENT_BEFORE_START_HOURS,
            "urgent_after_start_hours": URGENT_AFTER_START_HOURS,
            "reopen_by_reply_days": REOPEN_BY_REPLY_DAYS,
        },
        "agents": agents,
    }


@router.get("/tickets/directory")
def support_directory(
    q: str = Query(..., min_length=1),
    kind: str = Query("customer"),
    user=Depends(require_permission("manage_support")),
    db: Session = Depends(get_db),
):
    kind_n = kind.strip().lower()
    like = f"%{q.strip()}%"
    if kind_n == "temple":
        rows = db.execute(
            text(
                """
                SELECT t.id, t.name, t.city, t.contact_phone AS phone, t.contact_email AS email,
                       t.pujari_name, 'temple' AS role
                FROM temples t
                WHERE t.name ILIKE :q OR COALESCE(t.city,'') ILIKE :q
                   OR COALESCE(t.contact_phone,'') ILIKE :q OR COALESCE(t.pujari_name,'') ILIKE :q
                ORDER BY t.name
                LIMIT 20
                """
            ),
            {"q": like},
        ).mappings().all()
        return [row_dict(r) for r in rows]
    role_sql = "('customer')" if kind_n == "customer" else "('pujari', 'head_pujari')"
    rows = db.execute(
        text(
            f"""
            SELECT u.id, u.public_id, u.name, u.email, u.phone, u.role, u.preferred_language
            FROM users u
            WHERE u.role IN {role_sql}
              AND (
                u.name ILIKE :q OR COALESCE(u.email,'') ILIKE :q OR COALESCE(u.phone,'') ILIKE :q
                OR COALESCE(u.public_id,'') ILIKE :q OR CAST(u.id AS text) ILIKE :q
              )
            ORDER BY u.name
            LIMIT 20
            """
        ),
        {"q": like},
    ).mappings().all()
    return [row_dict(r) for r in rows]


@router.get("/tickets/directory/{user_id}/bookings")
def directory_bookings(
    user_id: str,
    user=Depends(require_permission("manage_support")),
    db: Session = Depends(get_db),
):
    rows = db.execute(
        text(
            """
            SELECT b.id, b.booking_number, b.booking_date, b.start_time, b.status, b.mode,
                   b.location_label, s.name AS service_name, b.customer_id, b.pujari_id,
                   cu.name AS customer_name, pu.name AS pujari_name
            FROM bookings b
            JOIN services s ON s.id = b.service_id
            JOIN users cu ON cu.id = b.customer_id
            LEFT JOIN users pu ON pu.id = b.pujari_id
            WHERE b.customer_id = CAST(:id AS uuid) OR b.pujari_id = CAST(:id AS uuid)
            ORDER BY b.created_at DESC
            LIMIT 50
            """
        ),
        {"id": user_id},
    ).mappings().all()
    return [row_dict(r) for r in rows]


@router.post("/tickets")
def create_ticket(body: TicketCreateIn, user=Depends(current_user), db: Session = Depends(get_db)):
    ensure_admin_permission(db, user, "manage_support")
    from app.validation_rules import validate_support_text

    admin = _admin(user)
    category = normalize_category(body.category)
    raw_subject = (body.subject or "").strip()
    if not raw_subject:
        if admin:
            raise HTTPException(400, "Subject is required")
        first = " ".join(str(body.description or "").split())
        raw_subject = (first[:80] + ("…" if len(first) > 80 else "")) if len(first) >= 5 else f"{CATEGORY_LABELS.get(category, 'Help')} help"
    subject, description = validate_support_text(raw_subject, body.description)
    if admin:
        reporter_type = normalize_reporter_type(body.reporter_type, None)
        target_user_id = _uuid(body.user_id)
        if reporter_type in ("customer", "pujari") and not target_user_id:
            raise HTTPException(400, "Select a customer or pujari")
        if target_user_id:
            target = db.execute(
                text("SELECT id, role, name FROM users WHERE id = CAST(:id AS uuid)"),
                {"id": target_user_id},
            ).mappings().first()
            if not target:
                raise HTTPException(400, "Selected person was not found")
            if reporter_type == "customer" and target["role"] != "customer":
                raise HTTPException(400, "Selected user is not a customer")
            if reporter_type == "pujari" and target["role"] not in ("pujari", "head_pujari"):
                raise HTTPException(400, "Selected user is not a pujari")
        contact_source = normalize_contact_source(body.contact_source, "phone")
        created_event = "admin_created_ticket"
        user_role = reporter_type if reporter_type in ("customer", "pujari") else "other"
    else:
        # Never trust supplied identity from customers/pujaris.
        reporter_type = reporter_type_from_role(user.get("role"))
        target_user_id = str(user["id"])
        contact_source = normalize_contact_source(body.contact_source, "in_app")
        created_event = "ticket_created"
        user_role = user["role"]
        if user_role not in ("customer", "pujari", "head_pujari"):
            raise HTTPException(403, "Not allowed")
        rate_limit.check_user_action(db, user, "ticket")

    booking_id = _uuid(body.related_booking_id)
    booking = _assert_booking_link(db, booking_id, user, target_user_id) if booking_id else None

    # Customers and pujaris never pick a priority; an admin's explicit choice is kept.
    if admin and body.priority:
        priority = normalize_priority(body.priority)
    else:
        priority = default_priority_for(category, booking)

    sla_h = sla_hours_for(priority, body.sla_hours)
    due = _now() + timedelta(hours=sla_h)
    tid = str(uuid4())
    num = f"TKT-{datetime.utcnow().strftime('%y%m%d')}-{uuid4().hex[:6].upper()}"
    assigned = _uuid(body.assigned_admin_id) if admin else None
    conv_id = _uuid(body.conversation_id) if admin else None

    db.execute(
        text(
            """
            INSERT INTO support_tickets (
              id, ticket_number, user_id, user_role, category,
              related_booking_id, related_settlement_id, related_payment_id,
              subject, description, status, priority,
              reporter_type, contact_source, expected_resolution, additional_info,
              assigned_admin_id, assigned_at, assigned_by, sla_hours, sla_due_at,
              created_by, conversation_id, guest_name, guest_phone, guest_email,
              last_activity_at
            ) VALUES (
              CAST(:id AS uuid), :n, CAST(:u AS uuid), :r, :c,
              CAST(:b AS uuid), CAST(:setl AS uuid), CAST(:pay AS uuid),
              :subj, :d, 'open', :pri,
              :rt, :src, :exp, :add,
              CAST(:aid AS uuid), CASE WHEN :aid IS NOT NULL THEN NOW() END,
              CAST(:aby AS uuid), :sla, :due,
              CAST(:cby AS uuid), CAST(:cid AS uuid), :gn, :gp, :ge,
              NOW()
            )
            """
        ),
        {
            "id": tid,
            "n": num,
            "u": target_user_id,
            "r": user_role,
            "c": category,
            "b": booking_id,
            "setl": _uuid(body.related_settlement_id),
            "pay": _uuid(body.related_payment_id),
            "subj": subject,
            "d": description,
            "pri": priority,
            "rt": reporter_type,
            "src": contact_source,
            "exp": (body.expected_resolution or "").strip() or None,
            "add": (body.additional_info or "").strip() or None,
            "aid": assigned,
            "aby": str(user["id"]) if assigned else None,
            "sla": sla_h,
            "due": due,
            "cby": str(user["id"]),
            "cid": conv_id,
            "gn": (body.guest_name or "").strip() or None,
            "gp": (body.guest_phone or "").strip() or None,
            "ge": (body.guest_email or "").strip() or None,
        },
    )
    _add_event(
        db,
        ticket_id=tid,
        actor=user,
        event_type=created_event,
        body=description,
        visibility="public",
        meta={"contact_source": contact_source, "reporter_type": reporter_type},
    )
    if assigned:
        _add_event(
            db,
            ticket_id=tid,
            actor=user,
            event_type="agent_assigned",
            body="Ticket assigned",
            visibility="internal",
            new=assigned,
        )
    if booking_id:
        _add_event(
            db,
            ticket_id=tid,
            actor=user,
            event_type="booking_linked",
            body="Booking linked",
            visibility="public",
            new=booking_id,
        )
    if conv_id:
        db.execute(
            text(
                """
                UPDATE support_conversations
                SET ticket_id = CAST(:tid AS uuid), updated_at = NOW()
                WHERE id = CAST(:id AS uuid)
                """
            ),
            {"tid": tid, "id": conv_id},
        )
        _import_conversation(db, conv_id, tid, user)
    write_audit(db, str(user["id"]), created_event, "support_ticket", tid)
    rate_limit.count_user_action(db, user, "ticket")
    if admin:
        db.execute(text("UPDATE support_tickets SET team_last_read_at = NOW() WHERE id = CAST(:id AS uuid)"), {"id": tid})
        if assigned and assigned != str(user["id"]):
            _notify_admin(db, assigned, "Support ticket assigned to you", f"{num}: {subject[:120]}", tid)
    else:
        db.execute(text("UPDATE support_tickets SET reporter_last_read_at = NOW() WHERE id = CAST(:id AS uuid)"), {"id": tid})
        new_t = {"id": tid, "status": "open", "assigned_admin_id": None}
        _notify_team(db, new_t, f"New support chat from {user.get('name') or 'a user'}", f"{num}: {subject[:120]}")
    db.commit()
    return {"id": tid, "ticket_number": num, "status": "open"}


def _import_conversation(db: Session, conversation_id: str, ticket_id: str, actor: dict) -> None:
    rows = db.execute(
        text(
            """
            SELECT sender_id, sender_role, body, created_at
            FROM support_messages
            WHERE conversation_id = CAST(:id AS uuid)
            ORDER BY created_at ASC
            """
        ),
        {"id": conversation_id},
    ).mappings().all()
    for r in rows:
        role = str(r["sender_role"] or "customer")
        et = "admin_reply" if role in ("agent", "admin", "super_admin") else "user_message"
        db.execute(
            text(
                """
                INSERT INTO support_ticket_messages (
                  id, ticket_id, author_id, body, visibility, event_type, actor_role, created_at, meta
                ) VALUES (
                  CAST(:id AS uuid), CAST(:tid AS uuid), CAST(:aid AS uuid), :body, 'public', :et, :role, :ts,
                  CAST(:meta AS jsonb)
                )
                """
            ),
            {
                "id": str(uuid4()),
                "tid": ticket_id,
                "aid": str(r["sender_id"]) if r["sender_id"] else None,
                "body": r["body"],
                "et": et,
                "role": role,
                "ts": r["created_at"],
                "meta": json.dumps({"from_conversation": conversation_id}),
            },
        )


@router.get("/tickets")
def list_tickets(
    q: str | None = None,
    status: str | None = None,
    priority: str | None = None,
    category: str | None = None,
    assigned_admin_id: str | None = None,
    reporter_type: str | None = None,
    booking_id: str | None = None,
    date_from: str | None = Query(None, alias="from"),
    date_to: str | None = Query(None, alias="to"),
    unassigned: bool = False,
    mine: bool = False,
    escalated_to_me: bool = False,
    sort: str | None = None,
    dir: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    user=Depends(current_user),
    db: Session = Depends(get_db),
):
    ensure_admin_permission(db, user, "manage_support")
    if mine and _admin(user):
        assigned_admin_id = str(user["id"])
    extra, params = ticket_list_filters(
        q=q,
        status=status,
        priority=priority,
        category=category,
        assigned_admin_id=assigned_admin_id,
        reporter_type=reporter_type,
        booking_id=booking_id,
        date_from=date_from,
        date_to=date_to,
        unassigned=unassigned,
    )
    if escalated_to_me and _admin(user):
        # Super Admins see tickets escalated to them; for other admins this list is empty.
        extra += " AND t.status = 'escalated' AND t.escalated_to = 'super_admin'" if is_super_admin(user) else " AND FALSE"
    if not _admin(user):
        extra += " AND t.user_id = CAST(:viewer AS uuid)"
        params["viewer"] = str(user["id"])
    count_sql = f"""
        SELECT COUNT(*) FROM support_tickets t
        LEFT JOIN users u ON u.id = t.user_id
        LEFT JOIN users a ON a.id = t.assigned_admin_id
        LEFT JOIN bookings b ON b.id = t.related_booking_id
        WHERE 1=1 {extra}
    """
    total = int(db.execute(text(count_sql), params).scalar() or 0)
    params["lim"] = page_size
    params["off"] = (page - 1) * page_size
    order = sql_order(sort, dir)
    rows = db.execute(
        text(
            f"""
            {_TICKET_SELECT}
            WHERE 1=1 {extra}
            {order}
            LIMIT :lim OFFSET :off
            """
        ),
        params,
    ).mappings().all()
    items = [decorate_ticket(row_dict(r)) for r in rows]
    summaries = _chat_summaries(db, [str(i["id"]) for i in items], team=_admin(user))
    for i in items:
        i.update(summaries.get(str(i["id"]), {"unread_count": 0, "last_message": None}))
        i["can_reply"], i["reopen_until"] = _reply_window(i)
    if not _admin(user):
        items = [sanitize_ticket_for_user(i) for i in items]

    counts = empty_counts()
    count_params = {k: v for k, v in params.items() if k not in ("lim", "off", "status")}
    extra_no_status, _ = ticket_list_filters(
        q=q,
        priority=priority,
        category=category,
        assigned_admin_id=assigned_admin_id,
        reporter_type=reporter_type,
        booking_id=booking_id,
        date_from=date_from,
        date_to=date_to,
        unassigned=unassigned,
    )
    if not _admin(user):
        extra_no_status += " AND t.user_id = CAST(:viewer AS uuid)"
        count_params["viewer"] = str(user["id"])
    for r in db.execute(
        text(
            f"""
            SELECT t.status, COUNT(*) AS n
            FROM support_tickets t
            LEFT JOIN users u ON u.id = t.user_id
            LEFT JOIN users a ON a.id = t.assigned_admin_id
            LEFT JOIN bookings b ON b.id = t.related_booking_id
            WHERE 1=1 {extra_no_status}
            GROUP BY t.status
            """
        ),
        count_params,
    ).mappings().all():
        st = str(r["status"] or "open")
        n = int(r["n"] or 0)
        counts[st] = counts.get(st, 0) + n
        counts["all"] += n
    inbox = None
    if _admin(user):
        # Inbox tabs (all open work): mine, unassigned, escalated to Super Admin, unread.
        row = db.execute(
            text(
                """
                SELECT
                  COUNT(*) FILTER (WHERE assigned_admin_id = CAST(:me AS uuid)) AS mine,
                  COUNT(*) FILTER (WHERE assigned_admin_id IS NULL) AS unassigned,
                  COUNT(*) FILTER (WHERE status = 'escalated' AND escalated_to = 'super_admin') AS escalated_super,
                  COUNT(*) FILTER (WHERE EXISTS (
                    SELECT 1 FROM support_ticket_messages m WHERE m.ticket_id = support_tickets.id
                      AND m.event_type IN ('user_message', 'ticket_created')
                      AND m.created_at > COALESCE(support_tickets.team_last_read_at, 'epoch'::timestamptz))) AS unread
                FROM support_tickets WHERE status NOT IN ('resolved', 'closed')
                """
            ),
            {"me": str(user["id"])},
        ).mappings().one()
        inbox = {
            "mine": int(row["mine"] or 0),
            "unassigned": int(row["unassigned"] or 0),
            "escalated_to_me": int(row["escalated_super"] or 0) if is_super_admin(user) else 0,
            "unread": int(row["unread"] or 0),
        }
    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "pages": max(1, (total + page_size - 1) // page_size) if total else 1,
        "counts": counts,
        "inbox": inbox,
    }


@router.get("/tickets/{ticket_id}")
def get_ticket(ticket_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    ensure_admin_permission(db, user, "manage_support")
    t = _load_ticket(db, ticket_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    _assert_access(t, user)
    out = _serialize(db, t, user)
    _mark_read(db, t, user)
    db.commit()
    return out


@router.post("/tickets/{ticket_id}/read")
def mark_ticket_read(ticket_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    ensure_admin_permission(db, user, "manage_support")
    t = _load_ticket(db, ticket_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    _assert_access(t, user)
    _mark_read(db, t, user)
    db.commit()
    return {"ok": True}


@router.patch("/tickets/{ticket_id}")
def update_ticket(
    ticket_id: str,
    body: TicketPatchIn,
    user=Depends(require_permission("manage_support")),
    db: Session = Depends(get_db),
):
    t = _load_ticket(db, ticket_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    if body.status or body.assigned_admin_id or body.unassign or body.priority:
        _guard_super_escalation(t, user)
    sets = ["updated_at = NOW()", "last_activity_at = NOW()"]
    params: dict = {"id": ticket_id}
    assignee_to_notify: str | None = None
    if body.status:
        new_status = parse_status(body.status)
        old = str(t.get("status") or "open")
        if new_status != old:
            sets.append("status = :st")
            params["st"] = new_status
            if new_status == "closed":
                sets.append("closed_at = NOW()")
            if new_status == "open" and can_reopen(old):
                sets.append("reopened_at = NOW()")
            et = "status_changed"
            if new_status == "closed":
                et = "ticket_closed"
            elif new_status == "resolved":
                et = "ticket_resolved"
            elif new_status == "open" and can_reopen(old):
                et = "ticket_reopened"
            _add_event(
                db,
                ticket_id=ticket_id,
                actor=user,
                event_type=et,
                body=f"Status changed to {STATUS_LABELS.get(new_status, new_status)}",
                visibility="public" if et in ("ticket_closed", "ticket_resolved", "ticket_reopened", "status_changed") else "internal",
                previous=old,
                new=new_status,
            )
            write_audit(db, str(user["id"]), f"ticket_status:{old}->{new_status}", "support_ticket", ticket_id)
    if body.priority:
        new_p = normalize_priority(body.priority)
        old_p = normalize_priority(str(t.get("priority") or "medium"))
        if new_p != old_p:
            sets.append("priority = :pri")
            params["pri"] = new_p
            hours = sla_hours_for(new_p, body.sla_hours if body.sla_hours is not None else t.get("sla_hours"))
            sets.append("sla_hours = :sla")
            sets.append("sla_due_at = created_at + make_interval(hours => :sla)")
            params["sla"] = hours
            _add_event(
                db,
                ticket_id=ticket_id,
                actor=user,
                event_type="priority_changed",
                body=f"Priority changed to {new_p}",
                visibility="internal",
                previous=old_p,
                new=new_p,
            )
            write_audit(db, str(user["id"]), f"ticket_priority:{old_p}->{new_p}", "support_ticket", ticket_id)
    elif body.sla_hours is not None:
        hours = sla_hours_for(str(t.get("priority") or "medium"), body.sla_hours)
        sets.append("sla_hours = :sla")
        sets.append("sla_due_at = created_at + make_interval(hours => :sla)")
        params["sla"] = hours
    if body.category:
        sets.append("category = :cat")
        params["cat"] = normalize_category(body.category)
    if body.unassign:
        sets.append("assigned_admin_id = NULL")
        sets.append("assigned_at = NULL")
        _add_event(
            db,
            ticket_id=ticket_id,
            actor=user,
            event_type="agent_assigned",
            body="Agent unassigned",
            visibility="internal",
            previous=str(t.get("assigned_admin_id") or ""),
            new="",
        )
    elif body.assigned_admin_id:
        aid = _uuid(body.assigned_admin_id)
        try:
            UUID(str(aid))
        except ValueError:
            raise HTTPException(400, "Choose an admin who handles support")
        if aid not in {str(u["id"]) for u in _support_team(db)}:
            raise HTTPException(400, "Choose an admin who handles support")
        if aid != str(t.get("assigned_admin_id") or ""):
            assignee_to_notify = aid if aid != str(user["id"]) else None
            if not t.get("assigned_admin_id"):
                _add_event(db, ticket_id=ticket_id, actor=None, event_type="chat_notice",
                           body="A support agent has joined the chat", visibility="public")
        sets.append("assigned_admin_id = CAST(:aid AS uuid)")
        sets.append("assigned_at = NOW()")
        sets.append("assigned_by = CAST(:aby AS uuid)")
        params["aid"] = aid
        params["aby"] = str(user["id"])
        _add_event(
            db,
            ticket_id=ticket_id,
            actor=user,
            event_type="agent_assigned",
            body="Agent assigned",
            visibility="internal",
            previous=str(t.get("assigned_admin_id") or ""),
            new=aid,
        )
        write_audit(db, str(user["id"]), "ticket_assigned", "support_ticket", ticket_id)
    if body.related_booking_id:
        bid = _uuid(body.related_booking_id)
        _assert_booking_link(db, bid, user, str(t.get("user_id") or "") or None)
        sets.append("related_booking_id = CAST(:bid AS uuid)")
        params["bid"] = bid
        _add_event(
            db,
            ticket_id=ticket_id,
            actor=user,
            event_type="booking_linked",
            body="Booking linked",
            visibility="public",
            previous=str(t.get("related_booking_id") or ""),
            new=bid,
        )
    if body.expected_resolution is not None:
        sets.append("expected_resolution = :exp")
        params["exp"] = body.expected_resolution.strip() or None
    if body.additional_info is not None:
        sets.append("additional_info = :ainfo")
        params["ainfo"] = body.additional_info.strip() or None
    db.execute(text(f"UPDATE support_tickets SET {', '.join(sets)} WHERE id = CAST(:id AS uuid)"), params)
    if assignee_to_notify:
        _notify_admin(db, assignee_to_notify, "Support ticket assigned to you",
                      f"{t.get('ticket_number')}: {str(t.get('subject') or '')[:120]} (from {user.get('name') or 'an admin'})", ticket_id)
    db.commit()
    return _serialize(db, _load_ticket(db, ticket_id), user)


def _guard_super_escalation(t: dict, user: dict) -> None:
    """A ticket escalated to the Super Admin is theirs until they hand it back; other admins can still add notes."""
    if (
        str(t.get("status")) == "escalated"
        and str(t.get("escalated_to") or "") == "super_admin"
        and not is_super_admin(user)
    ):
        raise HTTPException(403, "This ticket is escalated to the Super Admin. Only a Super Admin can change it; add an internal note instead.")


def _check_can_write(t: dict, user: dict) -> None:
    """Reporters: closed chats are read-only; a resolved one reopens on reply within the reopen window."""
    if _admin(user):
        return
    status = str(t.get("status") or "open")
    if status == "closed":
        raise HTTPException(400, "This ticket is closed. Raise a new ticket if you still need help.")
    if status == "resolved":
        ok, _until = _reply_window(dict(t))
        if not ok:
            raise HTTPException(400, f"This chat was resolved more than {REOPEN_BY_REPLY_DAYS} days ago. Raise a new ticket if you still need help.")


def _post_message(
    db: Session,
    t: dict,
    user: dict,
    *,
    event_type: str,
    visibility: str,
    body: str,
    attachment: dict | None = None,
) -> str:
    """Store one chat message and do what follows from it: status, read markers, notifications."""
    ticket_id = str(t["id"])
    admin = _admin(user)
    eid = _add_event(db, ticket_id=ticket_id, actor=user, event_type=event_type, body=body, visibility=visibility)
    if attachment:
        db.execute(
            text(
                """
                UPDATE support_ticket_messages SET message_kind = 'attachment', attachment_path = :p,
                  attachment_name = :n, attachment_type = :ty, attachment_size = :sz
                WHERE id = CAST(:id AS uuid)
                """
            ),
            {"p": attachment["path"], "n": attachment["name"], "ty": attachment["type"], "sz": attachment["size"], "id": eid},
        )
    else:
        db.execute(text("UPDATE support_ticket_messages SET message_kind = 'text' WHERE id = CAST(:id AS uuid)"), {"id": eid})
    status = str(t.get("status") or "open")
    preview = body.strip()[:180] or (f"📎 {attachment['name']}" if attachment else "")
    if not admin:
        if status == "resolved":
            db.execute(
                text("UPDATE support_tickets SET status = 'open', reopened_at = NOW(), updated_at = NOW() WHERE id = CAST(:id AS uuid)"),
                {"id": ticket_id},
            )
            _add_event(db, ticket_id=ticket_id, actor=user, event_type="ticket_reopened", body="Chat reopened",
                       visibility="public", previous="resolved", new="open")
            t = {**t, "status": "open"}
        elif status == "waiting_for_user":
            db.execute(
                text("UPDATE support_tickets SET status = 'in_progress', updated_at = NOW() WHERE id = CAST(:id AS uuid)"),
                {"id": ticket_id},
            )
            _add_event(db, ticket_id=ticket_id, actor=user, event_type="status_changed", body="Status changed to In Progress",
                       visibility="public", previous="waiting_for_user", new="in_progress")
        db.execute(text("UPDATE support_tickets SET reporter_last_read_at = NOW() WHERE id = CAST(:id AS uuid)"), {"id": ticket_id})
        _notify_team(db, t, f"{user.get('name') or 'User'} replied · {t.get('ticket_number')}", preview)
    else:
        if event_type == "admin_reply" and status == "open":
            db.execute(
                text("UPDATE support_tickets SET status = 'in_progress', updated_at = NOW() WHERE id = CAST(:id AS uuid)"),
                {"id": ticket_id},
            )
        db.execute(text("UPDATE support_tickets SET team_last_read_at = NOW() WHERE id = CAST(:id AS uuid)"), {"id": ticket_id})
        if event_type == "admin_reply" and t.get("user_id"):
            _notify_user(db, str(t["user_id"]), "B-Seva Support replied", preview, ticket_id, t)
    write_audit(db, str(user["id"]), event_type, "support_ticket", ticket_id)
    return eid


@router.post("/tickets/{ticket_id}/messages")
def add_message(
    ticket_id: str,
    body: TicketMessageIn,
    user=Depends(current_user),
    db: Session = Depends(get_db),
):
    ensure_admin_permission(db, user, "manage_support")
    t = _load_ticket(db, ticket_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    _assert_access(t, user)
    _check_can_write(t, user)
    rate_limit.check_user_action(db, user, "support_message")
    kind = (body.kind or "reply").strip().lower()
    admin = _admin(user)
    if not admin:
        kind = "user"
    if kind not in MESSAGE_KINDS:
        raise HTTPException(400, "Invalid message kind")
    if kind != "user" and not admin:
        raise HTTPException(403, "Not allowed")
    event_type, visibility = MESSAGE_KINDS[kind]
    if not admin and event_type == "admin_reply":
        event_type, visibility = "user_message", "public"
    if admin and event_type == "user_message":
        event_type, visibility = "admin_reply", "public"
    eid = _post_message(db, t, user, event_type=event_type, visibility=visibility, body=body.body.strip())
    rate_limit.count_user_action(db, user, "support_message")
    db.commit()
    return {"ok": True, "id": eid}


ATTACHMENT_EXT = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
ATTACHMENT_MAX_BYTES = 8 * 1024 * 1024


def _attachment_name(name: str) -> str:
    base = Path(name or "file").name
    return re.sub(r"[^A-Za-z0-9._ -]", "_", base)[:80].strip() or "file"


@router.post("/tickets/{ticket_id}/attachments")
async def add_attachment(
    ticket_id: str,
    file: UploadFile = File(...),
    caption: str = Form(""),
    internal: bool = Form(False),
    user=Depends(current_user),
    db: Session = Depends(get_db),
):
    """A photo or PDF in the chat (receipt, screenshot, samagri list). Admins may attach to an internal note."""
    from app.storage import upload_bytes

    ensure_admin_permission(db, user, "manage_support")
    t = _load_ticket(db, ticket_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    _assert_access(t, user)
    _check_can_write(t, user)
    rate_limit.check_user_action(db, user, "support_message")
    name = _attachment_name(file.filename or "")
    ext = Path(name).suffix.lower()
    if ext not in ATTACHMENT_EXT:
        raise HTTPException(400, "Attach a photo (JPG, PNG, WebP) or a PDF")
    data = await file.read()
    if not data:
        raise HTTPException(400, "The file is empty")
    if len(data) > ATTACHMENT_MAX_BYTES:
        raise HTTPException(400, "The file must be under 8 MB")
    path = f"support/{ticket_id}/{uuid4().hex}{ext}"
    upload_bytes(path, data, ATTACHMENT_EXT[ext])
    admin = _admin(user)
    if admin:
        event_type, visibility = ("internal_note", "internal") if internal else ("admin_reply", "public")
    else:
        event_type, visibility = "user_message", "public"
    eid = _post_message(
        db, t, user, event_type=event_type, visibility=visibility, body=(caption or "").strip()[:2000],
        attachment={"path": path, "name": name, "type": ATTACHMENT_EXT[ext], "size": len(data)},
    )
    rate_limit.count_user_action(db, user, "support_message")
    db.commit()
    return {"ok": True, "id": eid}


@router.get("/tickets/{ticket_id}/attachments/{message_id}")
def get_attachment(ticket_id: str, message_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    from app.storage import file_response

    ensure_admin_permission(db, user, "manage_support")
    for v in (ticket_id, message_id):
        try:
            UUID(str(v))
        except ValueError:
            raise HTTPException(404, "File not found")
    t = _load_ticket(db, ticket_id)
    if not t:
        raise HTTPException(404, "File not found")
    _assert_access(t, user)
    m = db.execute(
        text(
            """
            SELECT attachment_path, attachment_name, event_type, visibility FROM support_ticket_messages
            WHERE id = CAST(:m AS uuid) AND ticket_id = CAST(:t AS uuid) AND attachment_path IS NOT NULL
            """
        ),
        {"m": message_id, "t": ticket_id},
    ).mappings().first()
    if not m or (not _admin(user) and not event_is_public(str(m["event_type"]), m["visibility"])):
        raise HTTPException(404, "File not found")
    return file_response(m["attachment_path"], m["attachment_name"])


@router.post("/tickets/{ticket_id}/escalate")
def escalate_ticket(
    ticket_id: str,
    body: EscalateIn,
    user=Depends(require_permission("manage_support")),
    db: Session = Depends(get_db),
):
    t = _load_ticket(db, ticket_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    _guard_super_escalation(t, user)
    team = body.escalated_to.strip().lower()
    if team not in ESCALATION_TEAMS:
        raise HTTPException(400, "Invalid escalation team")
    db.execute(
        text(
            """
            UPDATE support_tickets SET
              status = 'escalated',
              escalated_to = :to,
              escalation_reason = :reason,
              escalation_action = :act,
              escalated_at = NOW(),
              escalated_by = CAST(:by AS uuid),
              updated_at = NOW(),
              last_activity_at = NOW()
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {
            "to": team,
            "reason": body.reason.strip(),
            "act": (body.required_action or "").strip() or None,
            "by": str(user["id"]),
            "id": ticket_id,
        },
    )
    _add_event(
        db,
        ticket_id=ticket_id,
        actor=user,
        event_type="escalated",
        body=body.reason.strip(),
        visibility="internal",
        new=team,
        meta={"required_action": body.required_action},
    )
    _add_event(
        db,
        ticket_id=ticket_id,
        actor=user,
        event_type="status_changed",
        body="Status changed to Escalated",
        # The reporter sees the friendlier chat notice below instead.
        visibility="internal",
        previous=str(t.get("status") or "open"),
        new="escalated",
    )
    _add_event(
        db,
        ticket_id=ticket_id,
        actor=None,
        event_type="chat_notice",
        body="Your request has been passed to a senior team member. We'll reply here.",
        visibility="public",
    )
    write_audit(db, str(user["id"]), f"ticket_escalated:{team}", "support_ticket", ticket_id)
    if team == "super_admin":
        for u in _support_team(db):
            if u["role"] == "super_admin" and str(u["id"]) != str(user["id"]):
                _notify_admin(db, str(u["id"]), f"Escalated to you · {t.get('ticket_number')}",
                              f"{user.get('name') or 'An admin'}: {body.reason.strip()[:150]}", ticket_id)
    db.commit()
    return _serialize(db, _load_ticket(db, ticket_id), user)


@router.post("/tickets/{ticket_id}/resolve")
def resolve_ticket(
    ticket_id: str,
    body: ResolveIn,
    user=Depends(require_permission("manage_support")),
    db: Session = Depends(get_db),
):
    t = _load_ticket(db, ticket_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    _guard_super_escalation(t, user)
    rtype = body.resolution_type.strip().lower()
    if rtype not in RESOLUTION_TYPES:
        raise HTTPException(400, "Invalid resolution type")
    outcome = (body.outcome or "").strip().lower() or None
    if outcome and outcome not in OUTCOMES:
        raise HTTPException(400, "Invalid outcome")
    db.execute(
        text(
            """
            UPDATE support_tickets SET
              status = 'resolved',
              resolution = :details,
              resolution_type = :rtype,
              resolution_outcome = :outc,
              resolved_by = CAST(:by AS uuid),
              resolved_at = NOW(),
              updated_at = NOW(),
              last_activity_at = NOW()
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {
            "details": body.resolution_details.strip(),
            "rtype": rtype,
            "outc": outcome,
            "by": str(user["id"]),
            "id": ticket_id,
        },
    )
    _add_event(
        db,
        ticket_id=ticket_id,
        actor=user,
        event_type="resolution_added",
        body=body.resolution_details.strip(),
        visibility="public",
        new=rtype,
    )
    _add_event(
        db,
        ticket_id=ticket_id,
        actor=user,
        event_type="ticket_resolved",
        body="Ticket resolved",
        visibility="public",
        previous=str(t.get("status") or "open"),
        new="resolved",
    )
    write_audit(db, str(user["id"]), f"ticket_resolved:{rtype}", "support_ticket", ticket_id)
    if t.get("user_id"):
        _notify_user(db, str(t["user_id"]), "Your support chat is resolved", body.resolution_details.strip()[:180], ticket_id, t)
    db.commit()
    return _serialize(db, _load_ticket(db, ticket_id), user)


@router.post("/tickets/{ticket_id}/reopen")
def reopen_ticket(ticket_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    ensure_admin_permission(db, user, "manage_support")
    t = _load_ticket(db, ticket_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    _assert_access(t, user)
    old = str(t.get("status") or "open")
    if not can_reopen(old) and not _admin(user):
        raise HTTPException(400, "Ticket cannot be reopened")
    db.execute(
        text(
            """
            UPDATE support_tickets SET
              status = 'open', reopened_at = NOW(), updated_at = NOW(), last_activity_at = NOW(),
              closed_at = NULL
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"id": ticket_id},
    )
    _add_event(
        db,
        ticket_id=ticket_id,
        actor=user,
        event_type="ticket_reopened",
        body="Ticket reopened",
        visibility="public",
        previous=old,
        new="open",
    )
    write_audit(db, str(user["id"]), "ticket_reopened", "support_ticket", ticket_id)
    db.commit()
    return _serialize(db, _load_ticket(db, ticket_id), user)


@router.post("/tickets/{ticket_id}/feedback")
def ticket_feedback(ticket_id: str, body: FeedbackIn, user=Depends(current_user), db: Session = Depends(get_db)):
    ensure_admin_permission(db, user, "manage_support")
    t = _load_ticket(db, ticket_id)
    if not t:
        raise HTTPException(404, "Ticket not found")
    _assert_access(t, user)
    if _admin(user) and str(t.get("user_id")) != str(user["id"]):
        # staff may record user-provided feedback while on a call
        pass
    elif str(t.get("user_id")) != str(user["id"]):
        raise HTTPException(403, "Not allowed")
    outcome = (body.resolved or "").strip().lower() or None
    if outcome and outcome not in OUTCOMES:
        raise HTTPException(400, "Invalid outcome")
    db.execute(
        text(
            """
            UPDATE support_tickets SET
              rating = COALESCE(:rating, rating),
              feedback = COALESCE(:fb, feedback),
              resolution_outcome = COALESCE(:outc, resolution_outcome),
              updated_at = NOW(), last_activity_at = NOW()
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {
            "rating": body.rating,
            "fb": (body.feedback or "").strip() or None,
            "outc": outcome,
            "id": ticket_id,
        },
    )
    db.commit()
    return {"ok": True}


@router.post("/conversations/{conversation_id}/to-ticket")
def conversation_to_ticket(
    conversation_id: str,
    body: LinkConversationIn,
    user=Depends(require_permission("manage_support")),
    db: Session = Depends(get_db),
):
    conv = db.execute(
        text("SELECT * FROM support_conversations WHERE id = CAST(:id AS uuid)"),
        {"id": conversation_id},
    ).mappings().first()
    if not conv:
        raise HTTPException(404, "Conversation not found")
    if conv.get("ticket_id") and not body.ticket_id:
        return {"id": str(conv["ticket_id"]), "linked": True, "existing": True}
    if body.ticket_id:
        t = _load_ticket(db, body.ticket_id)
        if not t:
            raise HTTPException(404, "Ticket not found")
        db.execute(
            text(
                """
                UPDATE support_conversations
                SET ticket_id = CAST(:tid AS uuid), updated_at = NOW()
                WHERE id = CAST(:id AS uuid)
                """
            ),
            {"tid": body.ticket_id, "id": conversation_id},
        )
        db.execute(
            text(
                """
                UPDATE support_tickets
                SET conversation_id = CAST(:cid AS uuid), updated_at = NOW()
                WHERE id = CAST(:tid AS uuid)
                """
            ),
            {"cid": conversation_id, "tid": body.ticket_id},
        )
        if not conv.get("ticket_id"):
            _import_conversation(db, conversation_id, body.ticket_id, user)
        _add_event(
            db,
            ticket_id=body.ticket_id,
            actor=user,
            event_type="ticket_created",
            body="Live chat linked to ticket",
            visibility="internal",
            new=conversation_id,
        )
        db.commit()
        return {"id": body.ticket_id, "linked": True}
    first_msg = db.execute(
        text(
            """
            SELECT body FROM support_messages
            WHERE conversation_id = CAST(:id AS uuid)
            ORDER BY created_at ASC LIMIT 1
            """
        ),
        {"id": conversation_id},
    ).first()
    desc = (first_msg[0] if first_msg else conv.get("subject") or "Live chat conversation")
    if len(desc) < 10:
        desc = f"{desc} — converted from live chat"
    payload = TicketCreateIn(
        category=body.category or "other",
        subject=(body.subject or conv.get("subject") or "Live chat")[:200],
        description=desc[:5000],
        user_id=str(conv["customer_id"]),
        reporter_type="customer",
        contact_source="in_app_chat",
        priority=body.priority,
        conversation_id=conversation_id,
    )
    return create_ticket(payload, user, db)
