"""B News: short devotional stories. Everything here touches one table (news_stories) and nothing else.

Readers: the published feed is the same for everyone, so each answer is kept in memory for CACHE_SECONDS and sent with
HTTP cache headers. However many people read, the database sees a few small queries a minute per server process.
Read/unread is kept on the reader's device (see packages/config/src/news.ts).

Missing translation: a story with no text in the reader's language is shown whole in the first language it has, in the
order English, Telugu, Hindi. Title and text always come from the same language.
"""
from __future__ import annotations

import hashlib
import io
import json
import logging
import re
import threading
import time
import warnings
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.storage import delete_object, upload_bytes

logger = logging.getLogger("bseva.news")

LANGS = ("en", "te", "hi")
PAGE_SIZE = 10
# Unread counts look at the newest stories only, so the list of ids stays small for ever.
INDEX_LIMIT = 1000
# What fits on one small phone screen, Telugu included. Same numbers as NEWS_LIMITS in packages/config/src/news.ts.
TITLE_MAX = 90
BODY_MAX = 350

CACHE_SECONDS = 30
_CACHE_ENTRIES = 500

IMAGE_MAX_UPLOAD = 8 * 1024 * 1024
IMAGE_MAX_PIXELS = 40_000_000
IMAGE_TARGET_BYTES = 60 * 1024
# Tried in order until the picture is under IMAGE_TARGET_BYTES: (longest side, WebP quality).
IMAGE_STEPS = ((960, 74), (960, 60), (800, 58), (720, 50), (640, 42), (480, 35))
MEDIA_NAME = re.compile(r"^[0-9a-f]{32}\.webp$")

_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
_CURSOR = re.compile(r"^(\d{1,17})-(\d{1,18})$")
_COLUMNS = "id, status, is_pinned, image_path, published_at, updated_at, " + ", ".join(
    f"title_{lang}, body_{lang}" for lang in LANGS
)


# -- Text -------------------------------------------------------------------------------------------------------------
def clean_text(value: str | None) -> str:
    """One paragraph: line breaks and repeated spaces become a single space. Control characters are dropped."""
    return " ".join(re.sub(r"[\x00-\x08\x0e-\x1f\x7f]", "", value or "").split())


def clean_fields(fields: dict) -> dict:
    out = {}
    for lang in LANGS:
        for part, limit in (("title", TITLE_MAX), ("body", BODY_MAX)):
            value = clean_text(fields.get(f"{part}_{lang}"))
            if len(value) > limit:
                raise HTTPException(400, f"The {'headline' if part == 'title' else 'story'} can have up to {limit} letters")
            out[f"{part}_{lang}"] = value
    return out


def ensure_publishable(row) -> None:
    """Readers never see half a story: each language has both parts or none, and at least one language is complete."""
    names = {"en": "English", "te": "Telugu", "hi": "Hindi"}
    for lang in LANGS:
        if bool(row[f"title_{lang}"]) != bool(row[f"body_{lang}"]):
            raise HTTPException(400, f"Add both the headline and the story in {names[lang]}, or leave both empty")
    if not any(row[f"title_{lang}"] for lang in LANGS):
        raise HTTPException(400, "Write the headline and the story in at least one language before publishing")


def normalize_lang(lang: str | None) -> str:
    code = (lang or "").strip().lower()[:2]
    return code if code in LANGS else "en"


# -- Shapes -----------------------------------------------------------------------------------------------------------
def image_url(path: str | None) -> str | None:
    return f"/api/v1/news/media/{path.rsplit('/', 1)[-1]}" if path else None


def public_story(row, lang: str) -> dict:
    shown = next((code for code in (lang, *LANGS) if row[f"title_{code}"] and row[f"body_{code}"]), lang)
    return {
        "id": row["id"],
        "lang": shown,
        "title": row[f"title_{shown}"],
        "body": row[f"body_{shown}"],
        "image_url": image_url(row["image_path"]),
        "published_at": row["published_at"].isoformat(),
        "pinned": row["is_pinned"],
    }


def admin_story(row) -> dict:
    return {
        "id": row["id"],
        "status": row["status"],
        "pinned": row["is_pinned"],
        **{f"{part}_{lang}": row[f"{part}_{lang}"] for lang in LANGS for part in ("title", "body")},
        "image_url": image_url(row["image_path"]),
        "published_at": row["published_at"].isoformat() if row["published_at"] else None,
        "updated_at": row["updated_at"].isoformat(),
    }


# -- Published feed ---------------------------------------------------------------------------------------------------
def encode_cursor(row) -> str:
    return f"{(row['published_at'] - _EPOCH) // timedelta(microseconds=1)}-{row['id']}"


def decode_cursor(cursor: str) -> tuple[datetime, int]:
    match = _CURSOR.match(cursor)
    if not match:
        raise HTTPException(400, "Invalid page")
    try:
        return _EPOCH + timedelta(microseconds=int(match[1])), int(match[2])
    except OverflowError:
        raise HTTPException(400, "Invalid page") from None


def feed(db: Session, lang: str, cursor: str | None) -> dict:
    """The pinned card, then newest to oldest. Keyset paging: old pages cost the same as the first one."""
    where, params = "", {"n": PAGE_SIZE + 1}
    if cursor:
        at, story_id = decode_cursor(cursor)
        where = "AND (published_at, id) < (:at, :id)"
        params.update(at=at, id=story_id)
    rows = db.execute(
        text(f"""SELECT {_COLUMNS} FROM news_stories WHERE status = 'published' AND NOT is_pinned {where}
                 ORDER BY published_at DESC, id DESC LIMIT :n"""),
        params,
    ).mappings().all()
    page = rows[:PAGE_SIZE]
    items = [public_story(r, lang) for r in page]
    if not cursor:
        pinned = db.execute(text(f"SELECT {_COLUMNS} FROM news_stories WHERE is_pinned")).mappings().first()
        if pinned:
            items.insert(0, public_story(pinned, lang))
    return {"items": items, "next_cursor": encode_cursor(page[-1]) if len(rows) > PAGE_SIZE else None}


def index(db: Session) -> dict:
    """Ids in reading order, for the unread count and the "1 of 95" position."""
    ids = db.execute(
        text("""SELECT id FROM news_stories WHERE status = 'published'
                ORDER BY is_pinned DESC, published_at DESC, id DESC LIMIT :n"""),
        {"n": INDEX_LIMIT},
    ).scalars().all()
    total = len(ids)
    if total == INDEX_LIMIT:
        total = db.execute(text("SELECT COUNT(*) FROM news_stories WHERE status = 'published'")).scalar_one()
    return {"ids": list(ids), "total": total}


def by_ids(db: Session, ids: list[int], lang: str) -> list[dict]:
    rows = db.execute(
        text(f"SELECT {_COLUMNS} FROM news_stories WHERE status = 'published' AND id = ANY(:ids)"), {"ids": ids}
    ).mappings().all()
    found = {r["id"]: public_story(r, lang) for r in rows}
    return [found[i] for i in ids if i in found]


# -- Cache ------------------------------------------------------------------------------------------------------------
_cache: dict[str, tuple[float, bytes, str]] = {}
_cache_lock = threading.Lock()
_cache_generation = 0


def cached_json(key: str, build) -> tuple[bytes, str]:
    """(JSON body, ETag) for a public answer, built at most once every CACHE_SECONDS."""
    now = time.monotonic()
    hit = _cache.get(key)
    if hit and hit[0] > now:
        return hit[1], hit[2]
    generation = _cache_generation
    body = json.dumps(build(), ensure_ascii=False, separators=(",", ":")).encode()
    etag = f'W/"{hashlib.sha256(body).hexdigest()[:20]}"'
    with _cache_lock:
        # An admin may have changed a story while this was read: do not keep the older answer.
        if generation == _cache_generation:
            if len(_cache) >= _CACHE_ENTRIES:
                _cache.clear()
            _cache[key] = (now + CACHE_SECONDS, body, etag)
    return body, etag


def clear_cache() -> None:
    global _cache_generation
    with _cache_lock:
        _cache_generation += 1
        _cache.clear()


# -- Pictures ---------------------------------------------------------------------------------------------------------
def compress_image(data: bytes) -> bytes:
    """Any JPG, PNG or WebP photo -> one small WebP, turned the right way up and without its metadata (GPS etc.)."""
    from PIL import Image, ImageOps

    if not data:
        raise HTTPException(400, "Empty file. Choose a photo and try again")
    if len(data) > IMAGE_MAX_UPLOAD:
        raise HTTPException(400, "The photo must be under 8 MB")
    bad = HTTPException(400, "Use a JPG, PNG or WebP photo")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", Image.DecompressionBombWarning)
            img = Image.open(io.BytesIO(data), formats=("JPEG", "PNG", "WEBP"))
            # The size comes from the header, so a huge picture is refused before it is unpacked in memory.
            if img.width * img.height > IMAGE_MAX_PIXELS:
                raise HTTPException(400, "The photo is too large. Use one under 40 megapixels")
            img.draft("RGB", (1920, 1920))
            img = ImageOps.exif_transpose(img)
            if img.mode in ("RGBA", "LA", "P", "PA"):
                rgba = img.convert("RGBA")
                img = Image.new("RGB", rgba.size, "white")
                img.paste(rgba, mask=rgba.getchannel("A"))
            else:
                img = img.convert("RGB")
    except HTTPException:
        raise
    except Exception:
        raise bad from None
    # A fresh image: nothing from the original file but its pixels.
    clean = Image.new("RGB", img.size)
    clean.paste(img)
    out = b""
    for side, quality in IMAGE_STEPS:
        small = clean.copy()
        small.thumbnail((side, side), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        small.save(buf, "WEBP", quality=quality, method=6)
        out = buf.getvalue()
        if len(out) <= IMAGE_TARGET_BYTES:
            break
    return out


def store_image(data: bytes) -> str:
    """Every upload gets a new name, so phones and browsers can keep a picture for ever."""
    return upload_bytes(f"news/{uuid4().hex}.webp", compress_image(data), "image/webp")


def remove_image(path: str | None) -> None:
    """After the story no longer points at it. A storage problem must not undo what the admin did."""
    if not path:
        return
    try:
        delete_object(path)
    except Exception:
        logger.warning("NEWS_IMAGE_DELETE_FAILED path=%s", path)


# -- Admin ------------------------------------------------------------------------------------------------------------
def lock_row(db: Session, story_id: int):
    row = db.execute(
        text(f"SELECT {_COLUMNS} FROM news_stories WHERE id = :id FOR UPDATE"), {"id": story_id}
    ).mappings().first()
    if not row:
        raise HTTPException(404, "Story not found")
    return row


def admin_list(db: Session, status: str | None, page: int, limit: int) -> dict:
    where = "WHERE status = :status" if status else ""
    params = {"status": status} if status else {}
    total = db.execute(text(f"SELECT COUNT(*) FROM news_stories {where}"), params).scalar_one()
    rows = db.execute(
        text(f"""SELECT {_COLUMNS} FROM news_stories {where}
                 ORDER BY is_pinned DESC, COALESCE(published_at, created_at) DESC, id DESC LIMIT :n OFFSET :o"""),
        {**params, "n": limit, "o": (page - 1) * limit},
    ).mappings().all()
    pinned = db.execute(text("SELECT id FROM news_stories WHERE is_pinned")).scalar()
    return {
        "items": [admin_story(r) for r in rows],
        "total": total, "page": page, "limit": limit, "pages": max(1, -(-total // limit)),
        "pinned_id": pinned,
    }


def save_text(db: Session, story_id: int | None, fields: dict) -> int:
    values = clean_fields(fields)
    if story_id is None:
        if not any(values.values()):
            raise HTTPException(400, "Write a headline or a story first")
        return db.execute(
            text(f"INSERT INTO news_stories ({', '.join(values)}) VALUES ({', '.join(':' + k for k in values)}) RETURNING id"),
            values,
        ).scalar_one()
    if lock_row(db, story_id)["status"] == "published":
        ensure_publishable(values)
    db.execute(
        text(f"UPDATE news_stories SET {', '.join(f'{k} = :{k}' for k in values)}, updated_at = NOW() WHERE id = :id"),
        {**values, "id": story_id},
    )
    return story_id


def set_image(db: Session, story_id: int, path: str | None) -> str | None:
    """Returns the old picture's path, to be removed once the change is saved."""
    old = lock_row(db, story_id)["image_path"]
    db.execute(
        text("UPDATE news_stories SET image_path = :p, updated_at = NOW() WHERE id = :id"), {"p": path, "id": story_id}
    )
    return old


def publish(db: Session, story_id: int, pin: bool) -> None:
    row = lock_row(db, story_id)
    ensure_publishable(row)
    db.execute(
        text("""UPDATE news_stories SET status = 'published', published_at = COALESCE(published_at, NOW()),
                updated_at = NOW() WHERE id = :id"""),
        {"id": story_id},
    )
    if pin:
        set_pinned(db, story_id, True)


def unpublish(db: Session, story_id: int) -> None:
    lock_row(db, story_id)
    db.execute(
        text("UPDATE news_stories SET status = 'draft', is_pinned = FALSE, updated_at = NOW() WHERE id = :id"),
        {"id": story_id},
    )


def set_pinned(db: Session, story_id: int, pinned: bool) -> None:
    # One card at a time, also when two admins press the button together.
    db.execute(text("SELECT pg_advisory_xact_lock(hashtext('news_pinned'))"))
    status = lock_row(db, story_id)["status"]
    if not pinned:
        db.execute(text("UPDATE news_stories SET is_pinned = FALSE WHERE id = :id"), {"id": story_id})
    elif status != "published":
        raise HTTPException(400, "Publish the story first, then set it as the first card")
    else:
        db.execute(text("UPDATE news_stories SET is_pinned = FALSE WHERE is_pinned"))
        db.execute(text("UPDATE news_stories SET is_pinned = TRUE WHERE id = :id"), {"id": story_id})


def delete(db: Session, story_id: int) -> str | None:
    path = lock_row(db, story_id)["image_path"]
    db.execute(text("DELETE FROM news_stories WHERE id = :id"), {"id": story_id})
    return path
