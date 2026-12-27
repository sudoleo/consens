"""Unread answers of the sidebar's inbox (app/services/chat_inbox.py)."""
from datetime import timedelta
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers import bookmarks as bookmarks_router
from app.core.rate_limit import limiter
from app.services import account_changes, chat_inbox, persistence_guard
from app.services.account_changes import AccountChanges, RunSigns
from test_bookmarks import LIST_START, _ids, _list_bookmarks, _seed_bookmarks, _settle, _write_bookmark
from test_chat_history import FakeChatDatabase

UID = "uid-1"
TURN = "a" * 32
NEXT = "b" * 32


@pytest.fixture(autouse=True)
def inbox(monkeypatch):
    monkeypatch.setenv("INBOX_ACCESS", "all")
    hub = AccountChanges()
    monkeypatch.setattr(account_changes, "changes", hub)
    return hub


def turn(turn_id=TURN, status="completed", consensus="The answer.", **more):
    return {"id": turn_id, "status": status, "consensus": consensus, **more}


def stored(database, bookmark_id="b1"):
    return database.documents[("users", UID, "bookmarks", bookmark_id)]


def see(database, bookmark_id="b1", turn_id=TURN):
    limiter._storage.reset()
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(bookmarks_router.router)
    with patch.object(bookmarks_router, "verify_user_token", return_value=UID), \
            patch.object(bookmarks_router, "db_firestore", database):
        return TestClient(app).post(f"/bookmarks/{bookmark_id}/seen", headers={"Authorization": "Bearer token"},
                                    json={"turn_id": turn_id})


def answered(database, saved, bookmark_id="b1"):
    _write_bookmark(database, bookmark_id, {"timestamp": LIST_START, **chat_inbox.mark(UID, saved)})


# --- What is news ------------------------------------------------------------------

def test_an_account_without_the_inbox_gets_no_marks(monkeypatch):
    monkeypatch.setenv("INBOX_ACCESS", "")
    monkeypatch.setattr(chat_inbox, "is_user_admin", lambda uid: uid == "boss")
    assert chat_inbox.mark(UID, turn()) == {}
    assert chat_inbox.mark("boss", turn())[persistence_guard.NEWS_FIELD] == "done"

    def unavailable(uid):
        raise RuntimeError("no database")
    monkeypatch.setattr(chat_inbox, "is_user_admin", unavailable)
    assert chat_inbox.mark("boss", turn()) == {}


@pytest.mark.parametrize("saved,kind", [
    (turn(), "done"),
    (turn(status="pending"), "done"),  # the answer stands, its review goes on
    (turn(status="failed", agent_failure={"code": "provider_error"}), "failed"),
    (turn(status="failed"), "failed"),
    (turn(status="failed", agent_failure={"code": "cancelled"}), ""),
])
def test_a_stop_is_no_news_and_a_failure_is(saved, kind):
    assert chat_inbox.news(saved) == kind


@pytest.mark.parametrize("code", ["agent_tokens_exhausted", "agent_token_reservation", "limit_reached"])
def test_a_used_up_allowance_is_told_apart_until_the_next_answer(inbox, code):
    database = FakeChatDatabase()
    _seed_bookmarks(database, {"b1": {"query": "Q"}})

    def row(saved):
        database.documents[("users", UID, "bookmarks", "b1")].update(chat_inbox.mark(UID, saved))
        [entry] = _list_bookmarks(database, "/bookmarks").json()["bookmarks"]
        return entry["news"], entry.get("news_spent")

    assert row(turn(status="failed", agent_failure={"code": code})) == ("failed", True)
    assert row(turn("f" * 32, status="failed", agent_failure={"code": "provider_error"})) == ("failed", None)
    assert row(turn("e" * 32)) == ("done", None)


@pytest.mark.parametrize("answer,line", [
    ("", ""),
    ("**Yes.** It fits on *one* page.\n\nMore.", "Yes. It fits on one page."),
    ("# Result\n\nIt fits.", "It fits."),
    ("# Only a heading", "Only a heading"),
    ("---\n```python\nx = 1\n```\n| a | b |\n|---|---|\nThen words.", "Then words."),
    ("| a | b |", ""),
])
def test_the_line_under_the_name_is_the_first_that_says_something(answer, line):
    assert chat_inbox.gist(answer) == line


def test_a_long_line_ends_with_an_ellipsis():
    assert len(chat_inbox.gist("word " * 200)) <= chat_inbox.GIST_CHARS
    assert chat_inbox.gist("word " * 200).endswith("…")


# --- Read once, read everywhere ------------------------------------------------------

def test_an_answer_is_unread_until_somebody_has_it_in_front_of_them(inbox):
    database = FakeChatDatabase()
    _seed_bookmarks(database, {"b1": {"query": "Q"}})
    answered(database, turn())
    [row] = _list_bookmarks(database, "/bookmarks").json()["bookmarks"]
    assert (row["news"], row["news_turn"], row["gist"]) == ("done", TURN, "The answer.") and "seen_at" not in row

    start = inbox.cursor()
    assert see(database).json() == {"status": "success", "seen": True}
    [row] = _list_bookmarks(database, "/bookmarks").json()["bookmarks"]
    assert "news" not in row and row["seen_at"]
    [change] = inbox.since(UID, start)["changes"]
    assert change["entry"][persistence_guard.NEWS_FIELD] == "", "the other devices hear of it"
    assert see(database).json()["seen"] is False


def test_the_same_answer_saved_again_stays_read_and_a_new_one_is_news():
    database = FakeChatDatabase()
    _seed_bookmarks(database, {"b1": {"query": "Q"}})
    answered(database, turn())
    see(database)
    answered(database, turn(consensus="The corrected answer."))
    assert stored(database)[persistence_guard.NEWS_FIELD] == ""
    answered(database, turn(NEXT))
    assert stored(database)[persistence_guard.NEWS_FIELD] == "done"


def test_a_page_that_shows_the_answer_before_does_not_read_the_new_one():
    database = FakeChatDatabase()
    _seed_bookmarks(database, {"b1": {"query": "Q"}})
    answered(database, turn(NEXT))
    assert see(database, turn_id=TURN).json()["seen"] is False
    assert stored(database)[persistence_guard.NEWS_FIELD] == "done"


def test_reading_makes_no_entry_and_needs_a_real_name():
    database = FakeChatDatabase()
    assert see(database, "gone").json()["seen"] is False
    assert ("users", UID, "bookmarks", "gone") not in database.documents
    assert see(database, "no-such.name").status_code == 404


def test_settling_ends_the_news():
    database = FakeChatDatabase()
    _seed_bookmarks(database, {"b1": {"query": "Q"}})
    answered(database, turn())
    _settle(database, "b1", True)
    assert stored(database)[persistence_guard.NEWS_FIELD] == ""


# --- The list --------------------------------------------------------------------------

def test_the_first_page_brings_unread_and_working_chats_whatever_their_age(inbox):
    database = FakeChatDatabase()
    _seed_bookmarks(database, {
        "new": {"query": "New"}, "done": {"query": "Settled", "archived": True},
        "unread": {"query": "Old", "timestamp": LIST_START - timedelta(days=400), "inbox_news": "done", "inbox_gist": "It fits."},
        "works": {"query": "Older", "timestamp": LIST_START - timedelta(days=500)},
        "read": {"query": "Oldest", "timestamp": LIST_START - timedelta(days=600), "inbox_news": ""},
    })
    inbox.run_changed(UID, "works", {"chat_id": "c", "request": "r", "state": "running"})
    first = _list_bookmarks(database, "/bookmarks?limit=2").json()
    assert [row["id"] for row in first["bookmarks"]] == ["new"]
    assert sorted(row["id"] for row in first["inbox"]) == ["unread", "works"]
    assert [row["id"] for row in first["settled"]] == ["done"]
    later = _list_bookmarks(database, "/bookmarks?limit=5&cursor=" + first["next_cursor"])
    assert _ids(later) == ["unread", "works", "read"] and "inbox" not in later.json()


def test_without_the_inbox_the_list_is_as_it_was(monkeypatch):
    monkeypatch.setenv("INBOX_ACCESS", "")
    monkeypatch.setattr(chat_inbox, "is_user_admin", lambda uid: False)
    database = FakeChatDatabase()
    _seed_bookmarks(database, {"b1": {"query": "Q"}, "b2": {"query": "S", "archived": True}})
    found = _list_bookmarks(database, "/bookmarks").json()
    assert "inbox" not in found and "settled" not in found


# --- A question on its way ----------------------------------------------------------------

def test_the_other_pages_hear_what_is_asked_only_while_it_waits(inbox):
    signs = RunSigns(UID, "b1", {"chat_id": "c", "request": "r"})
    signs.frame("accepted", {})
    signs.frame("hold", {"hold": {"id": "h", "ask": "choice", "request": "By 31 March\n or 30 April? " + "x" * 400}})
    [run] = inbox.runs(UID)
    assert run["state"] == "waiting" and run["asks"].startswith("By 31 March or 30 April?")
    assert len(run["asks"]) == account_changes.ASKS_CHARS
    signs.frame("hold", {"hold": None})
    [run] = inbox.runs(UID)
    assert run["state"] == "running" and "asks" not in run


def snooze(database, until, version=0, bookmark_id="b1"):
    limiter._storage.reset()
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(bookmarks_router.router)
    with patch.object(bookmarks_router, "verify_user_token", return_value=UID), \
            patch.object(bookmarks_router, "db_firestore", database):
        return TestClient(app).patch(f"/bookmarks/{bookmark_id}/snooze", headers={"Authorization": "Bearer token"},
                                     json={"until": until, "version": version})


def future(days):
    return int((persistence_guard.utcnow() + timedelta(days=days)).timestamp() * 1000)


def test_reminders_are_on_the_first_page_and_do_not_change_read_receipts(inbox):
    database = FakeChatDatabase()
    _seed_bookmarks(database, {"new": {}, "b1": {"timestamp": LIST_START - timedelta(days=120), "query": "Q"}})
    start, friday = inbox.cursor(), future(3)
    assert snooze(database, friday).json()["version"] == 1
    [chat] = _list_bookmarks(database, "/bookmarks?limit=1").json()["inbox"]
    assert chat["snooze_until"] == friday and chat["snooze_version"] == 1
    assert "news" not in chat and "seen_at" not in chat
    [change] = inbox.since(UID, start)["changes"]
    assert change["entry"]["snooze_until"] == friday
    answered(database, turn())
    [chat] = _list_bookmarks(database, "/bookmarks").json()["inbox"]
    assert chat["news"] == "done" and chat["snooze_until"] == friday
    assert see(database).json()["seen"] is True
    seen = stored(database)["inbox_seen_at"]
    assert snooze(database, None, 1).status_code == 200
    assert stored(database)["inbox_seen_at"] == seen and stored(database)["inbox_news"] == ""


def test_only_the_latest_reminder_can_be_undone_and_a_hold_invalidates_it(inbox):
    database = FakeChatDatabase()
    _seed_bookmarks(database, {"b1": {"query": "Q"}})
    friday, monday = future(3), future(6)
    assert snooze(database, friday).status_code == 200
    assert snooze(database, monday, 1).status_code == 200
    assert snooze(database, None, 1).status_code == 409
    assert stored(database)["snooze_until"] == monday
    assert snooze(database, friday, 2).json()["version"] == 3
    chat_inbox.wake(UID, "b1", database, version=1)
    assert stored(database)["snooze_until"] == friday
    inbox.run_changed(UID, "b1", {"chat_id": "c", "request": "r", "state": "waiting"})
    assert snooze(database, monday, 3).status_code == 409
    chat_inbox.wake(UID, "b1", database)
    inbox.run_changed(UID, "b1", {"request": "r", "state": "over"})
    assert snooze(database, monday, 3).status_code == 409
    assert stored(database)["snooze_until"] is None
    assert _list_bookmarks(database, "/bookmarks").json()["inbox"] == []


def test_failures_new_messages_and_settle_end_reminders():
    database = FakeChatDatabase()
    _seed_bookmarks(database, {"b1": {"query": "Q"}})
    assert snooze(database, future(1)).status_code == 200
    answered(database, turn(status="failed"))
    assert stored(database)["snooze_until"] is None
    assert snooze(database, future(2), 2).status_code == 409
    assert see(database).json()["seen"] is True
    assert snooze(database, future(1), 2).status_code == 200
    chat_inbox.wake(UID, "b1", database, version=3)
    assert stored(database)["snooze_until"] is None
    assert snooze(database, future(1), 4).status_code == 200
    _settle(database, "b1", True)
    assert stored(database)["snooze_until"] is None
    assert snooze(database, future(1), 6).status_code == 404


def test_reminders_require_a_future_time_an_existing_chat_and_inbox_access(monkeypatch):
    database = FakeChatDatabase()
    assert snooze(database, future(1)).status_code == 404
    assert ("users", UID, "bookmarks", "b1") not in database.documents
    _seed_bookmarks(database, {"b1": {"query": "Q"}})
    for invalid in [True, "tomorrow", future(-1)]:
        assert snooze(database, invalid).status_code == 422
    monkeypatch.setattr(chat_inbox, "open_to", lambda uid: False)
    assert snooze(database, future(1)).status_code == 404


def test_a_change_between_commit_and_readback_cannot_supply_an_undo_version(monkeypatch):
    database = FakeChatDatabase()
    _seed_bookmarks(database, {"b1": {"query": "Q"}})
    write = persistence_guard.write_bookmark
    monday = future(6)

    def raced(**kwargs):
        write(**kwargs)
        return write(**{**kwargs, "current_guard": None, "patch": {"snooze_until": monday}})

    monkeypatch.setattr(persistence_guard, "write_bookmark", raced)
    assert snooze(database, future(3)).status_code == 409
    assert stored(database)["snooze_until"] == monday
