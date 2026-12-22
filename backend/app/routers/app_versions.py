"""App update prompt: the public check the apps call, and the Admin page behind it."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import app_version_users, app_versions
from app.audit import write_audit
from app.db import get_db
from app.deps import current_user
from app.rbac import require_permission

router = APIRouter(tags=["app-versions"])


class AppVersionRuleIn(BaseModel):
    min_version: str | None = Field(default=None, max_length=20)
    enabled: bool = True
    message: str | None = Field(default=None, max_length=200)


class AppVersionReportIn(BaseModel):
    bundle_id: str = Field(max_length=100)
    platform: str = Field(max_length=20)
    version: str = Field(max_length=40)
    build: str | None = Field(default=None, max_length=40)
    os_version: str | None = Field(default=None, max_length=40)


@router.get("/app-version")
def app_version(bundle_id: str, platform: str, db: Session = Depends(get_db)):
    """No sign-in needed: the app asks before anyone signs in. Unknown apps get no prompt."""
    return app_versions.public_info(db, bundle_id, platform)


@router.post("/app-version/report")
def report_app_version(body: AppVersionReportIn, user=Depends(current_user), db: Session = Depends(get_db)):
    """The signed-in user's app says which version it is (sent when the app opens)."""
    saved = app_version_users.record(
        db, str(user["id"]), bundle_id=body.bundle_id, platform=body.platform, version=body.version, build=body.build,
        os_version=body.os_version,
    )
    db.commit()
    return {"ok": True, "saved": saved}


@router.get("/admin/app-versions/users")
def app_version_user_counts(user=Depends(require_permission("manage_config")), db: Session = Depends(get_db)):
    return app_version_users.summary(db)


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
