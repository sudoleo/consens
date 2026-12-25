"""Two versions of the server on the same Watches: while a deploy replaces one,
and after a rollback. fixtures/agent_watches_before_once.py is the older one's
own code, which knows rhythms and nothing that runs once."""
from __future__ import annotations

import importlib.util
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.services import agent_watches, push, watch_scheduler
from test_agent_runs import UID, store  # noqa: F401  (fixture)
from test_agent_watch_once import AT, ONCE, planned, ran, slots
from test_agent_watches import NOW, TASK, outbox_items, proposed_chat, record, start

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")


@pytest.fixture
def older(monkeypatch):
    path = Path(__file__).parent / "fixtures" / "agent_watches_before_once.py"
    spec = importlib.util.spec_from_file_location("agent_watches_before_once", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.PICTURES = SimpleNamespace(look=lambda *args, **kwargs: False)
    monkeypatch.setattr(push, "tell", lambda *args: True)
    monkeypatch.setattr(watch_scheduler, "wake_watch_scheduler", lambda: None)
    return module


def stored(store, watch_id):
    return dict(store.db.documents[(agent_watches.COLLECTION, watch_id)])


def acts(older, store, watch_id, *, now):
    """Everything the older server and its page can do with one Watch."""
    for act in (lambda: older.claim(watch_id, now=now, db=store.db, tier="free"),
                lambda: older.settle_lost_runs(now=now, db=store.db),
                lambda: older.pause(UID, watch_id, db=store.db, now=now),
                lambda: older.resume(UID, watch_id, tier="free", db=store.db, now=now),
                lambda: older.update(UID, watch_id, tier="free", interval="daily", run_time="09:00", db=store.db, now=now),
                lambda: older.stop(UID, watch_id, db=store.db, now=now)):
        try:
            act()
        except older.AgentWatchError as refusal:
            assert refusal.code == "ended"


def test_the_older_server_takes_what_runs_once_for_a_rhythm(store, older):
    """Why such a task is stored under names of its own."""
    watch, _chat = planned(store)
    ref = store.db.collection(agent_watches.COLLECTION).document(watch["id"])
    ref.update({"status": "active", "next_run_at": AT})
    assert older.due(now=AT, db=store.db) == [(watch["id"], UID)]
    run, reason = older.claim(watch["id"], now=AT, db=store.db, tier="free")
    assert reason == "" and run["interval"] == "daily"
    assert stored(store, watch["id"])["next_run_at"] == AT + timedelta(days=1)


def test_a_task_ahead_is_not_there_for_the_older_server_and_runs_at_its_time(store, older):
    watch, _chat = planned(store)
    before = stored(store, watch["id"])
    late = AT + timedelta(minutes=1)
    assert older.due(now=late, db=store.db) == [] and older.earliest_next_run_at(db=store.db) is None
    acts(older, store, watch["id"], now=late)
    assert stored(store, watch["id"]) == before and slots(store)["once"]
    # Its page lists the task without a next run and without trouble.
    shown, = older.list_for(UID, db=store.db)
    assert (shown["interval"], shown["next_run_at"], shown["looking"]) == ("once", None, False)
    assert not older.failing(before) and not older.overdue(before, now=AT + timedelta(days=1))

    assert agent_watches.earliest_next_run_at(db=store.db) == AT
    assert agent_watches.due(now=late, db=store.db) == [(watch["id"], UID)]
    ran(store, watch, now=late, consensus="Call the dentist.")
    assert record(store, watch["id"])["ended"] == "ran" and len(outbox_items(store)) == 2


def test_a_run_going_on_is_left_to_the_server_that_knows_it(store, older):
    """The older one settles runs whose process died: without a turn it would
    plan this one again, as a Watch that repeats."""
    watch, _chat = planned(store)
    agent_watches.claim(watch["id"], now=AT, db=store.db, tier="free")
    before, later = stored(store, watch["id"]), AT + timedelta(minutes=6)
    assert older.settle_lost_runs(now=later, db=store.db) == 0
    acts(older, store, watch["id"], now=later)
    assert stored(store, watch["id"]) == before
    assert agent_watches.settle_lost_runs(now=later, db=store.db) == 1
    again = later + agent_watches.BUSY_RETRY
    # Waiting to come again it is no more to be seen than before.
    assert older.due(now=again, db=store.db) == []
    acts(older, store, watch["id"], now=again)
    ran(store, watch, now=again, consensus="Call the dentist.")
    assert record(store, watch["id"])["ended"] == "ran"


def test_the_limit_holds_after_the_older_server_rewrote_the_slots(store, older):
    chat_id, turn_id = proposed_chat(store)
    recurring = start(store, chat_id, turn_id)

    def plan(number):
        return agent_watches.create(UID, tier="free", chat_id=chat_id, task=f"Remind me of appointment {number}.",
                                    interval="once", date=ONCE["run_date"], timezone_name="Europe/Berlin", db=store.db, now=NOW)
    tasks = [plan(number) for number in range(agent_watches.once_limit("free"))]
    older.pause(UID, recurring["id"], db=store.db, now=NOW)
    assert "once" not in slots(store)
    with pytest.raises(agent_watches.AgentWatchError) as refusal:
        plan("too many")
    assert refusal.value.code == "limit_reached"
    agent_watches.stop(UID, tasks[0]["id"], db=store.db, now=NOW)
    assert plan("one more")["status"] == "active"


def test_the_older_server_deletes_the_task_with_its_chat_and_its_account(store, older):
    watch, chat_id = planned(store)
    older.delete_for_chat(store.db, UID, chat_id)
    assert record(store, watch["id"]) is None
    watch, _chat = planned(store)
    older.delete_for_account(store.db, UID)
    assert record(store, watch["id"]) is None and slots(store) == {}


def test_a_run_now_the_older_server_took_leaves_nothing_for_a_later_run(store, older):
    """It moves the Watch on and does not know that this time was one in between."""
    chat_id, turn_id = proposed_chat(store)
    watch = start(store, chat_id, turn_id, run_time="18:00")
    agent_watches.run_now(UID, watch["id"], db=store.db, now=NOW)
    assert older.claim(watch["id"], now=NOW, db=store.db, tier="free")[1] == ""
    store.db.collection(agent_watches.COLLECTION).document(watch["id"]).update({"running": None})
    # The user moves it on the older page: the time noted before is no longer one of it.
    older.update(UID, watch["id"], tier="free", run_time="14:00", db=store.db, now=NOW)
    at = record(store, watch["id"])["next_run_at"]
    assert at == NOW + timedelta(hours=1)
    run, reason = agent_watches.claim(watch["id"], now=at, db=store.db, tier="free")
    assert reason == "" and run["task"] == TASK
    assert record(store, watch["id"])["next_run_at"] == at + timedelta(days=1)


def test_a_failed_message_is_replaced_only_by_the_run_it_was_noted_for(store, older):
    chat_id, turn_id = proposed_chat(store)
    watch = start(store, chat_id, turn_id)
    at = record(store, watch["id"])["next_run_at"]
    run, _reason = agent_watches.claim(watch["id"], now=at, db=store.db, tier="free")
    agent_watches._retry_soon(watch["id"], run, db=store.db, now=at, request_id=run["request_id"], failed_turn=turn_id)
    retry = record(store, watch["id"])["next_run_at"]
    assert older.claim(watch["id"], now=retry, db=store.db, tier="free")[1] == ""
    # The day after, the older one meets a busy chat and leaves the rest to the newer one.
    store.db.collection(agent_watches.COLLECTION).document(watch["id"]).update({"running": None})
    tomorrow = record(store, watch["id"])["next_run_at"]
    assert tomorrow == at + timedelta(days=1)
    busy, _reason = older.claim(watch["id"], now=tomorrow, db=store.db, tier="free")
    older._retry_soon(watch["id"], busy, db=store.db, now=tomorrow)
    assert not agent_watches.take_over({"watch_id": watch["id"], "request_id": "asked"}, turn_id, db=store.db, now=tomorrow)
    again = record(store, watch["id"])["next_run_at"]
    taken, reason = agent_watches.claim(watch["id"], now=again, db=store.db, tier="free")
    assert reason == "" and taken["retry_turn"] == ""
    assert record(store, watch["id"])["next_run_at"] == at + timedelta(days=2)
