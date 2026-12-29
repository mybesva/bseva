"""Food: the menu and orders for customers, "My Kitchen" for customers who sell, and the Admin page behind both."""
from __future__ import annotations

from datetime import date, time
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from app import food
from app.audit import write_audit
from app.db import get_db
from app.deps import current_user, require_roles
from app.payments.service import submit_open_refunds
from app.platform_config import set_setting
from app.rate_limit import check_user_action, count_user_action
from app.rbac import has_permission, is_admin_like, require_any_permission, require_permission
from app.sections import require_live
from app.storage import fetch_bytes, file_response

router = APIRouter(tags=["food"])
customer = require_roles("customer")
can_view = require_any_permission("view_food", "manage_food")
can_manage = require_permission("manage_food")
# While Food is hidden nobody can browse, order, pay or set up a kitchen. Orders already paid for can still be
# followed, finished or cancelled, so switching Food off never traps anyone's food or money.
live = [Depends(require_live("food"))]

Paise = Annotated[int, Field(ge=0, le=10_000_000)]


class KitchenIn(BaseModel):
    name: str = Field(default="", max_length=80)
    about: str = Field(default="", max_length=500)
    kitchen_type: Literal["cloud_kitchen", "restaurant", "home_kitchen"] = "cloud_kitchen"
    phone: str = Field(default="", max_length=20)
    address: str = Field(default="", max_length=300)
    locality: str = Field(default="", max_length=100)
    city: str = Field(default="", max_length=100)
    state: str = Field(default="", max_length=100)
    pincode: str = Field(default="", max_length=10)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    fssai_number: str = Field(default="", max_length=20)
    delivers: bool = True
    pickup: bool = True
    delivery_radius_km: int = Field(default=8, ge=1, le=50)
    delivery_fee_paise: Paise = 0
    min_order_paise: Paise = 0
    notice_hours: int = Field(default=24, ge=24, le=168)
    opens_at: time = time(6, 0)
    closes_at: time = time(20, 0)
    satvik_agreed: bool = False


class PayoutIn(BaseModel):
    holder: str = Field(max_length=120)
    upi_id: str | None = Field(default=None, max_length=256)
    bank_name: str | None = Field(default=None, max_length=120)
    bank_account_number: str | None = Field(default=None, max_length=32)
    bank_ifsc: str | None = Field(default=None, max_length=11)


class DishIn(BaseModel):
    name: str = Field(max_length=80)
    description: str = Field(default="", max_length=300)
    ingredients: str = Field(max_length=500)
    category: Literal["prasadam", "meal", "sweet", "snack", "other"] = "meal"
    portion: str = Field(default="", max_length=60)
    price_paise: int = Field(ge=100, le=10_000_000)


class SwitchIn(BaseModel):
    on: bool


class LineIn(BaseModel):
    dish_id: UUID
    quantity: int = Field(ge=1, le=500)


class OrderIn(BaseModel):
    kitchen_id: UUID
    items: list[LineIn] = Field(min_length=1, max_length=food.MAX_LINES)
    fulfilment: Literal["delivery", "pickup"]
    address_id: UUID | None = None
    date: date
    time: time
    note: str = Field(default="", max_length=300)
    expected_total_paise: int = Field(ge=1)
    idempotency_key: str = Field(min_length=8, max_length=64)


class ReasonIn(BaseModel):
    reason: str = Field(default="", max_length=300)


class StepIn(BaseModel):
    to: Literal["accepted", "preparing", "ready", "out_for_delivery", "completed"]
    code: str | None = Field(default=None, max_length=8)


class ReviewIn(BaseModel):
    note: str = Field(default="", max_length=300)


class PayKitchenIn(BaseModel):
    expected_paise: int = Field(ge=1)
    reference: str = Field(max_length=80)


class CommissionIn(BaseModel):
    percent: float | None = Field(default=None, ge=0, le=50)


def _read(file: UploadFile) -> bytes:
    return file.file.read(food.IMAGE_MAX_UPLOAD + 1)


def _refund(db: Session, payment_id: str | None) -> None:
    """After the commit: send the refund to the gateway now. The worker retries it if this fails."""
    if payment_id:
        submit_open_refunds(db, payment_id=payment_id)


@router.get("/food/media/{filename}")
def food_media(filename: str):
    if not food.MEDIA_NAME.match(filename):
        raise HTTPException(404, "Picture not found")
    data, _ = fetch_bytes(f"food/{filename}")
    return Response(data, media_type="image/webp", headers={
        "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff"})


# -- Customer: menu and orders ----------------------------------------------------------------------------------------
@router.get("/food/kitchens", dependencies=live)
def kitchens(address_id: UUID | None = None, user=Depends(customer), db: Session = Depends(get_db)):
    address = food.address_of(db, str(user["id"]), str(address_id)) if address_id else None
    return {"items": food.list_kitchens(db, user, address)}


@router.get("/food/kitchens/{kitchen_id}", dependencies=live)
def kitchen_menu(kitchen_id: UUID, address_id: UUID | None = None, user=Depends(customer), db: Session = Depends(get_db)):
    address = food.address_of(db, str(user["id"]), str(address_id)) if address_id else None
    return food.menu(db, str(kitchen_id), address)


@router.post("/food/orders", dependencies=live)
def place_order(body: OrderIn, user=Depends(customer), db: Session = Depends(get_db)):
    check_user_action(db, user, "food_order")
    order_id, checkout = food.create_order(db, user, body.model_dump() | {
        "kitchen_id": str(body.kitchen_id), "address_id": str(body.address_id) if body.address_id else None})
    count_user_action(db, user, "food_order")
    db.commit()
    return {"id": order_id, "checkout": checkout}


@router.get("/food/orders")
def orders(user=Depends(customer), db: Session = Depends(get_db)):
    return {"items": food.customer_orders(db, str(user["id"]))}


@router.get("/food/orders/{order_id}")
def order_detail(order_id: UUID, user=Depends(customer), db: Session = Depends(get_db)):
    return food.customer_order(db, str(user["id"]), str(order_id))


@router.post("/food/orders/{order_id}/pay", dependencies=live)
def pay_order(order_id: UUID, user=Depends(customer), db: Session = Depends(get_db)):
    checkout = food.resume_payment(db, user, str(order_id))
    db.commit()
    return {"id": str(order_id), "checkout": checkout}


@router.post("/food/orders/{order_id}/cancel")
def cancel_order(order_id: UUID, body: ReasonIn, user=Depends(customer), db: Session = Depends(get_db)):
    payment = food.cancel_by_customer(db, user, str(order_id), body.reason)
    db.commit()
    _refund(db, payment)
    return food.customer_order(db, str(user["id"]), str(order_id))


# -- Customer: my kitchen ---------------------------------------------------------------------------------------------
def _mine(db: Session, user: dict) -> dict:
    return food.owner_view(db, food.my_kitchen(db, str(user["id"])))


@router.get("/food/my-kitchen")
def my_kitchen(user=Depends(customer), db: Session = Depends(get_db)):
    """null = this customer has not started a kitchen."""
    kitchen = food.kitchen_of(db, str(user["id"]))
    return {"kitchen": food.owner_view(db, kitchen) if kitchen else None}


@router.put("/food/my-kitchen", dependencies=live)
def save_kitchen(body: KitchenIn, user=Depends(customer), db: Session = Depends(get_db)):
    food.save_kitchen(db, user, body.model_dump())
    db.commit()
    return _mine(db, user)


@router.put("/food/my-kitchen/payout")
def save_payout(body: PayoutIn, user=Depends(customer), db: Session = Depends(get_db)):
    food.save_payout(db, food.my_kitchen(db, str(user["id"]), lock=True), body.model_dump())
    write_audit(db, str(user["id"]), "food_payout_details", "food_kitchens")
    db.commit()
    return _mine(db, user)


def _swap_file(db: Session, path: str, change) -> None:
    """Point the row at the new file, then remove the old one. If saving fails the new file goes instead."""
    try:
        old = change()
        db.commit()
    except Exception:
        food.remove_file(path)
        raise
    food.remove_file(old)


@router.post("/food/my-kitchen/photo")
def kitchen_photo(file: UploadFile = File(...), user=Depends(customer), db: Session = Depends(get_db)):
    kitchen = food.my_kitchen(db, str(user["id"]), lock=True)
    path = food.store_image(_read(file))
    _swap_file(db, path, lambda: food.set_kitchen_photo(db, kitchen, path))
    return _mine(db, user)


@router.post("/food/my-kitchen/documents/{document_type}")
def kitchen_document(
    document_type: Literal["fssai", "id_proof"], file: UploadFile = File(...), user=Depends(customer),
    db: Session = Depends(get_db),
):
    kitchen = food.my_kitchen(db, str(user["id"]), lock=True)
    path = food.store_document(str(kitchen["id"]), _read(file))
    _swap_file(db, path, lambda: food.set_document(db, kitchen, document_type, path))
    return _mine(db, user)


@router.get("/food/documents/{document_id}/file")
def document_file(document_id: UUID, user=Depends(current_user), db: Session = Depends(get_db)):
    row = db.execute(
        text("""SELECT d.storage_path, k.owner_id FROM food_kitchen_documents d JOIN food_kitchens k ON k.id = d.kitchen_id
                WHERE d.id = CAST(:id AS uuid)"""),
        {"id": str(document_id)},
    ).mappings().first()
    allowed = row and (str(row["owner_id"]) == str(user["id"]) or (is_admin_like(user) and has_permission(db, user, "manage_food")))
    if not allowed:
        raise HTTPException(404, "Document not found")
    if is_admin_like(user):
        write_audit(db, str(user["id"]), "food_document_view", "food_kitchen_documents", str(document_id))
        db.commit()
    return file_response(row["storage_path"], filename=row["storage_path"].rsplit("/", 1)[-1])


@router.post("/food/my-kitchen/submit", dependencies=live)
def submit_kitchen(user=Depends(customer), db: Session = Depends(get_db)):
    food.submit_kitchen(db, food.my_kitchen(db, str(user["id"]), lock=True))
    db.commit()
    return _mine(db, user)


@router.post("/food/my-kitchen/open")
def open_kitchen(body: SwitchIn, user=Depends(customer), db: Session = Depends(get_db)):
    food.set_open(db, food.my_kitchen(db, str(user["id"]), lock=True), body.on)
    db.commit()
    return _mine(db, user)


@router.get("/food/my-kitchen/dishes")
def my_dishes(user=Depends(customer), db: Session = Depends(get_db)):
    return {"items": food.my_dishes(db, food.my_kitchen(db, str(user["id"])))}


def _one_dish(db: Session, user: dict, dish_id: str) -> dict:
    kitchen = food.my_kitchen(db, str(user["id"]))
    return food.dish_view(food.my_dish(db, kitchen, dish_id))


@router.post("/food/my-kitchen/dishes", dependencies=live)
def add_dish(body: DishIn, user=Depends(customer), db: Session = Depends(get_db)):
    dish_id = food.save_dish(db, food.my_kitchen(db, str(user["id"]), lock=True), None, body.model_dump())
    db.commit()
    return _one_dish(db, user, dish_id)


@router.put("/food/my-kitchen/dishes/{dish_id}")
def edit_dish(dish_id: UUID, body: DishIn, user=Depends(customer), db: Session = Depends(get_db)):
    food.save_dish(db, food.my_kitchen(db, str(user["id"])), str(dish_id), body.model_dump())
    db.commit()
    return _one_dish(db, user, str(dish_id))


@router.post("/food/my-kitchen/dishes/{dish_id}/photo")
def dish_photo(dish_id: UUID, file: UploadFile = File(...), user=Depends(customer), db: Session = Depends(get_db)):
    dish = food.my_dish(db, food.my_kitchen(db, str(user["id"])), str(dish_id))
    path = food.store_image(_read(file))
    _swap_file(db, path, lambda: food.set_dish_photo(db, dish, path))
    return _one_dish(db, user, str(dish_id))


@router.post("/food/my-kitchen/dishes/{dish_id}/available")
def dish_available(dish_id: UUID, body: SwitchIn, user=Depends(customer), db: Session = Depends(get_db)):
    dish = food.my_dish(db, food.my_kitchen(db, str(user["id"])), str(dish_id))
    db.execute(text("UPDATE food_dishes SET is_available = :v, updated_at = NOW() WHERE id = :id"), {"v": body.on, "id": dish["id"]})
    db.commit()
    return _one_dish(db, user, str(dish_id))


@router.delete("/food/my-kitchen/dishes/{dish_id}")
def delete_dish(dish_id: UUID, user=Depends(customer), db: Session = Depends(get_db)):
    dish = food.my_dish(db, food.my_kitchen(db, str(user["id"])), str(dish_id))
    db.execute(text("UPDATE food_dishes SET deleted_at = NOW(), photo_path = NULL WHERE id = :id"), {"id": dish["id"]})
    db.commit()
    food.remove_file(dish["photo_path"])
    return {"ok": True}


@router.get("/food/my-kitchen/orders")
def my_kitchen_orders(view: Literal["open", "past"] = "open", user=Depends(customer), db: Session = Depends(get_db)):
    return {"items": food.kitchen_orders(db, food.my_kitchen(db, str(user["id"])), view)}


@router.get("/food/my-kitchen/orders/{order_id}")
def my_kitchen_order(order_id: UUID, user=Depends(customer), db: Session = Depends(get_db)):
    return food.kitchen_order(db, food.my_kitchen(db, str(user["id"])), str(order_id))


@router.post("/food/my-kitchen/orders/{order_id}/step")
def my_kitchen_step(order_id: UUID, body: StepIn, user=Depends(customer), db: Session = Depends(get_db)):
    kitchen = food.my_kitchen(db, str(user["id"]))
    food.advance(db, kitchen, str(order_id), body.to, body.code, str(user["id"]))
    db.commit()
    return food.kitchen_order(db, kitchen, str(order_id))


@router.post("/food/my-kitchen/orders/{order_id}/cancel")
def my_kitchen_cancel(order_id: UUID, body: ReasonIn, user=Depends(customer), db: Session = Depends(get_db)):
    kitchen = food.my_kitchen(db, str(user["id"]))
    reason = food.clean_text(body.reason)
    if len(reason) < 3:
        raise HTTPException(400, "Write the reason, so the customer knows why")
    payment = food.cancel_by_kitchen(db, kitchen, str(order_id), reason, str(user["id"]))
    db.commit()
    _refund(db, payment)
    return food.kitchen_order(db, kitchen, str(order_id))


@router.get("/food/my-kitchen/earnings")
def my_earnings(user=Depends(customer), db: Session = Depends(get_db)):
    return food.earnings(db, food.my_kitchen(db, str(user["id"]))["id"])


# -- Admin ------------------------------------------------------------------------------------------------------------
def _admin_kitchen(db: Session, user: dict, kitchen_id: str) -> dict:
    return food.admin_kitchen(db, kitchen_id, show_payout=has_permission(db, user, "manage_settlements"))


@router.get("/admin/food/summary")
def admin_summary(user=Depends(can_view), db: Session = Depends(get_db)):
    row = db.execute(text(
        """SELECT (SELECT COUNT(*) FROM food_kitchens WHERE status = 'pending') AS kitchens_pending,
             (SELECT COUNT(*) FROM food_dishes d JOIN food_kitchens k ON k.id = d.kitchen_id
               WHERE d.status = 'pending' AND d.deleted_at IS NULL AND k.status = 'approved') AS dishes_pending,
             (SELECT COUNT(*) FROM food_orders WHERE status IN ('placed','accepted','preparing','ready','out_for_delivery')) AS orders_open"""
    )).mappings().one()
    rate = food.commission_rate(db)
    return {**row, "commission_percent": float(rate) if rate is not None else None}


@router.put("/admin/food/commission")
def set_commission(body: CommissionIn, user=Depends(can_manage), db: Session = Depends(get_db)):
    """The common rate for new orders. Empty closes ordering for kitchens without their own rate."""
    set_setting(db, food.COMMISSION_KEY, body.percent, str(user["id"]))
    write_audit(db, str(user["id"]), f"food_commission:{body.percent}", "platform_settings", food.COMMISSION_KEY)
    db.commit()
    return admin_summary(user, db)


@router.get("/admin/food/kitchens")
def admin_kitchens(
    status: Literal["draft", "pending", "approved", "rejected", "suspended"] | None = None, user=Depends(can_view),
    db: Session = Depends(get_db),
):
    return {"items": food.admin_kitchens(db, status)}


@router.get("/admin/food/kitchens/{kitchen_id}")
def admin_kitchen(kitchen_id: UUID, user=Depends(can_view), db: Session = Depends(get_db)):
    return _admin_kitchen(db, user, str(kitchen_id))


@router.post("/admin/food/kitchens/{kitchen_id}/pay")
def admin_pay_kitchen(
    kitchen_id: UUID, body: PayKitchenIn, user=Depends(can_manage), db: Session = Depends(get_db)
):
    food.pay_kitchen(db, str(kitchen_id), body.expected_paise, body.reference, str(user["id"]))
    write_audit(db, str(user["id"]), "food_kitchen_paid", "food_kitchens", str(kitchen_id))
    db.commit()
    return _admin_kitchen(db, user, str(kitchen_id))


@router.put("/admin/food/kitchens/{kitchen_id}/commission")
def admin_kitchen_commission(
    kitchen_id: UUID, body: CommissionIn, user=Depends(can_manage), db: Session = Depends(get_db)
):
    """This kitchen's own rate; empty = the common rate."""
    food.admin_kitchen_row(db, str(kitchen_id), lock=True)
    db.execute(text("UPDATE food_kitchens SET commission_percent = :p WHERE id = CAST(:id AS uuid)"),
               {"p": body.percent, "id": str(kitchen_id)})
    write_audit(db, str(user["id"]), f"food_kitchen_commission:{body.percent}", "food_kitchens", str(kitchen_id))
    db.commit()
    return _admin_kitchen(db, user, str(kitchen_id))


# After /pay and /commission, which it would otherwise catch.
@router.post("/admin/food/kitchens/{kitchen_id}/{action}")
def admin_review_kitchen(
    kitchen_id: UUID, action: Literal["approve", "reject", "suspend"], body: ReviewIn, user=Depends(can_manage),
    db: Session = Depends(get_db),
):
    food.review_kitchen(db, str(kitchen_id), action, body.note, str(user["id"]))
    write_audit(db, str(user["id"]), f"food_kitchen_{action}", "food_kitchens", str(kitchen_id))
    db.commit()
    return _admin_kitchen(db, user, str(kitchen_id))


@router.post("/admin/food/dishes/{dish_id}/{action}")
def admin_review_dish(
    dish_id: UUID, action: Literal["approve", "reject"], body: ReviewIn, user=Depends(can_manage), db: Session = Depends(get_db)
):
    kitchen_id = food.review_dish(db, str(dish_id), action == "approve", body.note, str(user["id"]))
    write_audit(db, str(user["id"]), f"food_dish_{action}", "food_dishes", str(dish_id))
    db.commit()
    return _admin_kitchen(db, user, kitchen_id)


@router.get("/admin/food/orders")
def admin_orders(
    status: Literal["open", "completed", "cancelled"] | None = None, page: int = Query(1, ge=1, le=100_000),
    limit: int = Query(20, ge=1, le=100), user=Depends(can_view), db: Session = Depends(get_db),
):
    return food.admin_orders(db, status, page, limit)


@router.post("/admin/food/orders/{order_id}/{action}")
def admin_close_order(
    order_id: UUID, action: Literal["cancel", "complete"], body: ReasonIn, user=Depends(can_manage), db: Session = Depends(get_db)
):
    payment = food.admin_close_order(db, str(order_id), action, body.reason, str(user["id"]))
    write_audit(db, str(user["id"]), f"food_order_{action}", "food_orders", str(order_id))
    db.commit()
    _refund(db, payment)
    return {"ok": True}
