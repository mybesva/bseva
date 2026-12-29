"""B News rules that need no database: pictures, text limits, translation fallback, paging marks and the short cache."""
from __future__ import annotations

import io
from datetime import datetime, timezone

import pytest
from fastapi import HTTPException
from PIL import Image

from app import news


def _photo(fmt="JPEG", size=(3000, 2000), mode="RGB", **save) -> bytes:
    # Soft shapes like a real photo; full-size random noise is something no camera produces.
    img = Image.effect_noise((60, 40), 60).resize(size, Image.Resampling.BICUBIC).convert(mode)
    buf = io.BytesIO()
    img.save(buf, fmt, **save)
    return buf.getvalue()


def _row(**over):
    base = {"id": 7, "is_pinned": False, "image_path": "news/abc.webp",
            "published_at": datetime(2026, 12, 1, 5, 30, 0, 123456, tzinfo=timezone.utc)}
    for lang in news.LANGS:
        base[f"title_{lang}"] = base[f"body_{lang}"] = ""
    return {**base, **over}


@pytest.mark.parametrize("fmt", ["JPEG", "PNG", "WEBP"])
def test_photo_becomes_one_small_webp(fmt):
    out = news.compress_image(_photo(fmt))
    img = Image.open(io.BytesIO(out))
    assert img.format == "WEBP" and max(img.size) <= 960
    assert len(out) <= news.IMAGE_TARGET_BYTES


def test_metadata_is_removed_and_rotation_applied():
    exif = Image.Exif()
    exif[0x0112] = 6  # turned 90 degrees
    exif[0x010F] = "SecretCamera"
    out = news.compress_image(_photo(size=(800, 400), exif=exif.tobytes()))
    img = Image.open(io.BytesIO(out))
    assert img.size == (400, 800)
    assert not img.getexif() and b"SecretCamera" not in out and b"EXIF" not in out


def test_transparent_png_gets_a_white_background():
    buf = io.BytesIO()
    Image.new("RGBA", (50, 50), (0, 0, 0, 0)).save(buf, "PNG")
    assert Image.open(io.BytesIO(news.compress_image(buf.getvalue()))).convert("RGB").getpixel((25, 25)) == (255, 255, 255)


@pytest.mark.parametrize("data", [
    b"", b"not a picture", b"<svg xmlns='http://www.w3.org/2000/svg'/>", b"GIF89a" + b"\0" * 50,
    b"\xff\xd8\xff" + b"\0" * 100, b"x" * (news.IMAGE_MAX_UPLOAD + 1),
])
def test_bad_files_are_refused(data):
    with pytest.raises(HTTPException) as err:
        news.compress_image(data)
    assert err.value.status_code == 400


def test_huge_picture_is_refused_from_its_header():
    buf = io.BytesIO()
    Image.new("1", (9000, 9000)).save(buf, "PNG")
    with pytest.raises(HTTPException) as err:
        news.compress_image(buf.getvalue())
    assert "40 megapixels" in err.value.detail


def test_translation_fallback_keeps_title_and_text_together():
    row = _row(title_te="శీర్షిక", body_te="వార్త", title_hi="केवल शीर्षक")
    assert news.public_story(row, "te")["lang"] == "te"
    for lang in ("hi", "en"):
        story = news.public_story(row, lang)
        assert (story["lang"], story["title"], story["body"]) == ("te", "శీర్షిక", "వార్త")
    both = _row(title_en="E", body_en="e", title_te="T", body_te="t")
    assert news.public_story(both, "hi")["lang"] == "en"
    assert news.normalize_lang("ta") == "en" and news.normalize_lang("te-IN") == "te"


def test_publish_rules():
    news.ensure_publishable(_row(title_hi="ह", body_hi="ह"))
    for bad in (_row(), _row(title_en="only a headline"), _row(title_en="E", body_en="e", body_te="only text")):
        with pytest.raises(HTTPException):
            news.ensure_publishable(bad)


def test_text_is_one_clean_paragraph_with_limits():
    assert news.clean_fields({"title_en": "  a\n b\x00 "})["title_en"] == "a b"
    with pytest.raises(HTTPException):
        news.clean_fields({"title_en": "x" * (news.TITLE_MAX + 1)})
    with pytest.raises(HTTPException):
        news.clean_fields({"body_te": "x" * (news.BODY_MAX + 1)})


def test_cursor_round_trip_and_junk():
    row = _row()
    assert news.decode_cursor(news.encode_cursor(row)) == (row["published_at"], 7)
    for junk in ("", "abc", "1-", "1-2-3", "1';--", "9" * 17 + "-1"):
        if junk == "9" * 17 + "-1":
            news.decode_cursor(junk)  # far future, still a date
            continue
        with pytest.raises(HTTPException):
            news.decode_cursor(junk)


def test_cache_builds_once_and_drops_an_answer_read_before_a_change():
    news.clear_cache()
    calls = []
    build = lambda: calls.append(1) or {"n": len(calls)}  # noqa: E731
    first = news.cached_json("k", build)
    assert news.cached_json("k", build) == first and len(calls) == 1

    def changed_meanwhile():
        news.clear_cache()
        return {"old": True}

    news.clear_cache()
    news.cached_json("k", changed_meanwhile)
    assert b"old" not in news.cached_json("k", lambda: {"new": True})[0]
    news.clear_cache()
