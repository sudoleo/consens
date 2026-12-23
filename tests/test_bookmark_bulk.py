"""POST /bookmarks/bulk: one action on several chats, by the rules of the
single routes (routers/bookmarks.py)."""

from unittest.mock import patch

from app.api.routers import bookmarks as bookmarks_router
from app.services import chat_projects, persistence_guard
from app.services.chat_store import ChatStore
from test_chat_history import FakeChatDatabase
from test_chat_projects import _call, _create, _move, _seed

UID = "uid-1"


def _bulk(database, action, ids, **fields):
    return _call(database, "POST", "/bookmarks/bulk", {"action": action, "ids": ids, **fields})


def _entry(database, bookmark_id):
    return database.documents.get(("users", UID, "bookmarks", bookmark_id))


def _usage(database):
    [data] = [data for path, data in database.documents.items()
              if path[0] == persistence_guard.USAGE_COLLECTION and "bookmark_count" in data]
    return data


def _with_chats(database, ids):
    """Bookmarks that each stand for a saved chat."""
    _seed(database, ids)
    store = ChatStore(database)
    chats = {}
    for bookmark_id in ids:
        chats[bookmark_id] = store.create_chat(UID, execution_mode="agent")["id"]
        _entry(database, bookmark_id)["chat_id"] = chats[bookmark_id]
    return chats


def test_chats_are_settled_and_come_back_together():
    database = FakeChatDatabase()
    _seed(database, ["b1", "b2", "b3"])
    _entry(database, "b1").update(pinned=True)

    settled = _bulk(database, "archive", ["b1", "b2", "b1", "gone"])
    listed = [row["id"] for row in _call(database, "GET", "/bookmarks").json()["bookmarks"]]
    archived = [row["id"] for row in _call(database, "GET", "/bookmarks/archived").json()["bookmarks"]]
    back = _bulk(database, "unarchive", ["b1", "b2"])

    assert settled.json() == {"status": "success", "done": ["b1", "b2"], "failed": [], "missing": ["gone"]}
    assert listed == ["b3"] and sorted(archived) == ["b1", "b2"]
    # Never made by an action on it.
    assert _entry(database, "gone") is None
    assert back.json()["done"] == ["b1", "b2"]
    assert _entry(database, "b1")["archived"] is False and _entry(database, "b1")["pinned"] is True


def test_the_quota_holds_the_same_as_after_single_writes():
    together, single = FakeChatDatabase(), FakeChatDatabase()
    ids = [f"b{index}" for index in range(persistence_guard.BOOKMARKS_PER_TRANSACTION + 5)]
    for database in (together, single):
        _seed(database, ids)

    before = len(together.transaction_commits)
    assert _bulk(together, "archive", ids).json()["done"] == ids
    for bookmark_id in ids:
        assert _call(single, "PATCH", f"/bookmarks/{bookmark_id}/archive", {"archived": True}).status_code == 200

    # Two transactions for 25 chats, not one each.
    assert len(together.transaction_commits) - before == 2
    assert _usage(together)["bookmark_count"] == _usage(single)["bookmark_count"] == len(ids)
    assert _usage(together)["bookmark_bytes"] == _usage(single)["bookmark_bytes"]


def test_chats_move_into_a_project_only_while_it_is_there():
    database = FakeChatDatabase()
    _seed(database, ["b1", "b2"])
    project = _create(database, "Research")["id"]

    moved = _bulk(database, "move", ["b1", "b2"], project_id=project)
    out = _bulk(database, "move", ["b1"], project_id=None)
    unknown = _bulk(database, "move", ["b1"], project_id="p_000000000000")

    assert moved.json()["done"] == ["b1", "b2"]
    assert out.json()["done"] == ["b1"]
    assert unknown.status_code == 404 and unknown.json()["detail"]["code"] == "project_not_found"
    assert _entry(database, "b1")[chat_projects.FIELD] is None
    assert _entry(database, "b2")[chat_projects.FIELD] == project


def test_deleting_takes_the_whole_chats_along():
    database = FakeChatDatabase()
    chats = _with_chats(database, ["b1", "b2", "b3"])
    assert _move(database, "b3", _create(database, "Research")["id"]).status_code == 200

    deleted = _bulk(database, "delete", ["b1", "b2", "never"])

    assert deleted.json() == {"status": "success", "done": ["b1", "b2", "never"], "failed": [], "missing": []}
    assert _entry(database, "b1") is None and _entry(database, "b2") is None
    assert _entry(database, "b3") is not None
    left = {path[3] for path in database.documents if path[:3] == ("users", UID, "chats")}
    assert left == {chats["b3"]}
    assert _usage(database)["bookmark_count"] == 1


def test_a_chat_that_fails_holds_up_none_of_the_others():
    database = FakeChatDatabase()
    _with_chats(database, ["b1", "b2"])
    original = persistence_guard.delete_bookmark

    def failing(*, uid, doc_ref, db):
        if doc_ref.id == "b1":
            raise RuntimeError("Firestore unavailable")
        return original(uid=uid, doc_ref=doc_ref, db=db)
    with patch.object(bookmarks_router.persistence_guard, "delete_bookmark", failing):
        partly = _bulk(database, "delete", ["b1", "b2"])
        none = _bulk(database, "delete", ["b1"])

    assert partly.json()["done"] == ["b2"] and partly.json()["failed"] == ["b1"]
    assert none.status_code == 500


def test_an_account_on_its_way_out_changes_nothing():
    database = FakeChatDatabase()
    _with_chats(database, ["b1"])
    database.documents[persistence_guard.deletion_ref(database, UID).path] = {"status": "pending"}

    for action in ("archive", "move", "delete"):
        assert _bulk(database, action, ["b1"]).status_code == 403, action
    assert "archived" not in _entry(database, "b1")
    assert not any(path[0] == "chat_deletion_jobs" for path in database.documents)


def test_what_is_not_a_request_is_refused():
    database = FakeChatDatabase()
    _seed(database, ["b1"])
    many = [f"b{index}" for index in range(bookmarks_router.MAX_BULK_CHATS + 1)]

    assert _bulk(database, "archive", []).status_code == 422
    assert _bulk(database, "archive", many).status_code == 422
    assert _bulk(database, "burn", ["b1"]).status_code == 422
    assert _bulk(database, "archive", ["../other"]).json()["missing"] == ["../other"]
