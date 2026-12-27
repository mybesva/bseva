"""The owner's page for News and Food: live or hidden, and which Super Admins may open them."""
from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import sections
from app.db import get_db
from app.rate_limit import client_ip
from app.rbac import require_permission

router = APIRouter(tags=["sections"])
owner = require_permission(sections.OWNER_PERMISSION)


class SectionIn(BaseModel):
    live: bool
    admins: list[UUID] = Field(max_length=100)


class SectionsIn(BaseModel):
    news: SectionIn
    food: SectionIn
    code: str = Field(min_length=6, max_length=8)


@router.get("/admin/sections")
def read_sections(user=Depends(owner), db: Session = Depends(get_db)):
    return sections.overview(db, user)


@router.put("/admin/sections")
def save_sections(body: SectionsIn, request: Request, user=Depends(owner), db: Session = Depends(get_db)):
    chosen = {"news": body.news, "food": body.food}
    return sections.save(
        db, user, live={k: s.live for k, s in chosen.items()},
        admins={k: [str(i) for i in s.admins] for k, s in chosen.items()}, code=body.code, ip=client_ip(request),
    )
