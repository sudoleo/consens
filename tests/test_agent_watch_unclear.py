"""What the database answers with an error may have happened all the same, and
what it cannot say right now is not absent (agent_watches.py)."""
from __future__ import annotations

from datetime import timedelta

import pytest
from google.api_core.exceptions import DeadlineExceeded, ServiceUnavailable

from app.services import agent_watches, chat_store, watch_scheduler
from test_agent_runs import UID, store  # noqa: F401  (fixture)
from test_agent_watch_goes_on import chats, full_chat, quiet_surroundings, starts  # noqa: F401  (fixtures)
from test_agent_watch_once import AT, ONCE, planned, ran, slots, told  # noqa: F401  (fixture)
from test_agent_watches import BOOKMARK, NOW, outbox_items, proposed_chat, record, start

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")


@pytest.fixture
def database(store, monkeypatch):  # noqa: F811
    """``database.fails(name, saved=…)``: the next transactions of the function
    ``name`` end in an error, saved or not; ``down`` lets nothing through."""
    real = store.db.run_transaction

    class Database:
        plan, down = [], ()

        def fails(self, name, *, saved, times=1):
            self.plan += [(name, saved)] * times

        def __call__(self, operation):
            name = operation.__qualname__.split(".")[0]
            if name in self.down:
                raise ServiceUnavailable("down")
            hit = next((entry for entry in self.plan if entry[0] == name), None)
            if hit is None:
                return real(operation)
            self.plan.remove(hit)
            if hit[1]:
                real(operation)
            raise DeadlineExceeded("no answer")
    fake = Database()
    monkeypatch.setattr(store.db, "run_transaction", fake)
    agent_watches._unsettled.clear()
    yield fake
    agent_watches._unsettled.clear()


# --- a chat that goes on -----------------------------------------------------------

def test_a_move_that_was_saved_without_an_answer_goes_on_in_the_new_chat(store, monkeypatch, starts, database):
    watch_id, old, run, _ = full_chat(store, monkeypatch)
    starts.full = (old,)
    database.fails("go_on", saved=True)
    assert agent_watches.start_run(run, db=store.db, now=run["scheduled_at"]) is True
    data = record(store, watch_id)
    assert data["status"] == "active" and data["chat_id"] != old and slots(store)["active"] == {watch_id: data["chat_id"]}
    assert starts[-1][0].chat_id == data["chat_id"] and chats(store) == {old, data["chat_id"]}


def test_a_move_that_was_not_saved_leaves_no_second_chat_and_comes_again(store, monkeypatch, starts, database):
    watch_id, old, run, _ = full_chat(store, monkeypatch)
    starts.full, known = (old,), chats(store)
    database.fails("go_on", saved=False)
    assert agent_watches.start_run(run, db=store.db, now=run["scheduled_at"]) is False
    data = record(store, watch_id)
    assert (data["chat_id"], data["retry_of"]) == (old, run["scheduled_at"]) and chats(store) == known


@pytest.mark.parametrize("saved", [True, False])
def test_while_nobody_can_tell_the_new_chat_stays_until_it_is_certain(store, monkeypatch, starts, database, saved):
    watch_id, old, run, _ = full_chat(store, monkeypatch)
    starts.full, known = (old,), chats(store)
    database.fails("go_on", saved=saved)
    database.down = ("_landed",)
    assert agent_watches.start_run(run, db=store.db, now=run["scheduled_at"]) is False
    new, = chats(store) - known
    assert record(store, watch_id)["status"] == "active"
    agent_watches.settle_chats(db=store.db)
    assert chats(store) == {*known, new}
    database.down = ()
    agent_watches.settle_chats(db=store.db)
    assert chats(store) == ({*known, new} if saved else known) and not agent_watches._unsettled
    assert record(store, watch_id)["chat_id"] == (new if saved else old)


def test_a_chats_deletion_leaves_a_watch_that_went_on_meanwhile(store, monkeypatch, starts, database):
    """The deletion read which Watches live in the chat; then the run moved one."""
    watch_id, old, run, _ = full_chat(store, monkeypatch)
    starts.full = (old,)
    real = store.db.run_transaction

    def move_first(operation):
        if operation.__qualname__.startswith("delete_for_chat"):
            monkeypatch.setattr(store.db, "run_transaction", real)
            assert agent_watches.start_run(run, db=store.db, now=run["scheduled_at"]) is True
        return real(operation)
    monkeypatch.setattr(store.db, "run_transaction", move_first)
    assert agent_watches.delete_for_chat(store.db, UID, old) == 0
    data = record(store, watch_id)
    assert data["chat_id"] != old and data["earlier_chats"] == []
    assert slots(store)["active"] == {watch_id: data["chat_id"]}


# --- starting one and clearing one away ------------------------------------------------

def page_watch(store, **fields):
    return agent_watches.create(UID, tier="free", task=ONCE["task"], timezone_name="Europe/Berlin", db=store.db, now=NOW,
                                **{"interval": "once", "date": ONCE["run_date"], "run_time": ONCE["run_time"], **fields})


def test_a_watch_that_was_saved_without_an_answer_is_there(store, database):
    database.fails("create", saved=True)
    watch = page_watch(store)
    assert watch["status"] == "active" and watch["next_run_at"] == AT.isoformat()
    assert record(store, watch["id"])["chat_id"] == watch["chat_id"] and chats(store) == {watch["chat_id"]}
    chat_id, turn_id = proposed_chat(store)
    database.fails("create", saved=True)
    assert start(store, chat_id, turn_id)["chat_id"] == chat_id


def test_a_watch_that_was_not_saved_leaves_only_the_users_own_chats(store, database):
    database.fails("create", saved=False)
    with pytest.raises(DeadlineExceeded):
        page_watch(store)
    assert chats(store) == set()
    chat_id, turn_id = proposed_chat(store)
    database.fails("create", saved=False)
    with pytest.raises(DeadlineExceeded):
        start(store, chat_id, turn_id)
    assert chats(store) == {chat_id} and not agent_watches._unsettled


def test_a_record_stays_while_its_unused_chat_cannot_go(store, monkeypatch):
    watch = page_watch(store)
    agent_watches.claim(watch["id"], now=AT + timedelta(hours=3), db=store.db)
    later = AT + timedelta(days=40)
    with monkeypatch.context() as patch:
        def down(*args, **kwargs):
            raise ServiceUnavailable("down")
        patch.setattr(agent_watches, "_bookmark_id", down)
        assert agent_watches.purge_once(db=store.db, now=later) == 0
    assert record(store, watch["id"]) and chats(store) == {watch["chat_id"]}
    assert agent_watches.purge_once(db=store.db, now=later) == 1
    assert record(store, watch["id"]) is None and chats(store) == set()
