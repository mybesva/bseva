"""Trusted devices (Face ID / fingerprint): enrol, sign in, confirm, list, remove. Backend only for now; see
app/trusted_devices.py for how it works and its safety rules."""
from __future__ import annotations

from typing import Literal, Optional

import jwt
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import rate_limit
from app import trusted_devices as td
from app.config import settings
from app.db import get_db
from app.deps import bearer, current_user
from app.rbac import require_super_admin

router = APIRouter(tags=["devices"])


class DeviceEnrollIn(BaseModel):
    device_name: Optional[str] = Field(default=None, max_length=80)
    platform: Literal["ios", "android", "other"] = "other"
    # Needed only when the sign-in is older than 15 minutes.
    password: Optional[str] = Field(default=None, max_length=128)


class DeviceSecretIn(BaseModel):
    device_id: str = Field(min_length=10, max_length=64)
    device_secret: str = Field(min_length=20, max_length=128)


def _payload(creds) -> dict:
    try:
        return jwt.decode(creds.credentials, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except Exception:
        return {}


@router.post("/auth/devices")
def enroll_device(body: DeviceEnrollIn, request: Request, user=Depends(current_user), creds=Depends(bearer),
                  db: Session = Depends(get_db)):
    """Trust this phone for Face ID / fingerprint. Save device_id and device_secret behind biometrics."""
    return td.enroll(
        db, user, _payload(creds), password=body.password, device_name=body.device_name, platform=body.platform,
        ip=rate_limit.client_ip(request),
    )


@router.post("/auth/devices/login")
def device_login(body: DeviceSecretIn, request: Request, db: Session = Depends(get_db)):
    """Sign in with a trusted device. Save the returned device_secret (it replaces the old one)."""
    from app.routers.auth import _public

    out = td.login(db, body.device_id, body.device_secret, ip=rate_limit.client_ip(request))
    return {"access_token": out["access_token"], "token_type": "bearer", "user": _public(out["user"]),
            "device_secret": out["device_secret"]}


@router.post("/auth/devices/confirm")
def confirm_with_device(body: DeviceSecretIn, request: Request, user=Depends(current_user),
                        db: Session = Depends(get_db)):
    """A 5-minute confirmation after Face ID / fingerprint, for actions that may later accept it instead of the
    MPIN. Save the returned device_secret."""
    return td.confirm(db, user, body.device_id, body.device_secret, ip=rate_limit.client_ip(request))


@router.get("/auth/devices")
def my_devices(user=Depends(current_user), db: Session = Depends(get_db)):
    return {"items": td.list_devices(db, str(user["id"]))}


@router.delete("/auth/devices/{device_id}")
def remove_my_device(device_id: str, request: Request, user=Depends(current_user), db: Session = Depends(get_db)):
    if not td.remove_device(db, user, str(user["id"]), device_id, reason="removed_by_user", ip=rate_limit.client_ip(request)):
        raise HTTPException(404, "Device not found")
    return {"ok": True}


@router.get("/admin/users/{user_id}/devices")
def user_devices(user_id: str, admin=Depends(require_super_admin), db: Session = Depends(get_db)):
    """Super Admin: a person's trusted devices (e.g. to remove a lost phone)."""
    return {"items": td.list_devices(db, user_id)}


@router.delete("/admin/users/{user_id}/devices/{device_id}")
def remove_user_device(user_id: str, device_id: str, request: Request, admin=Depends(require_super_admin),
                       db: Session = Depends(get_db)):
    if not td.remove_device(db, admin, user_id, device_id, reason="removed_by_super_admin", ip=rate_limit.client_ip(request)):
        raise HTTPException(404, "Device not found")
    return {"ok": True}
