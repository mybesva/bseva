"""App update prompt: the public check the apps call, and the Admin page behind it."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import app_versions
from app.audit import write_audit
from app.db import get_db
from app.rbac import require_permission

router = APIRouter(tags=["app-versions"])


class AppVersionRuleIn(BaseModel):
    min_version: str | None = Field(default=None, max_length=20)
    enabled: bool = True
    message: str | None = Field(default=None, max_length=200)


@router.get("/app-version")
def app_version(bundle_id: str, platform: str, db: Session = Depends(get_db)):
    """No sign-in needed: the app asks before anyone signs in. Unknown apps get no prompt."""
    return app_versions.public_info(db, bundle_id, platform)


@router.get("/admin/app-versions")
def list_app_versions(user=Depends(require_permission("manage_config")), db: Session = Depends(get_db)):
    return {"rows": app_versions.admin_rows(db)}


@router.put("/admin/app-versions/{key}")
def save_app_version_rule(
    key: str, body: AppVersionRuleIn, user=Depends(require_permission("manage_config")), db: Session = Depends(get_db)
):
    try:
        out = app_versions.update_rule(db, key, body.min_version, body.enabled, body.message, str(user["id"]))
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from None
    write_audit(db, str(user["id"]), "app_version_rule_update", "platform_settings", key)
    db.commit()
    return {"ok": True, "key": key, **out}


@router.post("/admin/app-versions/refresh")
def refresh_app_versions(user=Depends(require_permission("manage_config")), db: Session = Depends(get_db)):
    """Check the stores now instead of waiting for the hourly check."""
    app_versions.refresh_live_versions(db)
    return {"rows": app_versions.admin_rows(db)}
