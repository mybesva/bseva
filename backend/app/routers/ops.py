"""Support tickets, samagri, admin config, rewards listing."""
from __future__ import annotations

import json
from datetime import datetime
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.audit import write_audit
from app.security import hash_password
from app.db import get_db
from app.deps import current_user, require_roles
from app.domain import row_dict
from app.platform_config import get_all_settings, get_setting, set_setting
from app.sections import LOCKED_SETTINGS
from app.rbac import (
    ADMIN_ASSIGNABLE,
    catalog_payload,
    ensure_admin_permission,
    has_permission,
    is_super_admin,
    require_admin,
    require_any_permission,
    require_permission,
    require_super_admin,
    user_permissions,
)

router = APIRouter(tags=["ops"])


class SamagriItemIn(BaseModel):
    name: str
    description: str | None = None
    unit: str = "pcs"
    item_key: str | None = None
    active: bool = True
    translations: dict[str, str] | None = None  # lang -> name


class SamagriTranslationIn(BaseModel):
    language_code: str
    item_name: str
    notes: str | None = None


class ServiceSamagriIn(BaseModel):
    samagri_item_id: str
    required: bool = True
    optional: bool = False
    customer_provided: bool = False
    instructions: str | None = None
    sort_order: int = 0
    quantity: float | None = None
    unit: str | None = None
    category: str = "PUJA_SAMAGRI"
    provided_by: str = "CUSTOMER"
    notes: str | None = None
    active: bool = True
    qty_small: str | None = None
    qty_medium: str | None = None
    qty_large: str | None = None
    qty_grand: str | None = None
    scale_override: bool = False


class ServicePrepContentIn(BaseModel):
    language_code: str
    display_name: str | None = None
    short_description: str | None = None
    preparation_notes: str | None = None
    special_instructions: str | None = None
    prasadam_notes: str | None = None
    venue_notes: str | None = None
    disclaimer: str | None = None


class SamagriReviewIn(BaseModel):
    samagri_review_status: str  # UNVERIFIED | VERIFIED | NEEDS_REVIEW


class SettingIn(BaseModel):
    key: str
    value: object


class PermissionGrantIn(BaseModel):
    permissions: list[str]
    user_id: str | None = None  # optional; path param is authoritative


@router.get("/samagri/items")
def list_samagri(db: Session = Depends(get_db), user=Depends(current_user)):
    rows = db.execute(
        text(
            """
            SELECT si.*,
              (SELECT COUNT(*) FROM service_samagri ss
               WHERE ss.samagri_item_id = si.id AND COALESCE(ss.active, TRUE) = TRUE) AS service_count
            FROM samagri_items si
            WHERE si.active = TRUE
            ORDER BY si.name
            """
        )
    ).mappings().all()
    out = []
    for r in rows:
        d = row_dict(r)
        try:
            tr = db.execute(
                text(
                    """
                    SELECT language_code, item_name, notes
                    FROM samagri_item_translations
                    WHERE samagri_item_id = CAST(:id AS uuid)
                    """
                ),
                {"id": str(r["id"])},
            ).mappings().all()
            d["translations"] = {t["language_code"]: t["item_name"] for t in tr}
        except Exception:
            d["translations"] = {}
        out.append(d)
    return out


@router.post("/admin/samagri/items")
def create_samagri(body: SamagriItemIn, user=Depends(require_permission("manage_samagri")), db: Session = Depends(get_db)):
    iid = str(uuid4())
    db.execute(
        text(
            """
            INSERT INTO samagri_items (id, name, description, unit, default_unit, item_key, active)
            VALUES (CAST(:id AS uuid), :n, :d, :u, :u, :k, :a)
            """
        ),
        {
            "id": iid,
            "n": body.name,
            "d": body.description,
            "u": body.unit,
            "k": body.item_key,
            "a": body.active,
        },
    )
    # Always seed English translation; optional hi/te from body.translations
    langs = {"en": body.name}
    if body.translations:
        langs.update({k: v for k, v in body.translations.items() if v})
    for lang, name in langs.items():
        try:
            db.execute(
                text(
                    """
                    INSERT INTO samagri_item_translations (samagri_item_id, language_code, item_name)
                    VALUES (CAST(:id AS uuid), :lang, :name)
                    ON CONFLICT (samagri_item_id, language_code) DO UPDATE SET item_name = EXCLUDED.item_name
                    """
                ),
                {"id": iid, "lang": lang, "name": name},
            )
        except Exception:
            break
    db.commit()
    return {"id": iid}


@router.put("/admin/samagri/items/{item_id}")
def update_samagri(
    item_id: UUID,
    body: SamagriItemIn,
    user=Depends(require_permission("manage_samagri")),
    db: Session = Depends(get_db),
):
    name = body.name.strip()
    if not name:
        raise HTTPException(400, "Enter the item name")
    key = (body.item_key or "").strip() or None
    params = {"id": str(item_id), "n": name, "d": body.description, "u": body.unit, "k": key}
    if key and db.execute(
        text("SELECT 1 FROM samagri_items WHERE item_key = :k AND id <> CAST(:id AS uuid)"), params
    ).first():
        raise HTTPException(400, "Another item already uses this item key")
    row = db.execute(
        text(
            """
            UPDATE samagri_items
            SET name = :n, description = :d, unit = :u, default_unit = :u, item_key = :k
            WHERE id = CAST(:id AS uuid) AND active = TRUE
            RETURNING id
            """
        ),
        params,
    ).first()
    if not row:
        raise HTTPException(404, "Samagri item not found")
    for lang, value in {**(body.translations or {}), "en": name}.items():
        value = (value or "").strip()
        if value:
            db.execute(
                text(
                    """
                    INSERT INTO samagri_item_translations (samagri_item_id, language_code, item_name)
                    VALUES (CAST(:id AS uuid), :lang, :name)
                    ON CONFLICT (samagri_item_id, language_code) DO UPDATE SET item_name = EXCLUDED.item_name
                    """
                ),
                {"id": str(item_id), "lang": lang, "name": value},
            )
        else:
            db.execute(
                text("DELETE FROM samagri_item_translations WHERE samagri_item_id = CAST(:id AS uuid) AND language_code = :lang"),
                {"id": str(item_id), "lang": lang},
            )
    write_audit(db, str(user["id"]), "samagri_item_updated", "samagri_item", str(item_id))
    db.commit()
    return {"ok": True}


@router.delete("/admin/samagri/items/{item_id}")
def delete_samagri(
    item_id: UUID,
    user=Depends(require_permission("manage_samagri")),
    db: Session = Depends(get_db),
):
    """Hidden, not erased: every puja and preparation list reads active items only."""
    row = db.execute(
        text("UPDATE samagri_items SET active = FALSE, item_key = NULL WHERE id = CAST(:id AS uuid) AND active = TRUE RETURNING id"),
        {"id": str(item_id)},
    ).first()
    if not row:
        raise HTTPException(404, "Samagri item not found")
    write_audit(db, str(user["id"]), "samagri_item_deleted", "samagri_item", str(item_id))
    db.commit()
    return {"ok": True}


@router.put("/admin/samagri/items/{item_id}/translations")
def upsert_samagri_translation(
    item_id: str,
    body: SamagriTranslationIn,
    user=Depends(require_permission("manage_samagri")),
    db: Session = Depends(get_db),
):
    db.execute(
        text(
            """
            INSERT INTO samagri_item_translations (samagri_item_id, language_code, item_name, notes)
            VALUES (CAST(:id AS uuid), :lang, :name, :notes)
            ON CONFLICT (samagri_item_id, language_code) DO UPDATE SET
              item_name = EXCLUDED.item_name, notes = EXCLUDED.notes
            """
        ),
        {"id": item_id, "lang": body.language_code, "name": body.item_name, "notes": body.notes},
    )
    db.commit()
    return {"ok": True}


@router.post("/admin/services/{service_id}/samagri")
def link_samagri(service_id: str, body: ServiceSamagriIn, user=Depends(require_permission("manage_samagri")), db: Session = Depends(get_db)):
    provided_by = (body.provided_by or "CUSTOMER").upper()
    customer_provided = body.customer_provided if body.customer_provided else provided_by == "CUSTOMER"
    db.execute(
        text(
            """
            INSERT INTO service_samagri (
              service_id, samagri_item_id, required, optional, customer_provided, instructions, sort_order,
              quantity, unit, category, provided_by, notes, active,
              qty_small, qty_medium, qty_large, qty_grand, scale_override
            ) VALUES (
              CAST(:s AS uuid), CAST(:i AS uuid), :req, :opt, :cp, :ins, :ord,
              :qty, :unit, :cat, :prov, :notes, :act,
              :qs, :qm, :ql, :qg, :so
            )
            ON CONFLICT (service_id, samagri_item_id) DO UPDATE SET
              required = EXCLUDED.required, optional = EXCLUDED.optional,
              customer_provided = EXCLUDED.customer_provided, instructions = EXCLUDED.instructions,
              sort_order = EXCLUDED.sort_order, quantity = EXCLUDED.quantity, unit = EXCLUDED.unit,
              category = EXCLUDED.category, provided_by = EXCLUDED.provided_by,
              notes = EXCLUDED.notes, active = EXCLUDED.active,
              qty_small = EXCLUDED.qty_small, qty_medium = EXCLUDED.qty_medium,
              qty_large = EXCLUDED.qty_large, qty_grand = EXCLUDED.qty_grand,
              scale_override = EXCLUDED.scale_override
            """
        ),
        {
            "s": service_id,
            "i": body.samagri_item_id,
            "req": body.required,
            "opt": body.optional,
            "cp": customer_provided,
            "ins": body.instructions,
            "ord": body.sort_order,
            "qty": body.quantity,
            "unit": body.unit,
            "cat": (body.category or "PUJA_SAMAGRI").upper(),
            "prov": provided_by,
            "notes": body.notes,
            "act": body.active,
            "qs": body.qty_small,
            "qm": body.qty_medium,
            "ql": body.qty_large,
            "qg": body.qty_grand,
            "so": bool(body.scale_override),
        },
    )
    db.commit()
    return {"ok": True}


@router.delete("/admin/services/{service_id}/samagri/{samagri_item_id}")
def unlink_samagri(
    service_id: str, samagri_item_id: str, user=Depends(require_permission("manage_samagri")), db: Session = Depends(get_db)
):
    """Remove one item from a puja's Samagri list (the item stays in the Samagri catalogue)."""
    res = db.execute(
        text(
            "DELETE FROM service_samagri WHERE service_id = CAST(:s AS uuid) AND samagri_item_id = CAST(:i AS uuid)"
        ),
        {"s": service_id, "i": samagri_item_id},
    )
    if not res.rowcount:
        raise HTTPException(404, "This item is not in the puja's Samagri list")
    write_audit(db, str(user["id"]), "service_samagri_removed", "service", service_id, reason=samagri_item_id)
    db.commit()
    return {"ok": True}


class ServiceSamagriBulkIn(BaseModel):
    samagri_item_ids: list[str] = Field(min_length=1, max_length=500)
    action: str


# What each bulk action changes on the selected rows; other fields (quantities per size, notes) stay as they are.
_BULK_SAMAGRI_SET = {
    "move_to_kit": "provided_by = 'BSEVA', customer_provided = FALSE",
    "move_to_customer": "provided_by = 'CUSTOMER', customer_provided = TRUE",
    "set_optional": "optional = TRUE, required = FALSE",
    "set_required": "optional = FALSE, required = TRUE",
}


@router.post("/admin/services/{service_id}/samagri/bulk")
def bulk_samagri(
    service_id: UUID,
    body: ServiceSamagriBulkIn,
    user=Depends(require_permission("manage_samagri")),
    db: Session = Depends(get_db),
):
    """Move, mark or remove many items of one puja's Samagri list in one step."""
    action = (body.action or "").strip().lower()
    try:
        ids = sorted({str(UUID(i)) for i in body.samagri_item_ids})
    except ValueError:
        raise HTTPException(400, "Pick items from this puja's list") from None
    params = {"s": str(service_id), "ids": ids}
    where = "service_id = CAST(:s AS uuid) AND samagri_item_id = ANY(CAST(:ids AS uuid[]))"
    if action == "remove":
        res = db.execute(text(f"DELETE FROM service_samagri WHERE {where}"), params)
    elif action in _BULK_SAMAGRI_SET:
        res = db.execute(text(f"UPDATE service_samagri SET {_BULK_SAMAGRI_SET[action]} WHERE {where}"), params)
    else:
        raise HTTPException(400, "Unknown action")
    write_audit(db, str(user["id"]), f"service_samagri_bulk_{action}", "service", str(service_id), reason=f"{res.rowcount} items")
    db.commit()
    return {"ok": True, "updated": res.rowcount}


class SamagriImportRow(BaseModel):
    row: int | None = None
    item_name: str = ""
    item_name_te: str | None = None
    qty: str = ""
    unit: str | None = None
    provided_by: str = ""
    optional: bool = False


class ServiceSamagriImportIn(BaseModel):
    rows: list[SamagriImportRow] = Field(max_length=400)
    replace: bool = False
    dry_run: bool = True


def _norm_name(value: str | None) -> str:
    return " ".join((value or "").split()).casefold()


def _qty_number(qty: str) -> float | None:
    import re

    m = re.match(r"\s*(\d+(?:\.\d+)?)", qty or "")
    return float(m.group(1)) if m else None


@router.post("/admin/services/{service_id}/samagri/import")
def import_samagri(
    service_id: UUID,
    body: ServiceSamagriImportIn,
    user=Depends(require_permission("manage_samagri")),
    db: Session = Depends(get_db),
):
    """Load a puja's Samagri list from the filled Excel template (rows already read by the admin site).

    dry_run=True only reports what would happen. Items are matched to the Samagri catalogue by English name
    (or Telugu name); names not in the catalogue are added to it. replace=True also removes items of this puja
    that are not in the file.
    """
    sid = str(service_id)
    if not db.execute(text("SELECT 1 FROM services WHERE id = CAST(:s AS uuid)"), {"s": sid}).first():
        raise HTTPException(404, "Service not found")

    errors: list[str] = []
    # Shown in yellow: the admin can still save (a row with no name is left out; some items need no quantity).
    warnings: list[str] = []
    skipped_rows: list[int] = []  # no item name: not saved
    no_quantity: list[dict] = []  # saved without a quantity
    seen: dict[str, int] = {}
    clean_rows = []
    for i, r in enumerate(body.rows, 1):
        n = r.row or i
        name = " ".join(r.item_name.split())
        qty = " ".join(r.qty.split())
        who = r.provided_by.strip().upper()
        if not name:
            warnings.append(f"Row {n}: no item name, so this row is left out")
            skipped_rows.append(n)
            continue
        if len(name) > 120 or len(qty) > 40 or len(r.unit or "") > 30 or len(r.item_name_te or "") > 120:
            errors.append(f"Row {n}: {name[:40]} has a value that is too long")
            continue
        if not qty:
            # Some items need no quantity (e.g. clothes): saved without one.
            warnings.append(f"Row {n}: no quantity for {name} (saved without a quantity)")
            no_quantity.append({"row": n, "item_name": name})
        if who not in ("BSEVA", "CUSTOMER"):
            errors.append(f"Row {n}: Who Provides must be B-Seva Kit or Customer Arranges ({name})")
            continue
        key = _norm_name(name)
        if key in seen:
            errors.append(f"Row {n}: {name} is already on row {seen[key]}")
            continue
        seen[key] = n
        clean_rows.append({"row": n, "name": name, "te": " ".join((r.item_name_te or "").split()) or None,
                           "qty": qty, "unit": (r.unit or "").strip() or None, "who": who, "optional": r.optional})
    if not clean_rows and not errors:
        errors.append("The file has no items")

    catalogue = db.execute(
        text(
            """
            SELECT si.id::text AS id, si.name,
                   (SELECT item_name FROM samagri_item_translations t
                    WHERE t.samagri_item_id = si.id AND t.language_code = 'te') AS te
            FROM samagri_items si WHERE si.active = TRUE
            """
        )
    ).mappings().all()
    by_en = {_norm_name(c["name"]): c for c in catalogue}
    by_te: dict[str, dict] = {}
    for c in catalogue:
        if c["te"]:
            by_te.setdefault(_norm_name(c["te"]), c)
    current = {
        r["samagri_item_id"]: r
        for r in db.execute(
            text(
                """
                SELECT samagri_item_id::text AS samagri_item_id, qty_small, unit, provided_by, optional
                FROM service_samagri WHERE service_id = CAST(:s AS uuid)
                """
            ),
            {"s": sid},
        ).mappings().all()
    }

    plan = []
    for r in clean_rows:
        match = by_en.get(_norm_name(r["name"])) or (by_te.get(_norm_name(r["te"])) if r["te"] else None)
        item_id = match["id"] if match else None
        if not item_id:
            action = "new_item"
        elif item_id not in current:
            action = "add"
        else:
            cur = current[item_id]
            same = (
                str(cur["qty_small"] or "") == r["qty"]
                and (cur["unit"] or None) == r["unit"]
                and str(cur["provided_by"] or "").upper() == r["who"]
                and bool(cur["optional"]) == r["optional"]
            )
            action = "same" if same else "update"
        plan.append({**r, "samagri_item_id": item_id, "matched_name": match["name"] if match else None, "action": action})
    keep = {p["samagri_item_id"] for p in plan if p["samagri_item_id"]}
    removing = [i for i in current if i not in keep] if body.replace else []

    summary = {
        "items": len(plan),
        "new_items": sum(p["action"] == "new_item" for p in plan),
        "added": sum(p["action"] in ("new_item", "add") for p in plan),
        "updated": sum(p["action"] == "update" for p in plan),
        "unchanged": sum(p["action"] == "same" for p in plan),
        "removed": len(removing),
    }
    result = {
        "ok": not errors,
        "dry_run": body.dry_run,
        "errors": errors,
        "warnings": warnings,
        "skipped_rows": skipped_rows,
        "no_quantity": no_quantity,
        "summary": summary,
        "rows": [
            {"row": p["row"], "item_name": p["name"], "matched_name": p["matched_name"], "qty": p["qty"],
             "unit": p["unit"], "provided_by": p["who"], "optional": p["optional"], "action": p["action"]}
            for p in plan
        ],
    }
    if body.dry_run:
        return result
    if errors:
        raise HTTPException(400, errors[0] if len(errors) == 1 else f"{errors[0]} (and {len(errors) - 1} more)")

    for order, p in enumerate(plan, 1):
        item_id = p["samagri_item_id"]
        if not item_id:
            item_id = str(uuid4())
            db.execute(
                text(
                    """
                    INSERT INTO samagri_items (id, name, unit, default_unit, active)
                    VALUES (CAST(:id AS uuid), :n, :u, :u, TRUE)
                    """
                ),
                {"id": item_id, "n": p["name"], "u": p["unit"]},
            )
            db.execute(
                text(
                    """
                    INSERT INTO samagri_item_translations (samagri_item_id, language_code, item_name)
                    VALUES (CAST(:id AS uuid), 'en', :n)
                    ON CONFLICT (samagri_item_id, language_code) DO NOTHING
                    """
                ),
                {"id": item_id, "n": p["name"]},
            )
        if p["te"]:
            # Fill a missing Telugu name; an existing one is kept (it may already be reviewed).
            db.execute(
                text(
                    """
                    INSERT INTO samagri_item_translations (samagri_item_id, language_code, item_name)
                    VALUES (CAST(:id AS uuid), 'te', :n)
                    ON CONFLICT (samagri_item_id, language_code) DO NOTHING
                    """
                ),
                {"id": item_id, "n": p["te"]},
            )
        db.execute(
            text(
                """
                INSERT INTO service_samagri (
                  service_id, samagri_item_id, required, optional, customer_provided, sort_order,
                  quantity, unit, category, provided_by, active, qty_small
                ) VALUES (
                  CAST(:s AS uuid), CAST(:i AS uuid), :req, :opt, :cp, :ord,
                  :qty, :unit, 'PUJA_SAMAGRI', :prov, TRUE, :qs
                )
                ON CONFLICT (service_id, samagri_item_id) DO UPDATE SET
                  required = EXCLUDED.required, optional = EXCLUDED.optional,
                  customer_provided = EXCLUDED.customer_provided, sort_order = EXCLUDED.sort_order,
                  quantity = EXCLUDED.quantity, unit = EXCLUDED.unit, provided_by = EXCLUDED.provided_by,
                  active = TRUE, qty_small = EXCLUDED.qty_small
                """
            ),
            {"s": sid, "i": item_id, "req": not p["optional"], "opt": p["optional"], "cp": p["who"] == "CUSTOMER",
             "ord": order, "qty": _qty_number(p["qty"]), "unit": p["unit"], "prov": p["who"], "qs": p["qty"] or None},
        )
    if removing:
        db.execute(
            text("DELETE FROM service_samagri WHERE service_id = CAST(:s AS uuid) AND samagri_item_id = ANY(CAST(:ids AS uuid[]))"),
            {"s": sid, "ids": removing},
        )
    write_audit(
        db, str(user["id"]), "service_samagri_imported", "service", sid,
        reason=f"{summary['items']} items, {summary['new_items']} new, {summary['removed']} removed",
    )
    db.commit()
    return result


@router.get("/services/{service_id}/samagri")
def service_samagri(
    service_id: str,
    request: Request,
    lang: str | None = None,
    db: Session = Depends(get_db),
):
    from app.i18n import resolve_request_lang

    code = resolve_request_lang(lang, request)
    rows = db.execute(
        text(
            """
            SELECT ss.*, COALESCE(sit.item_name, si.name) AS name,
                   si.unit AS item_unit, si.item_key,
                   si.description AS item_description
            FROM service_samagri ss
            JOIN samagri_items si ON si.id = ss.samagri_item_id
            LEFT JOIN samagri_item_translations sit
              ON sit.samagri_item_id = si.id AND sit.language_code = :lang
            WHERE ss.service_id = CAST(:s AS uuid) AND si.active = TRUE
              AND COALESCE(ss.active, TRUE) = TRUE
            ORDER BY ss.sort_order, si.name
            """
        ),
        {"s": service_id, "lang": code},
    ).mappings().all()
    return [row_dict(r) for r in rows]


@router.get("/services/{service_id}/preparation")
def service_preparation_public(
    service_id: str,
    request: Request,
    lang: str | None = None,
    db: Session = Depends(get_db),
):
    """Typical preparation preview — VERIFIED content only for customers."""
    from app.i18n import resolve_request_lang
    from app.preparation import build_preparation_view, load_service_preparation_master

    code = resolve_request_lang(lang, request)
    master = load_service_preparation_master(db, service_id, code)
    if not master.get("ok"):
        raise HTTPException(404, "Service not found")
    # Public: assume no package purchased → customer-arrange heavy view
    view = build_preparation_view(master, samagri_purchased=False, lang=code)
    view["review_status"] = (master.get("service") or {}).get("samagri_review_status")
    return view


@router.get("/services/{service_id}/samagri-list/pdf")
def service_samagri_list_pdf(service_id: UUID, db: Session = Depends(get_db)):
    """The puja's complete samagri list to download before booking (English)."""
    from fastapi.responses import Response

    from app.samagri_pdf import service_samagri_pdf

    result = service_samagri_pdf(db, str(service_id))
    if not result:
        raise HTTPException(404, "The samagri list for this puja is not ready yet")
    name, data = result
    return Response(
        content=data, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{name}"'}
    )


@router.get("/admin/services/{service_id}/preparation-content")
def get_prep_content(service_id: str, user=Depends(require_any_permission("view_samagri", "manage_samagri", "view_services")), db: Session = Depends(get_db)):
    rows = db.execute(
        text("SELECT * FROM service_preparation_content WHERE service_id = CAST(:id AS uuid) ORDER BY language_code"),
        {"id": service_id},
    ).mappings().all()
    return [row_dict(r) for r in rows]


@router.put("/admin/services/{service_id}/preparation-content")
def upsert_prep_content(
    service_id: str,
    body: ServicePrepContentIn,
    user=Depends(require_permission("manage_samagri")),
    db: Session = Depends(get_db),
):
    db.execute(
        text(
            """
            INSERT INTO service_preparation_content (
              service_id, language_code, display_name, short_description,
              preparation_notes, special_instructions, prasadam_notes, venue_notes, disclaimer
            ) VALUES (
              CAST(:sid AS uuid), :lang, :dn, :sd, :pn, :si, :pr, :vn, :disc
            )
            ON CONFLICT (service_id, language_code) DO UPDATE SET
              display_name = EXCLUDED.display_name,
              short_description = EXCLUDED.short_description,
              preparation_notes = EXCLUDED.preparation_notes,
              special_instructions = EXCLUDED.special_instructions,
              prasadam_notes = EXCLUDED.prasadam_notes,
              venue_notes = EXCLUDED.venue_notes,
              disclaimer = EXCLUDED.disclaimer,
              updated_at = NOW()
            """
        ),
        {
            "sid": service_id,
            "lang": body.language_code,
            "dn": body.display_name,
            "sd": body.short_description,
            "pn": body.preparation_notes,
            "si": body.special_instructions,
            "pr": body.prasadam_notes,
            "vn": body.venue_notes,
            "disc": body.disclaimer,
        },
    )
    db.commit()
    return {"ok": True}


@router.patch("/admin/services/{service_id}/samagri-review")
def set_samagri_review(
    service_id: str,
    body: SamagriReviewIn,
    user=Depends(require_permission("manage_samagri")),
    db: Session = Depends(get_db),
):
    st = (body.samagri_review_status or "").upper()
    if st not in ("UNVERIFIED", "VERIFIED", "NEEDS_REVIEW"):
        raise HTTPException(400, "Invalid review status")
    db.execute(
        text(
            """
            UPDATE services SET
              samagri_review_status = :st,
              samagri_last_reviewed_at = CASE WHEN :st = 'VERIFIED' THEN NOW() ELSE samagri_last_reviewed_at END,
              updated_at = NOW()
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"st": st, "id": service_id},
    )
    db.commit()
    return {"ok": True, "samagri_review_status": st}


@router.get("/admin/config")
def admin_config(user=Depends(require_permission("manage_config")), db: Session = Depends(get_db)):
    from app.customer_wallet import customer_wallet_enabled

    out = get_all_settings(db)
    # Shown as it is in effect (automatic default: off wherever online payment works).
    out["customer_wallet_enabled"] = customer_wallet_enabled(db)
    return {k: v for k, v in out.items() if k not in LOCKED_SETTINGS and k != "food_commission_percent"}


@router.put("/admin/config")
def update_config(body: SettingIn, user=Depends(require_permission("manage_config")), db: Session = Depends(get_db)):
    super_only = body.key.startswith("reschedule_") or body.key in (
        "bseva_whatsapp_number", "support_phone", "support_email", "settlement_payout_mode",
        "payout_require_verified_details",
    )
    if super_only and not is_super_admin(user):
        raise HTTPException(403, "Super Admin only")
    if body.key in ("app_versions", "app_versions_live"):
        raise HTTPException(400, "Change app versions on the App Versions page")
    if body.key in LOCKED_SETTINGS or body.key == "food_commission_percent":
        raise HTTPException(400, "Change this on the News & Food pages")
    if body.key == "settlement_payout_mode" and body.value not in ("wallet", "bank"):
        raise HTTPException(400, 'Settlement payout mode must be "wallet" or "bank"')
    if body.key == "customer_wallet_enabled":
        if not is_super_admin(user):
            raise HTTPException(403, "Super Admin only")
        if not isinstance(body.value, bool):
            raise HTTPException(400, "Customer wallet must be on (true) or off (false)")
        if body.value is False:
            from app.payments.providers import active_gateway

            if not active_gateway():
                raise HTTPException(400, "Set up the online payment gateway before switching the customer wallet off.")
    if body.key == "pay_inside_app_enabled" and not isinstance(body.value, bool):
        raise HTTPException(400, "Pay inside the app must be on (true) or off (false)")
    if body.key == "customer_fee_gateway" and body.value not in ("auto", "cashfree", "razorpay"):
        raise HTTPException(400, 'Fee gateway must be "auto", "cashfree" or "razorpay"')
    if body.key in ("payment_gateway_fee_percent", "cashfree_fee_percent"):
        try:
            pct = float(body.value)
        except (TypeError, ValueError):
            raise HTTPException(400, "Enter the fee as a percentage, e.g. 2") from None
        if not 0 <= pct <= 10:
            raise HTTPException(400, "The gateway fee must be between 0 and 10 percent")
    if body.key in ("payment_gateway_name", "cashfree_fee_name") and not str(body.value or "").strip():
        raise HTTPException(400, "Enter the name shown on invoices")
    if body.key in ("booking_slot_start", "booking_slot_end", "booking_slot_minutes"):
        from app.booking_slots import check_slot_setting

        try:
            body.value = check_slot_setting(db, body.key, body.value)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None
    set_setting(db, body.key, body.value, str(user["id"]))
    write_audit(db, str(user["id"]), "config_update", "platform_settings", body.key)
    db.commit()
    return {"ok": True, "key": body.key, "value": body.value}


@router.get("/admin/permissions/catalog")
def permission_catalog(user=Depends(require_super_admin)):
    return catalog_payload()


@router.get("/admin/me/permissions")
def my_permissions(user=Depends(require_admin), db: Session = Depends(get_db)):
    return {
        "role": user["role"],
        "is_super_admin": is_super_admin(user),
        "permissions": user_permissions(db, user),
    }


@router.put("/admin/users/{user_id}/permissions")
def grant_permissions(user_id: str, body: PermissionGrantIn, user=Depends(require_super_admin), db: Session = Depends(get_db)):
    target = db.execute(text("SELECT role FROM users WHERE id = CAST(:id AS uuid)"), {"id": user_id}).first()
    if not target:
        raise HTTPException(404, "Admin not found")
    if target[0] != "admin":
        raise HTTPException(400, "Permissions can only be assigned to Admin accounts (Super Admins have full access)")
    requested = list(dict.fromkeys(body.permissions))
    invalid = [p for p in requested if p not in ADMIN_ASSIGNABLE]
    if invalid:
        raise HTTPException(400, f"Not assignable to an Admin: {', '.join(invalid)}")
    db.execute(text("DELETE FROM admin_permissions WHERE user_id = CAST(:id AS uuid)"), {"id": user_id})
    for p in requested:
        db.execute(
            text(
                """
                INSERT INTO admin_permissions (user_id, permission, granted_by)
                VALUES (CAST(:u AS uuid), :p, CAST(:g AS uuid))
                ON CONFLICT DO NOTHING
                """
            ),
            {"u": user_id, "p": p, "g": user["id"]},
        )
    write_audit(db, str(user["id"]), f"permissions_set:{','.join(sorted(requested)) or 'none'}", "user", user_id)
    db.commit()
    return {"ok": True, "permissions": [p for p in ADMIN_ASSIGNABLE if p in requested]}


@router.post("/admin/users/{user_id}/promote-super")
def promote_super(user_id: str, user=Depends(require_admin), db: Session = Depends(get_db)):
    if user["role"] != "super_admin":
        # Allow first bootstrap: if no super_admin exists, admin can promote
        count = db.execute(text("SELECT COUNT(*) FROM users WHERE role = 'super_admin'")).scalar() or 0
        if count > 0:
            raise HTTPException(403, "Only super_admin can promote")
    db.execute(text("UPDATE users SET role = 'super_admin' WHERE id = CAST(:id AS uuid) AND role IN ('admin','super_admin')"), {"id": user_id})
    write_audit(db, str(user["id"]), "promote_super_admin", "user", user_id)
    db.commit()
    return {"ok": True}


@router.get("/wallet/rewards")
def my_rewards(user=Depends(current_user), db: Session = Depends(get_db)):
    rows = db.execute(
        text("SELECT * FROM reward_ledger WHERE user_id = CAST(:id AS uuid) ORDER BY created_at DESC"),
        {"id": user["id"]},
    ).mappings().all()
    return [row_dict(r) for r in rows]


@router.get("/invoices")
def my_invoices(user=Depends(current_user), db: Session = Depends(get_db)):
    if user["role"] in ("admin", "super_admin"):
        ensure_admin_permission(db, user, "view_invoices")
        rows = db.execute(text("SELECT * FROM invoices ORDER BY created_at DESC LIMIT 200")).mappings().all()
    else:
        rows = db.execute(
            text("SELECT * FROM invoices WHERE user_id = CAST(:id AS uuid) ORDER BY created_at DESC"),
            {"id": user["id"]},
        ).mappings().all()
    return [row_dict(r) for r in rows]


def _invoice_visible(db: Session, row, user) -> bool:
    """An invoice is visible only to the user it was issued to (and admins with view_invoices).
    Customer invoices contain the customer's billing details and payment breakdown, so the
    assigned Pujari must not see them."""
    if user["role"] in ("admin", "super_admin"):
        return has_permission(db, user, "view_invoices")
    return str(row["user_id"]) == str(user["id"])


@router.get("/invoices/{invoice_id}")
def get_invoice(invoice_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    row = db.execute(
        text("SELECT * FROM invoices WHERE CAST(id AS text) = :id OR invoice_number = :id"),
        {"id": invoice_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Invoice not found")
    if not _invoice_visible(db, row, user):
        raise HTTPException(403, "Not allowed")
    return row_dict(row)


@router.get("/invoices/{invoice_id}/html")
def invoice_html(invoice_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    from fastapi.responses import HTMLResponse
    from app.invoice_docs import render_invoice_html

    row = db.execute(
        text("SELECT * FROM invoices WHERE CAST(id AS text) = :id OR invoice_number = :id"),
        {"id": invoice_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Invoice not found")
    if not _invoice_visible(db, row, user):
        raise HTTPException(403, "Not allowed")
    return HTMLResponse(render_invoice_html(db, dict(row)))


@router.get("/invoices/{invoice_id}/pdf")
def invoice_pdf(invoice_id: str, user=Depends(current_user), db: Session = Depends(get_db)):
    from fastapi.responses import Response
    from app.invoice_docs import pdf_filename
    from app.invoice_pdf import render_invoice_pdf

    row = db.execute(
        text("SELECT * FROM invoices WHERE CAST(id AS text) = :id OR invoice_number = :id"),
        {"id": invoice_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Invoice not found")
    if not _invoice_visible(db, row, user):
        raise HTTPException(403, "Not allowed")
    try:
        data = render_invoice_pdf(dict(row), db=db)
    except Exception as e:
        raise HTTPException(500, f"Could not generate PDF: {e}") from e
    name = pdf_filename(str(row["invoice_number"]))
    return Response(
        content=data,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


@router.post("/invoices/{invoice_id}/resend")
def resend_invoice_email(invoice_id: str, user=Depends(require_permission("manage_invoices")), db: Session = Depends(get_db)):
    from app.invoice_docs import email_customer_invoice

    row = db.execute(
        text("SELECT * FROM invoices WHERE CAST(id AS text) = :id OR invoice_number = :id"),
        {"id": invoice_id},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Invoice not found")
    if row["invoice_type"] != "customer":
        raise HTTPException(400, "Only customer tax invoices can be emailed")
    result = email_customer_invoice(db, booking_id=str(row["booking_id"]))
    db.commit()
    if not result.get("ok"):
        raise HTTPException(400, result.get("error") or "Could not send invoice email")
    return {"ok": True, "status": result.get("status"), "to": result.get("to")}


@router.get("/admin/invoices")
def admin_list_invoices(
    q: str = "",
    invoice_type: str = "customer",
    user=Depends(require_permission("view_invoices")),
    db: Session = Depends(get_db),
):
    from app.invoice_docs import _ensure_invoice_schema

    _ensure_invoice_schema(db)
    params: dict = {"lim": 200}
    where = ["1=1"]
    if invoice_type and invoice_type != "all":
        where.append("i.invoice_type = :typ")
        params["typ"] = invoice_type
    if q.strip():
        where.append(
            """
            (
              i.invoice_number ILIKE :q
              OR CAST(i.booking_id AS text) ILIKE :q
              OR COALESCE(b.booking_number, '') ILIKE :q
              OR COALESCE(u.name, '') ILIKE :q
              OR COALESCE(u.email, '') ILIKE :q
            )
            """
        )
        params["q"] = f"%{q.strip()}%"
    rows = db.execute(
        text(
            f"""
            SELECT i.*, b.booking_number, u.name AS customer_name, u.email AS customer_email,
                   b.customer_platform_fee_paise, b.gateway_fee_paise, b.gateway_name
            FROM invoices i
            LEFT JOIN bookings b ON b.id = i.booking_id
            LEFT JOIN users u ON u.id = i.user_id
            WHERE {' AND '.join(where)}
            ORDER BY i.created_at DESC
            LIMIT :lim
            """
        ),
        params,
    ).mappings().all()
    return [_with_tax_flags(row_dict(r)) for r in rows]


def _with_tax_flags(row: dict) -> dict:
    snap = row.get("snapshot")
    if isinstance(snap, str):
        snap = json.loads(snap or "{}")
    row["tax_flags"] = ((snap or {}).get("tax") or {}).get("flags") or []
    return row


class ReferralApplyIn(BaseModel):
    code: str = Field(default="", max_length=40)
    referral_code: str | None = Field(default=None, max_length=40)

    def resolved_code(self) -> str:
        return (self.code or self.referral_code or "").strip()


@router.get("/customer/referral-code")
def customer_referral_code(user=Depends(require_roles("customer")), db: Session = Depends(get_db)):
    from app.referrals import ensure_customer_referral_code, list_my_referrals

    code = ensure_customer_referral_code(db, str(user["id"]))
    db.commit()
    linked = db.execute(
        text("SELECT code, status, role_scope FROM referrals WHERE referee_id = CAST(:id AS uuid)"),
        {"id": user["id"]},
    ).mappings().first()
    return {
        "referral_code": code,
        "applied": row_dict(linked) if linked else None,
        "my_referrals": list_my_referrals(db, str(user["id"])),
    }


@router.post("/referrals/apply")
def apply_referral(body: ReferralApplyIn, user=Depends(current_user), db: Session = Depends(get_db)):
    from app.referrals import apply_referral_code

    code = body.resolved_code()
    if not code:
        raise HTTPException(400, "Referral code is required")
    if len(code) < 3:
        raise HTTPException(400, "Referral code must be at least 3 characters")
    out = apply_referral_code(db, str(user["id"]), code)
    db.commit()
    return out


@router.get("/admin/admins")
def list_admins(user=Depends(require_super_admin), db: Session = Depends(get_db)):
    rows = db.execute(
        text(
            """
            SELECT id, name, email, phone, role, blocked, created_at
            FROM users WHERE role IN ('admin', 'super_admin')
            ORDER BY role DESC, name
            """
        )
    ).mappings().all()
    out = []
    for r in rows:
        perms = user_permissions(db, dict(r))
        d = row_dict(r)
        d["permissions"] = perms
        out.append(d)
    return out


class AdminAccountIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    email: EmailStr
    phone: str = Field(min_length=10, max_length=15)
    password: str = Field(min_length=8, max_length=128)


class AdminPasswordIn(BaseModel):
    new_password: str = Field(min_length=8, max_length=128)


class AdminStatusIn(BaseModel):
    disabled: bool


def _admin_target(db: Session, admin_id: str) -> None:
    role = db.execute(text("SELECT role FROM users WHERE id = CAST(:id AS uuid)"), {"id": admin_id}).scalar()
    if role is None:
        raise HTTPException(404, "Admin not found")
    if role != "admin":
        raise HTTPException(400, "This action is only for Admin accounts, not Super Admins")


@router.post("/admin/admins")
def create_admin(body: AdminAccountIn, user=Depends(require_super_admin), db: Session = Depends(get_db)):
    email = str(body.email).strip().lower()
    phone = body.phone.strip()
    if db.execute(
        text("SELECT 1 FROM users WHERE lower(email) = :e OR phone = :p"), {"e": email, "p": phone}
    ).first():
        raise HTTPException(400, "Email or phone already registered")
    admin_id = str(uuid4())
    db.execute(
        text(
            """
            INSERT INTO users (id, name, email, phone, password_hash, role, preferred_language, calendar_preference, phone_verified)
            VALUES (CAST(:id AS uuid), :name, :email, :phone, :pw, 'admin', 'en', 'solar', TRUE)
            """
        ),
        {"id": admin_id, "name": body.name.strip(), "email": email, "phone": phone, "pw": hash_password(body.password)},
    )
    write_audit(db, str(user["id"]), "admin_created", "user", admin_id)
    db.commit()
    return {"ok": True, "id": admin_id}


@router.put("/admin/admins/{admin_id}/password")
def set_admin_password(admin_id: str, body: AdminPasswordIn, user=Depends(require_super_admin), db: Session = Depends(get_db)):
    _admin_target(db, admin_id)
    db.execute(
        text("UPDATE users SET password_hash = :pw, updated_at = NOW() WHERE id = CAST(:id AS uuid)"),
        {"pw": hash_password(body.new_password), "id": admin_id},
    )
    write_audit(db, str(user["id"]), "admin_password_changed", "user", admin_id)
    db.commit()
    return {"ok": True}


@router.put("/admin/admins/{admin_id}/status")
def set_admin_status(admin_id: str, body: AdminStatusIn, user=Depends(require_super_admin), db: Session = Depends(get_db)):
    _admin_target(db, admin_id)
    db.execute(
        text(
            """
            UPDATE users SET blocked = :b,
              blocked_at = CASE WHEN :b THEN NOW() ELSE NULL END,
              blocked_by = CASE WHEN :b THEN CAST(:by AS uuid) ELSE NULL END,
              block_reason = NULL,
              updated_at = NOW()
            WHERE id = CAST(:id AS uuid)
            """
        ),
        {"b": body.disabled, "by": str(user["id"]), "id": admin_id},
    )
    write_audit(db, str(user["id"]), "admin_disabled" if body.disabled else "admin_enabled", "user", admin_id)
    db.commit()
    return {"ok": True, "disabled": body.disabled}


# --- Head Pujari ---

class HeadAssignIn(BaseModel):
    is_head_pujari: bool = True
    scope_cities: list[str] = []


class HeadRatingIn(BaseModel):
    pujari_id: str
    stars: int = Field(ge=1, le=5)
    comments: str = Field(min_length=5)
    booking_id: str | None = None


@router.post("/admin/pujaris/{pujari_id}/head")
def assign_head_pujari(pujari_id: str, body: HeadAssignIn, user=Depends(require_permission("approve_pujaris")), db: Session = Depends(get_db)):
    import json

    exists = db.execute(text("SELECT 1 FROM pujari_profiles WHERE user_id = CAST(:id AS uuid)"), {"id": pujari_id}).first()
    if not exists:
        raise HTTPException(404, "Pujari not found")
    db.execute(
        text(
            """
            UPDATE pujari_profiles
            SET is_head_pujari = :h, head_scope_cities = CAST(:c AS jsonb)
            WHERE user_id = CAST(:id AS uuid)
            """
        ),
        {"h": body.is_head_pujari, "c": json.dumps(body.scope_cities or []), "id": pujari_id},
    )
    if body.is_head_pujari:
        db.execute(text("UPDATE users SET role = 'head_pujari' WHERE id = CAST(:id AS uuid) AND role IN ('pujari','head_pujari')"), {"id": pujari_id})
        from app.referrals import ensure_pujari_referral_code

        ensure_pujari_referral_code(db, pujari_id)
    else:
        db.execute(text("UPDATE users SET role = 'pujari' WHERE id = CAST(:id AS uuid) AND role = 'head_pujari'"), {"id": pujari_id})
    write_audit(db, str(user["id"]), "assign_head_pujari", "pujari", pujari_id)
    db.commit()
    return {"ok": True, "is_head_pujari": body.is_head_pujari}


def _resolve_pujari_user_id(db: Session, raw: str) -> str:
    """Accept UUID or email/phone/name lookup for head assessments."""
    from app.validation_rules import is_uuid

    key = (raw or "").strip()
    if not key:
        raise HTTPException(400, "Pujari user ID is required")
    if is_uuid(key):
        row = db.execute(
            text(
                """
                SELECT id FROM users
                WHERE id = CAST(:id AS uuid) AND role IN ('pujari', 'head_pujari')
                """
            ),
            {"id": key},
        ).mappings().first()
        if not row:
            raise HTTPException(404, "Pujari not found for that user ID")
        return str(row["id"])
    # Numeric legacy display ids are not used — look up by email/phone/name instead
    row = db.execute(
        text(
            """
            SELECT id FROM users
            WHERE role IN ('pujari', 'head_pujari')
              AND (
                lower(email) = lower(:q)
                OR phone = :q
                OR lower(name) = lower(:q)
              )
            ORDER BY created_at
            LIMIT 1
            """
        ),
        {"q": key},
    ).mappings().first()
    if not row:
        raise HTTPException(
            400,
            "Enter the pujari's UUID, email, or phone — numeric IDs like '2' are not supported",
        )
    return str(row["id"])


def require_head_pujari(user=Depends(require_roles("head_pujari")), db: Session = Depends(get_db)):
    active = db.execute(
        text("SELECT is_head_pujari FROM pujari_profiles WHERE user_id = CAST(:id AS uuid)"),
        {"id": user["id"]},
    ).scalar()
    if not active:
        raise HTTPException(403, "Not a Head Pujari")
    return user


def _without_bank_details(profile: dict) -> dict:
    """Bank and UPI details stay with Admin; the Head Pujari brief covers everything else."""
    return {k: v for k, v in profile.items() if not k.startswith(("bank_", "upi_"))}


# The directory reuses the Admin read endpoints. These routes are GET only, so a Head Pujari has
# no way to approve, edit or delete; every /admin write keeps its own permission check.
@router.get("/head/pujari-directory")
def head_pujari_directory(
    status: str | None = None,
    q: str | None = None,
    sort_by: str | None = Query(None, alias="sort"),
    sort_dir: str | None = Query(None, alias="dir"),
    page: int = Query(1, ge=1),
    page_size: int = Query(10, ge=1, le=100),
    user=Depends(require_head_pujari),
    db: Session = Depends(get_db),
):
    from app.routers.admin import list_pujaris

    out = list_pujaris(
        status=status, blocked=None, q=q, sort_by=sort_by, sort_dir=sort_dir, page=page, page_size=page_size, user=user, db=db
    )
    return {**out, "items": [_without_bank_details(row) for row in out["items"]]}


@router.get("/head/pujari-directory/{pujari_id}")
def head_pujari_details(pujari_id: UUID, user=Depends(require_head_pujari), db: Session = Depends(get_db)):
    from app.routers.admin_pujari import get_pujari_detail

    out = get_pujari_detail(str(pujari_id), user=user, db=db)
    return {**out, "profile": _without_bank_details(out["profile"])}


@router.get("/head/pujari-directory/{pujari_id}/photo")
def head_pujari_photo(pujari_id: UUID, user=Depends(require_head_pujari), db: Session = Depends(get_db)):
    from app.routers.admin_pujari import pujari_photo_response

    return pujari_photo_response(db, str(pujari_id))


@router.get("/head/pujari-directory/{pujari_id}/service-offers")
def head_pujari_services(pujari_id: UUID, user=Depends(require_head_pujari), db: Session = Depends(get_db)):
    from app.routers.admin_pujari import admin_get_service_offers

    return admin_get_service_offers(str(pujari_id), admin=user, db=db)


@router.get("/head/pujari-directory/{pujari_id}/documents/{doc_id}/file")
def head_pujari_document(
    pujari_id: UUID, doc_id: UUID, user=Depends(require_head_pujari), db: Session = Depends(get_db)
):
    from app.routers.admin_pujari import admin_document_file

    response = admin_document_file(str(pujari_id), str(doc_id), user=user, db=db)
    write_audit(db, str(user["id"]), "head_viewed_pujari_document", "pujari", str(pujari_id))
    db.commit()
    return response


@router.get("/head/pujaris")
def list_pujaris_for_head(user=Depends(require_roles("head_pujari", "admin", "super_admin")), db: Session = Depends(get_db)):
    ensure_admin_permission(db, user, "view_pujaris")
    if user["role"] == "head_pujari":
        flag = db.execute(
            text("SELECT is_head_pujari FROM pujari_profiles WHERE user_id = CAST(:id AS uuid)"),
            {"id": user["id"]},
        ).scalar()
        if not flag:
            raise HTTPException(403, "Not a Head Pujari")
    rows = db.execute(
        text(
            """
            SELECT u.id, u.name, u.email, u.phone, pp.verification_status, pp.city
            FROM users u
            LEFT JOIN pujari_profiles pp ON pp.user_id = u.id
            WHERE u.role IN ('pujari', 'head_pujari') AND u.blocked = FALSE
            ORDER BY u.name
            LIMIT 500
            """
        )
    ).mappings().all()
    return [row_dict(r) for r in rows]


@router.post("/head/ratings")
def head_rate_pujari(body: HeadRatingIn, user=Depends(require_roles("head_pujari", "admin", "super_admin")), db: Session = Depends(get_db)):
    ensure_admin_permission(db, user, "edit_pujaris")
    if user["role"] == "head_pujari":
        flag = db.execute(
            text("SELECT is_head_pujari FROM pujari_profiles WHERE user_id = CAST(:id AS uuid)"),
            {"id": user["id"]},
        ).scalar()
        if not flag:
            raise HTTPException(403, "Not a Head Pujari")
    if not body.comments or len(body.comments.strip()) < 5:
        raise HTTPException(400, "Comments are mandatory")
    pujari_id = _resolve_pujari_user_id(db, body.pujari_id)
    rid = str(uuid4())
    if body.booking_id:
        from app.validation_rules import is_uuid

        if not is_uuid(body.booking_id):
            raise HTTPException(400, "booking_id must be a valid UUID")
        db.execute(
            text(
                """
                INSERT INTO head_pujari_ratings (id, head_pujari_id, pujari_id, booking_id, stars, comments)
                VALUES (CAST(:id AS uuid), CAST(:h AS uuid), CAST(:p AS uuid), CAST(:b AS uuid), :s, :c)
                """
            ),
            {"id": rid, "h": user["id"], "p": pujari_id, "b": body.booking_id, "s": body.stars, "c": body.comments.strip()},
        )
    else:
        db.execute(
            text(
                """
                INSERT INTO head_pujari_ratings (id, head_pujari_id, pujari_id, stars, comments)
                VALUES (CAST(:id AS uuid), CAST(:h AS uuid), CAST(:p AS uuid), :s, :c)
                """
            ),
            {"id": rid, "h": user["id"], "p": pujari_id, "s": body.stars, "c": body.comments.strip()},
        )
    db.commit()
    return {"id": rid, "ok": True, "pujari_id": pujari_id}


@router.get("/head/ratings")
def list_head_ratings(user=Depends(require_roles("head_pujari", "admin", "super_admin")), db: Session = Depends(get_db)):
    ensure_admin_permission(db, user, "view_pujaris")
    if user["role"] in ("admin", "super_admin"):
        rows = db.execute(text("SELECT * FROM head_pujari_ratings ORDER BY created_at DESC LIMIT 300")).mappings().all()
    else:
        rows = db.execute(
            text("SELECT * FROM head_pujari_ratings WHERE head_pujari_id = CAST(:id AS uuid) ORDER BY created_at DESC"),
            {"id": user["id"]},
        ).mappings().all()
    return [row_dict(r) for r in rows]


@router.get("/pujari/referral-code")
def my_referral_code(user=Depends(require_roles("pujari", "head_pujari")), db: Session = Depends(get_db)):
    from app.referrals import ensure_pujari_referral_code, list_my_referrals

    code = ensure_pujari_referral_code(db, str(user["id"]))
    db.commit()
    return {
        "referral_code": code,
        "my_referrals": list_my_referrals(db, str(user["id"])),
    }


class LocationPriceIn(BaseModel):
    service_id: str | None = None
    city: str
    area: str | None = None
    adjustment_paise: int = 0
    active: bool = True


class SurgeRuleIn(BaseModel):
    label: str = "Surge"
    service_id: str | None = None
    city: str | None = None
    percent_increase: float = 0
    fixed_paise: int = 0
    applies_weekend: bool | None = None
    valid_from: str | None = None
    valid_to: str | None = None
    priority: int = 0
    active: bool = True


@router.get("/admin/location-prices")
def list_location_prices(user=Depends(require_any_permission("view_pricing", "manage_pricing")), db: Session = Depends(get_db)):
    rows = db.execute(text("SELECT * FROM location_prices ORDER BY city")).mappings().all()
    return [row_dict(r) for r in rows]


@router.post("/admin/location-prices")
def create_location_price(body: LocationPriceIn, user=Depends(require_permission("manage_pricing")), db: Session = Depends(get_db)):
    iid = str(uuid4())
    if body.service_id:
        db.execute(
            text(
                """
                INSERT INTO location_prices (id, service_id, city, area, adjustment_paise, active)
                VALUES (CAST(:id AS uuid), CAST(:s AS uuid), :c, :a, :adj, :act)
                """
            ),
            {"id": iid, "s": body.service_id, "c": body.city, "a": body.area, "adj": body.adjustment_paise, "act": body.active},
        )
    else:
        db.execute(
            text(
                """
                INSERT INTO location_prices (id, city, area, adjustment_paise, active)
                VALUES (CAST(:id AS uuid), :c, :a, :adj, :act)
                """
            ),
            {"id": iid, "c": body.city, "a": body.area, "adj": body.adjustment_paise, "act": body.active},
        )
    db.commit()
    return {"id": iid}


@router.get("/admin/surge-rules")
def list_surge_rules(user=Depends(require_any_permission("view_pricing", "manage_pricing")), db: Session = Depends(get_db)):
    rows = db.execute(text("SELECT * FROM surge_rules ORDER BY priority DESC")).mappings().all()
    return [row_dict(r) for r in rows]


class SurgeRuleActiveIn(BaseModel):
    active: bool


def _surge_rule_or_404(db: Session, rule_id: str) -> dict:
    try:
        UUID(str(rule_id))
    except ValueError:
        raise HTTPException(404, "Surge rule not found")
    row = db.execute(text("SELECT * FROM surge_rules WHERE id = CAST(:id AS uuid)"), {"id": rule_id}).mappings().first()
    if not row:
        raise HTTPException(404, "Surge rule not found")
    return dict(row)


def _surge_summary(r: dict) -> str:
    return f"{r.get('label') or 'Surge'}: {float(r.get('percent_increase') or 0):g}% + {int(r.get('fixed_paise') or 0)} paise"


@router.patch("/admin/surge-rules/{rule_id}")
def set_surge_rule_active(
    rule_id: str, body: SurgeRuleActiveIn, user=Depends(require_permission("manage_pricing")), db: Session = Depends(get_db)
):
    """Switch a surge rule on or off. Only active rules are added to new bookings' prices."""
    rule = _surge_rule_or_404(db, rule_id)
    db.execute(
        text("UPDATE surge_rules SET active = :a, updated_at = NOW() WHERE id = CAST(:id AS uuid)"),
        {"a": body.active, "id": rule_id},
    )
    write_audit(db, str(user["id"]), "surge_rule_on" if body.active else "surge_rule_off", "surge_rule", rule_id,
                reason=_surge_summary(rule))
    db.commit()
    return {"ok": True, "active": body.active}


@router.delete("/admin/surge-rules/{rule_id}")
def delete_surge_rule(rule_id: str, user=Depends(require_permission("manage_pricing")), db: Session = Depends(get_db)):
    """Bookings already made keep the surge they were charged (it is stored on each booking)."""
    rule = _surge_rule_or_404(db, rule_id)
    db.execute(text("DELETE FROM surge_rules WHERE id = CAST(:id AS uuid)"), {"id": rule_id})
    write_audit(db, str(user["id"]), "surge_rule_deleted", "surge_rule", rule_id, reason=_surge_summary(rule))
    db.commit()
    return {"ok": True}


@router.post("/admin/surge-rules")
def create_surge_rule(body: SurgeRuleIn, user=Depends(require_permission("manage_pricing")), db: Session = Depends(get_db)):
    if float(body.percent_increase or 0) <= 0 and int(body.fixed_paise or 0) <= 0:
        # A 0% + ₹0 rule changes nothing; to stop a surge, switch that rule off instead.
        raise HTTPException(400, "Enter a % or a fixed amount above zero. To stop a surge, switch its rule off.")
    if float(body.percent_increase or 0) < 0 or int(body.fixed_paise or 0) < 0:
        raise HTTPException(400, "Surge can't be negative")
    iid = str(uuid4())
    if body.service_id:
        db.execute(
            text(
                """
                INSERT INTO surge_rules (
                  id, label, service_id, city, percent_increase, fixed_paise, applies_weekend,
                  valid_from, valid_to, priority, active
                ) VALUES (
                  CAST(:id AS uuid), :l, CAST(:s AS uuid), :c, :pct, :fix, :w, :vf, :vt, :pr, :act
                )
                """
            ),
            {
                "id": iid, "l": body.label, "s": body.service_id, "c": body.city,
                "pct": body.percent_increase, "fix": body.fixed_paise, "w": body.applies_weekend,
                "vf": body.valid_from, "vt": body.valid_to, "pr": body.priority, "act": body.active,
            },
        )
    else:
        db.execute(
            text(
                """
                INSERT INTO surge_rules (
                  id, label, city, percent_increase, fixed_paise, applies_weekend,
                  valid_from, valid_to, priority, active
                ) VALUES (
                  CAST(:id AS uuid), :l, :c, :pct, :fix, :w, :vf, :vt, :pr, :act
                )
                """
            ),
            {
                "id": iid, "l": body.label, "c": body.city,
                "pct": body.percent_increase, "fix": body.fixed_paise, "w": body.applies_weekend,
                "vf": body.valid_from, "vt": body.valid_to, "pr": body.priority, "act": body.active,
            },
        )
    write_audit(db, str(user["id"]), "surge_rule_created", "surge_rule", iid,
                reason=_surge_summary({"label": body.label, "percent_increase": body.percent_increase, "fixed_paise": body.fixed_paise})
                + (f" for service {body.service_id}" if body.service_id else " for all pujas"))
    db.commit()
    return {"id": iid}


@router.get("/ops/cron/booking-reminders")
def cron_booking_reminders(request: Request, db: Session = Depends(get_db)):
    """Automated every 10 minutes: notify for pujas within the next 24 hours."""
    _require_cron_auth(request)
    from app.jobs.booking_reminders import send_upcoming_booking_reminders

    return {"ok": True, "job": "booking_reminders", **send_upcoming_booking_reminders(db, hours_ahead=24)}


@router.get("/ops/cron/start-otp")
def cron_start_otp(request: Request, db: Session = Depends(get_db)):
    """Automated every 1 minute: issue start OTP ~15 minutes before puja."""
    _require_cron_auth(request)
    from app.jobs.booking_reminders import issue_start_otps_nearing_start

    return {"ok": True, "job": "start_otp", **issue_start_otps_nearing_start(db)}


@router.get("/ops/cron/complete-otp")
def cron_complete_otp(request: Request, db: Session = Depends(get_db)):
    _require_cron_auth(request)
    from app.jobs.booking_reminders import issue_complete_otps_nearing_end

    return {"ok": True, "job": "complete_otp", **issue_complete_otps_nearing_end(db)}


@router.get("/ops/cron/location-unlock")
def cron_location_unlock(request: Request, db: Session = Depends(get_db)):
    _require_cron_auth(request)
    from app.jobs.booking_reminders import notify_location_unlocked

    return {"ok": True, "job": "location_unlock", **notify_location_unlocked(db)}


@router.get("/ops/cron/puja-lifecycle")
def cron_puja_lifecycle(request: Request, db: Session = Depends(get_db)):
    """Every 1 minute: start OTP, completion OTP, 20h location unlock. Idempotent."""
    _require_cron_auth(request)
    from app.jobs.booking_reminders import (
        issue_complete_otps_nearing_end,
        issue_start_otps_nearing_start,
        notify_location_unlocked,
    )

    return {
        "ok": True,
        "job": "puja_lifecycle",
        "start_otp": issue_start_otps_nearing_start(db),
        "complete_otp": issue_complete_otps_nearing_end(db),
        "location_unlock": notify_location_unlocked(db),
    }


@router.get("/ops/cron/booking-windows")
def cron_booking_windows(request: Request, db: Session = Depends(get_db)):
    """Runs both jobs (reminders + OTP). Prefer the split cron paths above."""
    _require_cron_auth(request)
    from app.jobs.booking_reminders import run_booking_window_jobs

    return {"ok": True, **run_booking_window_jobs()}


@router.get("/ops/cron/booking-offers")
def cron_booking_offers(request: Request, db: Session = Depends(get_db)):
    """Re-invite eligible pujaris for paid, unassigned in-person bookings (e.g. after schedule changes)."""
    _require_cron_auth(request)
    from app.booking_offers import refresh_offers_for_open_bookings

    invited = refresh_offers_for_open_bookings(db)
    db.commit()
    return {"ok": True, "job": "booking_offers", "newly_invited_pujari_ids": len(invited)}


@router.get("/ops/cron/daily")
def cron_daily(request: Request, db: Session = Depends(get_db)):
    """Once per day (Vercel Hobby): reminders, OTP windows, location unlock, booking offers."""
    _require_cron_auth(request)
    from app.booking_offers import refresh_offers_for_open_bookings
    from app.jobs.booking_reminders import run_booking_window_jobs

    windows = run_booking_window_jobs()
    invited = refresh_offers_for_open_bookings(db)
    db.commit()
    return {
        "ok": True,
        "job": "daily",
        "booking_windows": windows,
        "booking_offers_new_invites": len(invited),
    }


@router.get("/ops/cron/privacy")
def cron_privacy(request: Request, db: Session = Depends(get_db)):
    """Account deletions due today, overdue escalations, and location history past its retention period."""
    _require_cron_auth(request)
    from app.account_lifecycle import purge_location_history, run_due_deletions

    return {"ok": True, "job": "privacy", "deletions": run_due_deletions(db), "location_pings_purged": purge_location_history(db)}


def _require_cron_auth(request: Request) -> None:
    """Vercel Cron sends Authorization: Bearer $CRON_SECRET automatically when CRON_SECRET is set."""
    import hmac
    import os

    from app.config import settings

    secret = (os.environ.get("CRON_SECRET") or os.environ.get("VERCEL_CRON_SECRET") or "").strip()
    auth = (request.headers.get("authorization") or "").strip()
    token = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
    if secret:
        if hmac.compare_digest(token.encode(), secret.encode()):
            return
        raise HTTPException(401, "Unauthorized cron call")
    # No secret configured: only local development may call jobs unauthenticated.
    if (settings.environment or "").strip().lower() != "development":
        raise HTTPException(503, "CRON_SECRET is not configured for this environment")


@router.get("/admin/reviews")
def admin_list_reviews(
    direction: str = Query("customer_to_pujari", pattern="^(customer_to_pujari|pujari_to_customer|all)$"),
    user=Depends(require_any_permission("view_reviews", "manage_reviews")),
    db: Session = Depends(get_db),
):
    """Ratings in either direction (customer -> pujari is the moderated public review)."""
    role_filter = {"customer_to_pujari": "AND r.role_from = 'customer'",
                   "pujari_to_customer": "AND r.role_from = 'pujari'",
                   "all": ""}[direction]
    rows = db.execute(
        text(
            f"""
            SELECT r.id, r.stars, r.comment, r.created_at, r.booking_id, r.role_from,
                   r.from_user_id, r.to_user_id,
                   COALESCE(r.moderation_status, 'approved') AS status,
                   fu.name AS from_name, tu.name AS to_name,
                   CASE WHEN r.role_from = 'customer' THEN fu.name ELSE tu.name END AS customer_name,
                   CASE WHEN r.role_from = 'customer' THEN tu.name ELSE fu.name END AS priest_name,
                   s.name AS puja_type,
                   b.booking_date, b.booking_number
            FROM ratings r
            JOIN users fu ON fu.id = r.from_user_id
            LEFT JOIN users tu ON tu.id = r.to_user_id
            LEFT JOIN bookings b ON b.id = r.booking_id
            LEFT JOIN services s ON s.id = b.service_id
            WHERE COALESCE(r.skipped, FALSE) = FALSE {role_filter}
            ORDER BY r.created_at DESC
            LIMIT 500
            """
        )
    ).mappings().all()
    return [row_dict(r) for r in rows]


@router.post("/admin/reviews/{review_id}/approve")
def admin_approve_review(
    review_id: str, user=Depends(require_permission("manage_reviews")), db: Session = Depends(get_db)
):
    return _set_review_status(db, review_id, "approved")


@router.post("/admin/reviews/{review_id}/reject")
def admin_reject_review(
    review_id: str, user=Depends(require_permission("manage_reviews")), db: Session = Depends(get_db)
):
    return _set_review_status(db, review_id, "rejected")


def _set_review_status(db: Session, review_id: str, status: str):
    row = db.execute(
        text(
            """
            UPDATE ratings
            SET moderation_status = :st
            WHERE CAST(id AS text) = :id AND COALESCE(skipped, FALSE) = FALSE
            RETURNING id, moderation_status
            """
        ),
        {"id": review_id, "st": status},
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Review not found")
    db.commit()
    return {"ok": True, "id": str(row["id"]), "status": row["moderation_status"]}

