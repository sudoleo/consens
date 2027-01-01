"""What an account's other open pages hear of a change, and what it costs."""
import asyncio
import json
import sys
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from firebase_admin import firestore

import main
from app.api.routers import account_changes as router_module
from app.api.routers import agent as agent_router
from app.api.routers import bookmarks
from app.core.rate_limit import api_uid_limiter, limiter
from app.services import account_changes, chat_projects, live_board, persistence_guard, push
from app.services.account_changes import AccountChanges, RunSigns
from test_agent_runs import AUTH, api, store  # noqa: F401 (fixtures)
from test_chat_history import FakeChatDatabase

UID = "changes-owner"


@pytest.fixture
def hub(monkeypatch):
    limiter.reset()
    api_uid_limiter.reset()
    made = AccountChanges()
    monkeypatch.setattr(account_changes, "changes", made)
    monkeypatch.setattr(router_module, "changes", made)
    return made


@pytest.fixture
def client(hub, monkeypatch):
    def verify(token):
        if not token.startswith("good-"):
            raise ValueError("no")
        return token.removeprefix("good-")
    monkeypatch.setattr(router_module, "verify_user_token", verify)
    return TestClient(main.app)


def get(client, path="/api/my/changes?wait=1", who=UID):
    return client.get(path, headers={"Authorization": f"Bearer good-{who}"})


def names(found):
    return [(change["kind"], change["id"]) for change in found["changes"]]


# --- The positions ---------------------------------------------------------------

def test_a_page_that_comes_back_gets_each_chat_that_changed_once(hub):
    start = hub.cursor()
    for title in ("one", "two"):
        hub.chat_changed(UID, "b_1", {"title": title, "turn_id": "t"})
    hub.chat_changed(UID, "b_2", {"title": "other"})
    hub.chat_changed("someone-else", "b_3", {"title": "not theirs"})
    found = hub.since(UID, start)
    assert found["all"] is False and names(found) == [("chat", "b_1"), ("chat", "b_2")]
    assert found["changes"][0]["entry"]["title"] == "two"
    assert hub.since(UID, found["cursor"])["changes"] == []


@pytest.mark.parametrize("cursor", ["", "nonsense", "abc.3", "{epoch}.99", "{epoch}.", "{epoch}.²"])
def test_an_unknown_position_asks_the_page_to_compare_once(hub, cursor):
    hub.chat_gone(UID, "b_1")
    found = hub.since(UID, cursor.replace("{epoch}", hub.epoch))
    assert found["all"] is True and found["changes"] == []
    assert hub.since(UID, found["cursor"])["all"] is False


def test_too_many_changes_are_forgotten_and_that_is_said(monkeypatch):
    hub = AccountChanges(max_changes=3)
    start = hub.cursor()
    for number in range(5):
        hub.chat_gone(UID, f"b_{number}")
    assert hub.since(UID, start)["all"] is True
    assert names(hub.since(UID, f"{hub.epoch}.2")) == [("chat", "b_2"), ("chat", "b_3"), ("chat", "b_4")]


def test_a_forgotten_account_is_told_to_compare_and_an_untouched_one_is_not():
    hub = AccountChanges(max_accounts=2)
    start = hub.cursor()
    for uid in ("a", "b", "c"):
        hub.chat_gone(uid, "b_1")
    assert hub.since("a", start)["all"] is True
    assert hub.since("a", hub.cursor())["all"] is False
    assert hub._bytes == sum(account.bytes for account in hub._accounts.values())


def test_one_huge_question_does_not_stay_in_memory():
    hub = AccountChanges(max_bytes=1000)
    start = hub.cursor()
    hub.chat_changed(UID, "b_1", {"query": "x" * 5000})
    assert hub._bytes == 0 and hub.since(UID, start)["all"] is True


# --- What is told ------------------------------------------------------------------

def test_the_limit_of_all_accounts_holds_while_their_pages_are_open():
    """Counted is what Python holds: an emoji in a title does not count as four letters."""
    async def scenario():
        hub = AccountChanges(max_total_bytes=20_000)
        for account in range(30):
            hub._join(f"u{account}")
        heard = {}
        for account in range(30):
            for chat in range(5):
                hub.tell(f"u{account}", "chat", f"b_{chat}", {"title": "🚆" + "Train " * 30})
            heard[account] = hub.cursor()
        held = sum(sys.getsizeof(change[1]) for account in hub._accounts.values() for change in account.changes.values())
        assert held == hub._bytes <= 20_000
        # Who heard everything goes on; who comes back from before compares once.
        assert [hub.since("u0", heard[0])[key] for key in ("all", "changes")] == [False, []]
        assert hub.since("u0", f"{hub.epoch}.1")["all"] is True
        assert len(hub.since("u29", heard[28])["changes"]) == 5 and hub.listening("u0")
    asyncio.run(scenario())


def test_an_entry_says_what_the_list_shows_and_never_the_answer(hub):
    hub.chat_changed(UID, "b_1", {
        "query": "Rent or buy?", "title": "Rent", "turn_id": "turn-7", "timestamp": firestore.SERVER_TIMESTAMP,
        "responses": {"consensus": "a secret answer"}, "sources": [1, 2]})
    [change] = hub.since(UID, f"{hub.epoch}.0")["changes"]
    assert "secret" not in json.dumps(change)
    assert change["turn"] == "turn-7"
    assert change["entry"]["list_summary"]["has_consensus"] is True and change["entry"]["list_summary"]["source_count"] == 2
    assert datetime.fromisoformat(change["entry"]["timestamp"]).tzinfo


def saved(db, bookmark_id, **data):
    ref = db.collection("users").document(UID).collection("bookmarks").document(bookmark_id)
    return ref, persistence_guard.write_bookmark(uid=UID, db=db, doc_ref=ref, patch={
        "query": "Q", "title": "T", "timestamp": datetime.now(timezone.utc), **data})


def test_every_way_a_chat_changes_is_told(hub):
    db = FakeChatDatabase()
    start = hub.cursor()
    one, _ = saved(db, "b_1")
    two, _ = saved(db, "b_2")
    assert names(hub.since(UID, start)) == [("chat", "b_1"), ("chat", "b_2")]
    start = hub.cursor()
    assert persistence_guard.mark_bookmarks(uid=UID, doc_refs=[one, two], patch={"archived": True}, db=db) == {"b_1", "b_2"}
    assert [change["entry"]["archived"] for change in hub.since(UID, start)["changes"]] == [True, True]
    start = hub.cursor()
    persistence_guard.delete_bookmark(uid=UID, doc_ref=one, db=db)
    assert hub.since(UID, start)["changes"] == [{"kind": "chat", "id": "b_1", "gone": True}]
    start = hub.cursor()
    project = chat_projects.create(db, UID, "Garden")
    assert hub.since(UID, start)["changes"] == [{"kind": "projects", "id": "projects", "projects": [project]}]


def test_a_chat_of_a_computer_is_told_where_it_stands(hub):
    db = FakeChatDatabase()
    garden, home = (chat_projects.create(db, UID, name)["id"] for name in ("Garden", "Home"))
    one, two = "a" * 32, "b" * 32
    start = hub.cursor()
    chat_projects.move_plan_chats(db, UID, [one, two], garden)
    assert [(change["kind"], change["id"], change["project_id"]) for change in hub.since(UID, start)["changes"]] == [
        ("place", one, garden), ("place", two, garden)]
    start = hub.cursor()
    chat_projects.move_plan_chats(db, UID, [one], garden)
    assert hub.since(UID, start)["changes"] == [], "it stands there already"
    chat_projects.move_plan_chats(db, UID, [one], None)
    chat_projects.delete(db, UID, garden)
    assert hub.since(UID, start)["changes"] == [
        {"kind": "place", "id": one, "project_id": None},
        {"kind": "projects", "id": "projects", "projects": [entry for entry in chat_projects.list_projects(db, UID) if entry["id"] == home]}]


def test_a_refused_write_is_not_told(hub):
    db = FakeChatDatabase()
    ref, _ = saved(db, "b_1")
    start = hub.cursor()
    with pytest.raises(persistence_guard.PersistenceConflictError):
        persistence_guard.write_bookmark(uid=UID, db=db, doc_ref=ref, patch={"title": "x"}, current_guard=lambda _: False)
    assert hub.since(UID, start)["changes"] == []


def test_a_save_stands_when_nobody_can_be_told(hub, monkeypatch):
    monkeypatch.setattr(hub, "tell", lambda *_: 1 / 0)
    _, stored = saved(FakeChatDatabase(), "b_1")
    assert stored["title"] == "T"


# --- Runs ----------------------------------------------------------------------------

def test_a_run_is_told_from_its_begin_to_its_answer(hub):
    signs = RunSigns(UID, "b_1", {"chat_id": "c", "request": "r1", "turn": {"question": "Q"}})
    heard = []

    def hear():
        heard.extend(change["state"] for change in hub.since(UID, hear.at)["changes"])
        hear.at = hub.cursor()
    hear.at = hub.cursor()
    for kind, data in [("accepted", {}), ("delta", {}), ("hold", {"hold": {"id": "h"}}), ("hold", {"hold": None}),
                       ("handover", {}), ("review", {}), ("final", {})]:
        signs.frame(kind, data)
        hear()
    signs.close()
    hear()
    assert heard == ["running", "waiting", "running", "over"]
    assert hub.runs(UID) == []


def test_a_page_that_joins_hears_of_the_runs_under_way(hub):
    RunSigns(UID, "b_1", {"chat_id": "c", "request": "r1", "turn": {}}).frame("accepted", {})
    assert [(run["id"], run["request"], run["state"]) for run in hub.runs(UID)] == [("b_1", "r1", "running")]


def test_an_older_run_does_not_end_the_newer_one_of_its_chat(hub):
    old = RunSigns(UID, "b_1", {"request": "r1"})
    old.frame("accepted", {})
    RunSigns(UID, "b_1", {"request": "r2"}).frame("accepted", {})
    old.close()
    assert [run["request"] for run in hub.runs(UID)] == ["r2"]


def test_a_temporary_chat_and_a_watch_stay_silent(hub):
    signs = RunSigns(UID, "b_1", {"request": "r"}, silent=True)
    start = hub.cursor()
    signs.frame("accepted", {})
    signs.close()
    assert hub.since(UID, start)["changes"] == []
    # The pages only learn that the list of the Watches says something else now.
    hub.watches_changed(UID)
    hub.watches_changed(UID)
    assert hub.since(UID, start)["changes"] == [{"kind": "watches", "id": "watches"}]
    assert hub.runs(UID) == []


def test_a_watch_runs_on_where_the_pages_cannot_be_told(hub, monkeypatch):
    monkeypatch.setattr(hub, "tell", lambda *_: 1 / 0)
    hub.watches_changed(UID)


# --- The line --------------------------------------------------------------------------

def test_the_line_wakes_with_a_change_from_another_thread(hub):
    async def scenario():
        line = hub.follow(UID, hub.cursor(), seconds=20)
        first = await anext(line)
        assert first["changes"] == [] and first["runs"] == []
        waiting = asyncio.ensure_future(anext(line))
        await asyncio.sleep(0.02)
        await asyncio.to_thread(hub.chat_gone, UID, "b_1")
        found = await asyncio.wait_for(waiting, 2)
        await line.aclose()
        return found
    assert names(asyncio.run(scenario())) == [("chat", "b_1")]
    assert not any(account.lines for account in hub._accounts.values())


@pytest.mark.parametrize("end", [lambda hub: hub.close(UID), lambda hub: hub.begin_shutdown()])
def test_the_lines_end_with_the_account_and_with_the_server(hub, end):
    async def scenario():
        line = hub.follow(UID, "", seconds=20)
        await anext(line)
        waiting = asyncio.ensure_future(anext(line, "over"))
        await asyncio.sleep(0.02)
        end(hub)
        return await asyncio.wait_for(waiting, 2)
    assert asyncio.run(scenario()) == "over"
    assert UID not in hub._accounts


def test_the_oldest_line_makes_room(monkeypatch):
    async def scenario():
        hub = AccountChanges(max_lines=1)
        first = hub.follow(UID, "", seconds=20)
        await anext(first)
        second = hub.follow(UID, "", seconds=20)
        await anext(second)
        assert await asyncio.wait_for(anext(first, "over"), 2) == "over"
        await second.aclose()
    asyncio.run(scenario())


# --- The route ---------------------------------------------------------------------------

def test_the_route_needs_the_header_of_the_account(client):
    assert client.get("/api/my/changes?wait=1").status_code == 401
    assert client.get("/api/my/changes?wait=1", headers={"Authorization": "Bearer bad"}).status_code == 401
    client.cookies.set("session", "good-" + UID)
    assert client.get("/api/my/changes?wait=1").status_code == 401


def test_a_waiting_request_brings_the_entry_as_the_list_names_it(client, hub):
    start = hub.cursor()
    saved(FakeChatDatabase(), "b_1", title="Rent", title_source="user")
    answer = get(client, f"/api/my/changes?wait=1&after={start}")
    assert answer.headers["cache-control"].startswith("private, no-store")
    [change] = answer.json()["changes"]
    row = bookmarks._bookmark_meta("b_1", {"query": "Q", "title": "Rent", "title_source": "user"})
    assert change["bookmark"].keys() == row.keys() and change["bookmark"]["title"] == "Rent"
    assert "entry" not in change
    assert get(client, who="someone-else").json() == {"cursor": answer.json()["cursor"], "changes": [], "all": True, "runs": [], "news": {}}


def test_both_ways_bring_a_run_under_way_with_its_times(client, hub, monkeypatch):
    """A turn carries Firestore's times, and one in hand its "now"."""
    begun = datetime(2026, 12, 28, 21, 23, tzinfo=timezone.utc)
    turn = {"id": "t_1", "created_at": begun, "updated_at": firestore.SERVER_TIMESTAMP}
    hub.run_changed(UID, "b_1", {"chat_id": "c_1", "request": "r_1", "state": "running", "turn": turn})
    monkeypatch.setattr(router_module, "WAIT_SECONDS", 0.05)
    monkeypatch.setattr(router_module, "LINE_SECONDS", 0.05)
    waited = get(client, f"/api/my/changes?wait=1&after={hub.cursor()}")
    streamed = get(client, f"/api/my/changes?after={hub.cursor()}")
    assert (waited.status_code, streamed.status_code) == (200, 200)
    [frame] = [line for line in streamed.text.splitlines() if line.startswith("data: ")]
    [run] = waited.json()["runs"]
    assert json.loads(frame.removeprefix("data: "))["runs"] == [run]
    assert datetime.fromisoformat(run["turn"]["created_at"]) == begun
    assert datetime.fromisoformat(run["turn"]["updated_at"]).tzinfo


def test_a_wait_without_news_ends_with_the_position(client, hub, monkeypatch):
    monkeypatch.setattr(router_module, "WAIT_SECONDS", 0.05)
    start = hub.cursor()
    assert get(client, f"/api/my/changes?wait=1&after={start}").json() == {
        "cursor": start, "changes": [], "all": False, "runs": [], "news": {}}


def test_the_stream_says_first_where_the_page_stands(client, hub, monkeypatch):
    monkeypatch.setattr(router_module, "LINE_SECONDS", 0.05)
    hub.chat_gone(UID, "b_1")
    answer = get(client, f"/api/my/changes?after={hub.epoch}.0")
    assert answer.headers["content-type"].startswith("text/event-stream")
    assert "no-transform" in answer.headers["cache-control"]
    assert answer.text.startswith(":") and answer.text.count("event: changes") == 1
    data = json.loads(answer.text.split("data: ")[1].split("\n")[0])
    assert names(data) == [("chat", "b_1")]


@pytest.mark.usefixtures("deepseek_default_agent")
def test_another_page_is_told_all_it_needs_to_follow_a_run(api, monkeypatch, hub):  # noqa: F811 (fixture)
    """The turn as it is announced repeats its settings: recover_only refuses
    a request that names others."""
    client, _store, _calls = api
    told = []
    monkeypatch.setattr(hub, "run_changed", lambda uid, chat, run: told.append(run))
    chat_id = client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]
    payload = {"chat_id": chat_id, "question": "Hi", "client_request_id": "told-1", "bookmark_id": "agent_told",
               "reasoning_effort": "high"}
    assert client.post("/agent", json=payload, headers=AUTH).status_code == 200
    assert [run["state"] for run in told] == ["running", "over"]
    assert (told[0]["turn"]["question"], told[0]["request"]) == ("Hi", "told-1")
    assert told[0]["turn"]["agent_settings"]["selection"] == {"model_id": None, "reasoning_effort": "high"}


@pytest.mark.usefixtures("deepseek_default_agent")
def test_the_iphones_display_calls_a_chat_what_the_list_calls_it(api, monkeypatch):  # noqa: F811 (fixture)
    client, _store, _calls = api
    told = []
    monkeypatch.setattr(live_board, "running", lambda uid, chat, state, since, name: told.append((uid, chat, name)))
    chat_id = client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]
    payload = {"chat_id": chat_id, "question": "  Can a heat\npump do it?", "client_request_id": "named-1", "bookmark_id": "agent_told"}
    assert client.post("/agent", json=payload, headers=AUTH).status_code == 200
    [(uid, *_)] = told
    entry = agent_router.db_firestore.collection("users").document(uid).collection("bookmarks").document("agent_told")
    assert entry.get().to_dict()["title"] == "Can a heat pump do it?"
    entry.update({"title": "Heat pump"})
    assert client.post("/agent", json={**payload, "question": "And now?", "client_request_id": "named-2"}, headers=AUTH).status_code == 200
    assert told == [(uid, "agent_told", "Can a heat pump do it?"), (uid, "agent_told", "Heat pump")]


def test_nothing_is_kept_longer_than_a_day(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(account_changes, "time", SimpleNamespace(monotonic=lambda: now[0]))
    assert account_changes.KEPT_SECONDS + account_changes.SWEEP_SECONDS <= 86400
    changes = AccountChanges()
    start = changes.cursor()
    changes.chat_changed(UID, "b_old", {"title": "Eggs"})
    changes.news_changed(UID, "b_old", "done")
    now[0] += account_changes.KEPT_SECONDS / 2
    changes.news_changed(UID, "b_new", "done")
    assert changes.forget_old() and set(changes.news(UID)) == {"b_old", "b_new"}
    now[0] += account_changes.KEPT_SECONDS / 2
    assert changes.forget_old() and changes.news(UID) == {"b_new": "done"}
    # A page that was away for longer compares its list, once.
    assert changes.since(UID, start)["all"] is True
    now[0] += account_changes.KEPT_SECONDS
    assert not changes.forget_old()
    assert (changes._accounts, changes._news, changes._bytes) == ({}, {}, 0)


def test_the_sweep_goes_on_while_something_is_left(monkeypatch):
    begun, left = [], [True, False]
    monkeypatch.setattr(account_changes.threading, "Timer", lambda seconds, work: begun.append((seconds, work)) or SimpleNamespace(start=lambda: None))
    sweep = account_changes.Sweep(lambda: left.pop(0))
    sweep.arm()
    sweep.arm()
    assert [seconds for seconds, _ in begun] == [account_changes.SWEEP_SECONDS]
    begun[-1][1]()
    assert len(begun) == 2
    begun[-1][1]()
    assert len(begun) == 2


def test_a_deleted_account_leaves_nothing_in_memory(hub, told, monkeypatch):
    push.tell(UID, "b_told", push.DONE)
    monkeypatch.setattr(hub, "listening", lambda _uid: True)
    push.tell(UID, "b_held", push.DONE)
    push.tell("another", "b_told", push.DONE)
    hub.chat_changed(UID, "b_told", {"title": "Eggs"})
    hub.close(UID)
    push.forget(UID)
    assert hub.news(UID) == {} and UID not in hub._accounts or not hub._accounts[UID].changes
    assert [key for key in (*push._told, *push._held) if key[0] == UID] == []
    assert hub.news("another") == {"b_told": "done"}


# --- What the devices are told -----------------------------------------------------

@pytest.fixture
def told(hub, monkeypatch):
    """The push messages begun, with somebody's page open where a test says so."""
    begun = []
    push._none.clear()
    push._held.clear()
    push._told.clear()
    monkeypatch.setattr(push, "enabled", lambda: True)
    monkeypatch.setattr(push, "_pool", SimpleNamespace(submit=lambda _work, _uid, chat, kind, *question: begun.append((chat, kind, *question)) or push._room.release()))
    return begun


@pytest.fixture
def pages_had_their_time(monkeypatch):
    """Lets the time run out that a page has to say it is being read: on a real clock a busy machine is late for it."""
    timers, at_work = [], []

    class Timer:
        def __init__(self, _seconds, work, args):
            self.go, self.off = lambda: work(*args), False
            timers.append(self)

        def start(self):
            pass

        def cancel(self):
            self.off = True

    monkeypatch.setattr(push, "threading", SimpleNamespace(Timer=Timer, current_thread=lambda: at_work[-1]))

    def run_out():
        for timer in timers:
            if not timer.off:
                at_work.append(timer)
                timer.go()
        timers.clear()
    return run_out


def test_nobody_is_told_what_is_being_read_on_another_device(client, hub, told, pages_had_their_time, monkeypatch):
    monkeypatch.setattr(hub, "listening", lambda uid: uid == UID)
    push.tell(UID, "b_1", push.DONE)
    assert hub.news(UID) == {"b_1": "done"}, "the open pages are asked"
    assert client.post("/api/my/changes/seen", json={"chat": "b_1"}, headers={"Authorization": f"Bearer good-{UID}"}).status_code == 204
    push.tell(UID, "b_2", push.DONE)
    assert told == []
    pages_had_their_time()
    assert told == [("b_2", "done")] and hub.news(UID) == {"b_2": "done"}


def test_a_task_without_a_chat_waits_for_no_page(hub, told, monkeypatch):
    monkeypatch.setattr(hub, "listening", lambda _uid: True)
    assert push.tell(UID, "", "off")
    assert told == [("", "off")] and hub.news(UID) == {}


def test_without_an_open_page_the_message_goes_at_once(hub, told):
    push.tell(UID, "b_1", push.WAITING)
    assert told == [("b_1", "waiting")]


def test_helper_questions_wait_independently_for_the_readers_word(hub, told, pages_had_their_time, monkeypatch):
    monkeypatch.setattr(hub, "listening", lambda _uid: True)
    a, b = "a" * 32, "b" * 32
    for key in (a, b, a):
        push.tell(UID, "b_1", push.WAITING, key)
    push.over(UID, "b_1", a)
    pages_had_their_time()
    assert told == [("b_1", "waiting", b)]
    assert not push.tell(UID, "b_1", push.WAITING, b)
    push.over(UID, "b_1", b)
    assert told[-1] == ("b_1", "over", b)
    assert hub.news(UID) == {"b_1": "waiting"}
    push.over(UID, "b_1")
    assert hub.news(UID) == {}


@pytest.mark.parametrize("delayed", [True, False])
def test_main_question_retracts_without_cancelling_a_waiting_helper(hub, told, pages_had_their_time, monkeypatch, delayed):
    key = "a" * 32
    monkeypatch.setattr(hub, "listening", lambda _uid: delayed)
    push.tell(UID, "b_1", push.WAITING, key)
    push.tell(UID, "b_1", push.WAITING)
    push.over(UID, "b_1", "main")
    pages_had_their_time()
    expected = [("b_1", "waiting", key)]
    if not delayed:
        expected += [("b_1", "waiting"), ("b_1", "over", "main")]
    assert told == expected
    assert hub.news(UID) == {"b_1": "waiting"}
    push.over(UID, "b_1", key, last=True)
    assert told == expected + [("b_1", "over", key)]
    assert not push._told.get((UID, "b_1")) and not push._held and not hub.news(UID)


def test_the_newer_of_two_waiting_messages_counts(hub, told, pages_had_their_time, monkeypatch):
    monkeypatch.setattr(hub, "listening", lambda _uid: True)
    push.tell(UID, "b_1", push.WAITING)
    push.tell(UID, "b_1", push.DONE)
    assert told == []
    pages_had_their_time()
    assert told == [("b_1", "done")]


def test_what_was_read_goes_from_the_other_devices_once(hub, told):
    push.tell(UID, "b_1", push.DONE)
    push.over(UID, "b_1")
    push.over(UID, "b_1")
    push.over(UID, "b_never_told")
    assert told == [("b_1", "done"), ("b_1", "over")] and hub.news(UID) == {}


def test_an_answered_question_goes_and_one_that_runs_on_says_nothing(hub, told):
    run = push.RunNews(UID, "b_1")
    run.frame("hold", {"hold": {"id": "h1"}})
    run.frame("hold", {"hold": None})
    run.frame("hold", {"hold": None})
    assert told == [("b_1", "waiting"), ("b_1", "over")]
    run.frame("hold", {"hold": {"id": "h2"}})
    # Stopped, or over within seconds: no news of its own.
    run.frame("error", {"code": "cancelled"})
    assert told[2:] == [("b_1", "waiting"), ("b_1", "over")]


@pytest.mark.parametrize("body", [{}, {"chat": "../x"}, {"chat": "b_1", "more": 1}])
def test_seen_names_one_chat(client, told, body):
    assert client.post("/api/my/changes/seen", json=body, headers={"Authorization": f"Bearer good-{UID}"}).status_code == 422
    assert client.post("/api/my/changes/seen", json={"chat": "b_1"}).status_code == 401
