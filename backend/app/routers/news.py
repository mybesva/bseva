"""B News: the public feed (no sign-in, same answer for everyone) and the Admin page behind it."""
from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, HTTPException, Path, Query, Request, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import news
from app.audit import write_audit
from app.db import get_db
from app.rbac import require_any_permission, require_permission
from app.sections import ensure_live
from app.storage import fetch_bytes

router = APIRouter(tags=["news"])
can_view = require_any_permission("view_news", "manage_news")
can_manage = require_permission("manage_news")

MAX_ID = 2**63 - 1
StoryId = Annotated[int, Path(ge=1, le=MAX_ID)]


class StoryIn(BaseModel):
    title_en: str = Field(default="", max_length=1000)
    body_en: str = Field(default="", max_length=4000)
    title_te: str = Field(default="", max_length=1000)
    body_te: str = Field(default="", max_length=4000)
    title_hi: str = Field(default="", max_length=1000)
    body_hi: str = Field(default="", max_length=4000)


class PublishIn(BaseModel):
    pin: bool = False


def _public(request: Request, db: Session, key: str, build) -> Response:
    def live_only():
        ensure_live(db, "news")
        return build()

    body, etag = news.cached_json(key, live_only)
    headers = {"Cache-Control": "public, max-age=60, stale-while-revalidate=300", "ETag": etag}
    if etag in (request.headers.get("if-none-match") or ""):
        return Response(status_code=304, headers=headers)
    return Response(body, media_type="application/json", headers=headers)


@router.get("/news")
def list_news(request: Request, lang: str = "en", cursor: str | None = None, db: Session = Depends(get_db)):
    code = news.normalize_lang(lang)
    if cursor:
        news.decode_cursor(cursor)
    return _public(request, db, f"feed:{code}:{cursor or ''}", lambda: news.feed(db, code, cursor))


@router.get("/news/index")
def news_index(request: Request, db: Session = Depends(get_db)):
    return _public(request, db, "index", lambda: news.index(db))


@router.get("/news/batch")
def news_batch(request: Request, ids: str = Query(max_length=220), lang: str = "en", db: Session = Depends(get_db)):
    """The Unread view: these stories, in this order. Ones no longer published are left out."""
    parts = [p for p in ids.split(",") if p]
    if not parts or len(parts) > news.PAGE_SIZE or not all(p.isascii() and p.isdigit() and int(p) <= MAX_ID for p in parts):
        raise HTTPException(400, "Invalid stories")
    wanted = list(dict.fromkeys(int(p) for p in parts))
    code = news.normalize_lang(lang)
    return _public(
        request, db, f"batch:{code}:{','.join(map(str, wanted))}", lambda: {"items": news.by_ids(db, wanted, code)}
    )


@router.get("/news/media/{filename}")
def news_media(filename: str):
    if not news.MEDIA_NAME.match(filename):
        raise HTTPException(404, "Picture not found")
    data, _ = fetch_bytes(f"news/{filename}")
    return Response(
        data, media_type="image/webp",
        headers={"Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff"},
    )


def _done(db: Session, user: dict, action: str, story_id: int) -> dict:
    write_audit(db, str(user["id"]), action, "news_stories", str(story_id))
    db.commit()
    news.clear_cache()
    return {"ok": True, "id": story_id}


def _saved(db: Session, user: dict, action: str, story_id: int) -> dict:
    out = news.admin_story(news.lock_row(db, story_id))
    _done(db, user, action, story_id)
    return out


@router.get("/admin/news")
def admin_list_news(
    status: Literal["draft", "published"] | None = None, page: int = Query(1, ge=1, le=100_000),
    limit: int = Query(20, ge=1, le=100), user=Depends(can_view), db: Session = Depends(get_db),
):
    return news.admin_list(db, status, page, limit)


@router.post("/admin/news")
def create_story(body: StoryIn, user=Depends(can_manage), db: Session = Depends(get_db)):
    return _saved(db, user, "news_create", news.save_text(db, None, body.model_dump()))


@router.put("/admin/news/{story_id}")
def update_story(story_id: StoryId, body: StoryIn, user=Depends(can_manage), db: Session = Depends(get_db)):
    return _saved(db, user, "news_update", news.save_text(db, story_id, body.model_dump()))


@router.post("/admin/news/{story_id}/image")
def upload_story_image(
    story_id: StoryId, file: UploadFile = File(...), user=Depends(can_manage), db: Session = Depends(get_db)
):
    news.lock_row(db, story_id)
    path = news.store_image(file.file.read(news.IMAGE_MAX_UPLOAD + 1))
    try:
        old = news.set_image(db, story_id, path)
        out = _saved(db, user, "news_image", story_id)
    except Exception:
        news.remove_image(path)
        raise
    news.remove_image(old)
    return out


@router.delete("/admin/news/{story_id}/image")
def remove_story_image(story_id: StoryId, user=Depends(can_manage), db: Session = Depends(get_db)):
    old = news.set_image(db, story_id, None)
    out = _saved(db, user, "news_image_remove", story_id)
    news.remove_image(old)
    return out


@router.post("/admin/news/{story_id}/publish")
def publish_story(story_id: StoryId, body: PublishIn | None = None, user=Depends(can_manage), db: Session = Depends(get_db)):
    news.publish(db, story_id, bool(body and body.pin))
    return _saved(db, user, "news_publish", story_id)


@router.post("/admin/news/{story_id}/unpublish")
def unpublish_story(story_id: StoryId, user=Depends(can_manage), db: Session = Depends(get_db)):
    news.unpublish(db, story_id)
    return _saved(db, user, "news_unpublish", story_id)


@router.post("/admin/news/{story_id}/pin")
def pin_story(story_id: StoryId, user=Depends(can_manage), db: Session = Depends(get_db)):
    news.set_pinned(db, story_id, True)
    return _saved(db, user, "news_pin", story_id)


@router.post("/admin/news/{story_id}/unpin")
def unpin_story(story_id: StoryId, user=Depends(can_manage), db: Session = Depends(get_db)):
    news.set_pinned(db, story_id, False)
    return _saved(db, user, "news_unpin", story_id)


@router.delete("/admin/news/{story_id}")
def delete_story(story_id: StoryId, user=Depends(can_manage), db: Session = Depends(get_db)):
    path = news.delete(db, story_id)
    out = _done(db, user, "news_delete", story_id)
    news.remove_image(path)
    return out


# Last, so it never catches /news/index, /news/batch or /news/media.
@router.get("/news/{story_id}")
def one_story(request: Request, story_id: StoryId, lang: str = "en", db: Session = Depends(get_db)):
    """A shared link."""
    code = news.normalize_lang(lang)

    def build():
        found = news.by_ids(db, [story_id], code)
        if not found:
            raise HTTPException(404, "Story not found")
        return found[0]

    return _public(request, db, f"one:{code}:{story_id}", build)
