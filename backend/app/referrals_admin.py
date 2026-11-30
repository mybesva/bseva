"""Who referred whom, for admin lists and detail pages (read-only view of the referrals table).

A referral's role_scope is the referee's side: 'pujari' rows are pujari-to-pujari, 'customer' rows are
customer-to-customer. Each person has at most one referrer (referee_id is unique).
"""
from __future__ import annotations

from sqlalchemy import text
from sqlalchemy.orm import Session

SCOPES = ("pujari", "customer")


def _scope(scope: str) -> str:
    if scope not in SCOPES:
        raise ValueError(f"unknown referral scope: {scope}")
    return scope


def attach_referral_summary(db: Session, items: list[dict], scope: str) -> list[dict]:
    """Add referred_count and referred_by ({id, public_id, name} or None) to each user row."""
    scope = _scope(scope)
    ids = [str(item["id"]) for item in items if item.get("id")]
    for item in items:
        item["referred_count"] = 0
        item["referred_by"] = None
    if not ids:
        return items
    counts = {
        str(row[0]): int(row[1])
        for row in db.execute(
            text(
                """
                SELECT referrer_id, COUNT(*) FROM referrals
                WHERE role_scope = :scope AND referrer_id = ANY(CAST(:ids AS uuid[]))
                GROUP BY referrer_id
                """
            ),
            {"scope": scope, "ids": ids},
        )
    }
    referrers = {
        str(row["referee_id"]): {"id": str(row["id"]), "public_id": row["public_id"], "name": row["name"]}
        for row in db.execute(
            text(
                """
                SELECT r.referee_id, u.id, u.public_id, u.name FROM referrals r
                JOIN users u ON u.id = r.referrer_id
                WHERE r.role_scope = :scope AND r.referee_id = ANY(CAST(:ids AS uuid[]))
                """
            ),
            {"scope": scope, "ids": ids},
        ).mappings()
    }
    for item in items:
        key = str(item.get("id"))
        item["referred_count"] = counts.get(key, 0)
        item["referred_by"] = referrers.get(key)
    return items


def referral_details(db: Session, user_id: str, scope: str) -> dict:
    """The person who referred this user, and everyone this user referred (newest first)."""
    scope = _scope(scope)
    by = db.execute(
        text(
            """
            SELECT u.id, u.public_id, u.name FROM referrals r
            JOIN users u ON u.id = r.referrer_id
            WHERE r.role_scope = :scope AND r.referee_id = CAST(:id AS uuid)
            """
        ),
        {"scope": scope, "id": user_id},
    ).mappings().first()
    referred = db.execute(
        text(
            """
            SELECT u.id, u.public_id, u.name, u.role, r.status AS referral_status, r.created_at AS referred_at,
                   p.verification_status
            FROM referrals r
            JOIN users u ON u.id = r.referee_id
            LEFT JOIN pujari_profiles p ON p.user_id = u.id
            WHERE r.role_scope = :scope AND r.referrer_id = CAST(:id AS uuid)
            ORDER BY r.created_at DESC
            """
        ),
        {"scope": scope, "id": user_id},
    ).mappings().all()
    return {
        "referred_by": {"id": str(by["id"]), "public_id": by["public_id"], "name": by["name"]} if by else None,
        "referred": [
            {
                "id": str(r["id"]),
                "public_id": r["public_id"],
                "name": r["name"],
                "role": r["role"],
                "referral_status": r["referral_status"],
                "verification_status": r["verification_status"],
                "referred_at": r["referred_at"].isoformat() if r["referred_at"] else None,
            }
            for r in referred
        ],
    }
