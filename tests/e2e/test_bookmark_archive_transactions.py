"""Settle and unarchive on native Firestore: the list's projection, the
archive's equality filter and the Python-side ordering on real queries. Every
list read is a reload: a settled chat stays out of it until it is unarchived
or gets new content."""
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers import bookmarks as bookmarks_router
from app.core.rate_limit import limiter
from app.services import persistence_guard
from native_support import native_db

START = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc)


def request(db, uid, method, path, body=None):
    limiter._storage.reset()
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(bookmarks_router.router)
    with patch.object(bookmarks_router, "verify_user_token", return_value=uid), \
            patch.object(bookmarks_router, "db_firestore", db):
        response = TestClient(app).request(method, path, headers={"Authorization": "Bearer token"}, json=body)
    assert response.status_code == 200, response.text
    return response.json()


def save(db, uid, bookmark_id, patch_data):
    ref = db.collection("users").document(uid).collection("bookmarks").document(bookmark_id)
    return persistence_guard.write_bookmark(uid=uid, doc_ref=ref, patch=patch_data, db=db)


def ids(rows):
    return [row["id"] for row in rows]


def test_native_settled_chats_leave_every_list_and_come_back(native_db):
    db, uid = native_db, native_db.owner()
    db.tracked(persistence_guard.USAGE_COLLECTION, persistence_guard._owner_key("bookmarks", uid))
    for index, bookmark_id in enumerate(("b1", "b2", "b3", "b4")):
        save(db, uid, bookmark_id, {"query": f"Question {index}", "timestamp": START - timedelta(minutes=index),
                                    **({"pinned": True, "pinned_at": START} if bookmark_id == "b3" else {})})

    request(db, uid, "PATCH", "/bookmarks/b2/archive", {"archived": True})
    settled = request(db, uid, "PATCH", "/bookmarks/b3/archive", {"archived": True})["bookmark"]
    first = request(db, uid, "GET", "/bookmarks?limit=2")
    second = request(db, uid, "GET", "/bookmarks?limit=2&cursor=" + first["next_cursor"])
    archive = request(db, uid, "GET", "/bookmarks/archived")["bookmarks"]

    assert settled["archived"] is True and settled["archived_at"] and settled["pinned"] is True
    assert ids(first["bookmarks"]) == ["b1"] and first["has_more"] is True
    assert ids(second["bookmarks"]) == ["b4"]
    assert first["pinned"] == []
    assert ids(archive) == ["b3", "b2"]

    # A follow-up asked in the settled chat: active again, in the same write.
    save(db, uid, "b2", {"query": "A follow-up", "timestamp": START + timedelta(minutes=5)})
    restored = request(db, uid, "PATCH", "/bookmarks/b3/archive", {"archived": False})["bookmark"]
    after = request(db, uid, "GET", "/bookmarks")

    assert restored["archived"] is False and restored["archived_at"] is None
    assert ids(after["bookmarks"]) == ["b2", "b1", "b3", "b4"]
    assert ids(after["pinned"]) == ["b3"]
    assert request(db, uid, "GET", "/bookmarks/archived")["bookmarks"] == []
