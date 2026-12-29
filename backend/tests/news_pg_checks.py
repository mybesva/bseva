"""B News against a real PostgreSQL database. Run one by name from tests/test_news_pg.py, each in its own process."""
from __future__ import annotations

import io
import os
import sys
import tempfile
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402
from PIL import Image  # noqa: E402
from sqlalchemy import event, text  # noqa: E402

from app import storage as _storage  # noqa: E402
from app.config import settings as _settings  # noqa: E402
from app.db import engine  # noqa: E402
from app.main import app  # noqa: E402
from app.security import create_access_token, hash_password  # noqa: E402

client = TestClient(app)
# Pictures go to a temporary folder, never to a configured cloud bucket.
os.environ.pop("S3_BUCKET", None)
_settings.supabase_url = ""
_storage.DOC_ROOT = Path(tempfile.mkdtemp(prefix="bseva-news-files-"))


def expect(cond, msg):
    if not cond:
        raise AssertionError(msg)


def _headers(role: str, *perms: str, access: bool = False) -> dict:
    uid = str(uuid.uuid4())
    with engine.begin() as c:
        c.execute(
            text("""INSERT INTO users (id, name, email, phone, role, password_hash, account_state)
                    VALUES (CAST(:id AS uuid), :n, :e, :ph, :r, :pw, 'active')"""),
            {"id": uid, "n": f"News {role}", "e": f"news-{uid[:8]}@example.com",
             "ph": f"+9191{uid.replace('-', '')[:8].translate(str.maketrans('abcdef', '123456'))}", "r": role,
             "pw": hash_password("News@Check123")},
        )
        for p in perms:
            c.execute(text("INSERT INTO admin_permissions (user_id, permission) VALUES (CAST(:u AS uuid), :p)"), {"u": uid, "p": p})
        if access:  # a Super Admin the owner let into News
            c.execute(text("""INSERT INTO platform_settings (key, value) VALUES ('news_admins', jsonb_build_array(CAST(:u AS text)))
                              ON CONFLICT (key) DO UPDATE SET value = platform_settings.value || EXCLUDED.value"""), {"u": uid})
        pw = c.execute(text("SELECT password_hash FROM users WHERE id = CAST(:id AS uuid)"), {"id": uid}).scalar_one()
    return {"Authorization": f"Bearer {create_access_token(uid, role, pw, mfa=True)}"}


def _editor() -> dict:
    return _headers("super_admin", access=True)


def _reset():
    from app import news

    with engine.begin() as c:
        c.execute(text("DELETE FROM news_stories"))
        c.execute(text("INSERT INTO platform_settings (key, value) VALUES ('news_live', 'true') ON CONFLICT (key) DO UPDATE SET value = 'true'"))
    news.clear_cache()


def _ok(res, status=200):
    expect(res.status_code == status, f"{res.request.method} {res.request.url}: {res.status_code} {res.text[:300]}")
    return res.json() if res.content else None


def _story(h, n="1", publish=True, pin=False, **fields) -> int:
    body = fields or {"title_en": f"Title {n}", "body_en": f"Body {n}"}
    sid = _ok(client.post("/api/v1/admin/news", json=body, headers=h))["id"]
    if publish:
        _ok(client.post(f"/api/v1/admin/news/{sid}/publish", json={"pin": pin}, headers=h))
    return sid


def _feed(**params) -> dict:
    return _ok(client.get("/api/v1/news", params=params))


def _png(color="orange") -> dict:
    buf = io.BytesIO()
    Image.new("RGB", (1600, 1200), color).save(buf, "PNG")
    return {"file": ("photo.png", buf.getvalue(), "image/png")}


def _files() -> list[str]:
    return sorted(p.name for p in (_storage.DOC_ROOT / "news").glob("*")) if (_storage.DOC_ROOT / "news").exists() else []


def check_only_news_admins_can_write():
    _reset()
    editor, other_super, plain = _editor(), _headers("super_admin"), _headers("admin", "view_news", "manage_news")
    sid = _story(editor)
    writes = [
        ("post", "/api/v1/admin/news"), ("put", f"/api/v1/admin/news/{sid}"), ("delete", f"/api/v1/admin/news/{sid}"),
        ("delete", f"/api/v1/admin/news/{sid}/image"),
        *[("post", f"/api/v1/admin/news/{sid}/{a}") for a in ("publish", "unpublish", "pin", "unpin")],
    ]
    body = {"title_en": "x", "body_en": "y"}
    for who, h in (("customer", _headers("customer")), ("pujari", _headers("pujari")), ("head", _headers("head_pujari")),
                   ("super admin without access", other_super), ("plain admin", plain), ("nobody", {})):
        for method, url in writes:
            res = client.request(method, url, headers=h, json=body)
            expect(res.status_code in (401, 403), f"{who} {method} {url}: {res.status_code}")
        res = client.post(f"/api/v1/admin/news/{sid}/image", headers=h, files=_png())
        expect(res.status_code in (401, 403), f"{who} image: {res.status_code}")
        seen = client.get("/api/v1/admin/news", headers=h).status_code
        expect(seen in (401, 403), f"{who} list: {seen}")
    expect(client.get("/api/v1/admin/news", headers=editor).status_code == 200, "super admin with access")
    for h in ({}, _headers("customer"), _headers("pujari")):
        expect(len(_ok(client.get("/api/v1/news", headers=h))["items"]) == 1, "everyone reads")


def check_order_paging_and_old_news():
    _reset()
    h = _editor()
    ids = [_story(h, str(i)) for i in range(25)]
    # The same moment for several stories: paging must neither skip nor repeat one.
    with engine.begin() as c:
        c.execute(text("UPDATE news_stories SET published_at = NOW() WHERE id = ANY(:ids)"), {"ids": ids[5:20]})
    pin = _story(h, "pinned", pin=True)
    seen, cursor, pages = [], None, 0
    while True:
        out = _feed(**({"cursor": cursor} if cursor else {}))
        seen += [s["id"] for s in out["items"]]
        pages += 1
        cursor = out["next_cursor"]
        if not cursor:
            break
    expect(pages == 3 and len(seen) == 26 == len(set(seen)), f"{pages} pages, {len(seen)} stories")
    expect(seen[0] == pin, "pinned card first")
    index = _ok(client.get("/api/v1/news/index"))
    expect(index["ids"] == seen and index["total"] == 26, "index is in reading order")
    # A story published while someone is reading does not shift their next page.
    first = _feed()
    _story(h, "breaking")
    second = _feed(cursor=first["next_cursor"])
    expect([s["id"] for s in second["items"]] == seen[11:21], "stable next page")
    expect(client.get("/api/v1/news", params={"cursor": "x'"}).status_code == 400, "bad cursor")


def check_drafts_stay_hidden():
    _reset()
    h = _editor()
    sid = _story(h, publish=False)
    expect(_feed()["items"] == [] and _ok(client.get("/api/v1/news/index")) == {"ids": [], "total": 0}, "draft hidden")
    expect(client.get(f"/api/v1/news/{sid}").status_code == 404, "draft link")
    expect(_ok(client.get("/api/v1/news/batch", params={"ids": str(sid)}))["items"] == [], "draft batch")
    expect(client.post(f"/api/v1/admin/news/{sid}/pin", headers=h).status_code == 400, "a draft cannot be first")
    at = _ok(client.post(f"/api/v1/admin/news/{sid}/publish", headers=h))["published_at"]
    expect(_ok(client.get(f"/api/v1/news/{sid}"))["title"] == "Title 1", "shared link")
    _ok(client.post(f"/api/v1/admin/news/{sid}/unpublish", headers=h))
    expect(_feed()["items"] == [], "unpublished at once")
    expect(_ok(client.post(f"/api/v1/admin/news/{sid}/publish", headers=h))["published_at"] == at, "keeps its place")


def check_one_pinned_card():
    _reset()
    h = _editor()
    a, b = _story(h, "a", pin=True), _story(h, "b", pin=True)
    expect([s["pinned"] for s in _feed()["items"]] == [True, False] and _feed()["items"][0]["id"] == b, "newest pin wins")
    _ok(client.post(f"/api/v1/admin/news/{a}/unpin", headers=h))
    expect(_feed()["items"][0]["pinned"], "unpinning another story changes nothing")
    _ok(client.post(f"/api/v1/admin/news/{b}/unpublish", headers=h))
    expect(not _feed()["items"][0]["pinned"], "unpublishing clears it")
    expect(_ok(client.get("/api/v1/admin/news", headers=h))["pinned_id"] is None, "admin sees no first card")


def check_languages_and_publish_rules():
    _reset()
    h = _editor()
    te = _story(h, title_te="తెలుగు", body_te="వార్త")
    expect(all(_feed(lang=lang)["items"][0]["lang"] == "te" for lang in ("en", "hi", "te", "kn")), "fallback")
    half = _story(h, publish=False, title_en="Only a headline")
    expect(client.post(f"/api/v1/admin/news/{half}/publish", headers=h).status_code == 400, "half a story")
    res = client.put(f"/api/v1/admin/news/{te}", json={"title_te": "తెలుగు"}, headers=h)
    expect(res.status_code == 400, "a live story cannot be broken")
    expect(client.post("/api/v1/admin/news", json={"title_en": " "}, headers=h).status_code == 400, "empty")
    expect(client.post("/api/v1/admin/news", json={"title_en": "x" * 101}, headers=h).status_code == 400, "long")
    _ok(client.put(f"/api/v1/admin/news/{te}", json={"title_en": "New", "body_en": "Text"}, headers=h))
    expect(_feed()["items"][0]["title"] == "New", "an edit is live at once")


def check_picture_life():
    _reset()
    h = _editor()
    sid = _story(h)
    url = f"/api/v1/admin/news/{sid}/image"
    first = _ok(client.post(url, files=_png(), headers=h))["image_url"]
    expect(len(_files()) == 1, "one file")
    res = client.get(first)
    expect(res.headers["content-type"] == "image/webp" and "immutable" in res.headers["cache-control"], "served")
    expect(Image.open(io.BytesIO(res.content)).size == (960, 720) and len(res.content) < 60 * 1024, "small")
    second = _ok(client.post(url, files=_png("navy"), headers=h))["image_url"]
    expect(second != first and len(_files()) == 1 and client.get(first).status_code == 404, "replaced file is gone")
    bad = client.post(url, files={"file": ("a.png", b"not a picture", "image/png")}, headers=h)
    expect(bad.status_code == 400 and client.get(second).status_code == 200, "a bad file keeps the old picture")
    expect(client.post("/api/v1/admin/news/999999/image", files=_png(), headers=h).status_code == 404, "no story")
    expect(len(_files()) == 1, "nothing left behind")
    _ok(client.delete(url, headers=h))
    expect(_files() == [] and _feed()["items"][0]["image_url"] is None, "removed")
    _ok(client.post(url, files=_png(), headers=h))
    _ok(client.delete(f"/api/v1/admin/news/{sid}", headers=h))
    expect(_files() == [] and _feed()["items"] == [], "deleting the story deletes its file")
    for name in ("..%2F..%2Fsecret", "x.webp", "a" * 32 + ".png"):
        expect(client.get(f"/api/v1/news/media/{name}").status_code in (400, 404), name)


def check_reading_is_light():
    _reset()
    h = _editor()
    for i in range(12):
        _story(h, str(i))
    statements: list[str] = []
    event.listen(engine, "before_cursor_execute", lambda _c, _cur, sql, *_a: statements.append(sql))
    for _ in range(50):
        _feed()
        _ok(client.get("/api/v1/news/index"))
    # Two answers built once each, and one look per answer at whether News is live.
    expect(len(statements) <= 5, f"{len(statements)} queries for 100 reads")
    expect(all(("news_stories" in s or "platform_settings" in s) and s.lstrip().upper().startswith("SELECT") for s in statements), str(statements))
    res = client.get("/api/v1/news")
    expect("max-age=60" in res.headers["cache-control"] and len(res.content) < 12_000, "cacheable and small")
    again = client.get("/api/v1/news", headers={"If-None-Match": res.headers["etag"]})
    expect(again.status_code == 304 and not again.content, "304 when nothing changed")
    with engine.connect() as c:
        c.execute(text("SET enable_seqscan = off"))
        plan = "\n".join(r[0] for r in c.execute(text(
            """EXPLAIN SELECT id FROM news_stories WHERE status = 'published' AND NOT is_pinned
               AND (published_at, id) < (NOW(), 5) ORDER BY published_at DESC, id DESC LIMIT 11""")))
    expect("idx_news_stories_feed" in plan and "Sort" not in plan, plan)


def check_unread_batch():
    _reset()
    h = _editor()
    ids = [_story(h, str(i)) for i in range(4)]
    get = lambda v: client.get("/api/v1/news/batch", params={"ids": v})  # noqa: E731
    out = _ok(get(f"{ids[2]},{ids[0]},999999,{ids[0]}"))
    expect([s["id"] for s in out["items"]] == [ids[2], ids[0]], "asked order, missing ones left out")
    for bad in (",", "a", "1,-2", ",".join(["1"] * 11), str(2**63)):
        expect(get(bad).status_code == 400, bad)


if __name__ == "__main__":
    name = sys.argv[1]
    globals()[f"check_{name}"]()
    print(f"PASS {name}")
