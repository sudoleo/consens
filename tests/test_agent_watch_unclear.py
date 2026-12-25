"""What the database answers with an error may have happened all the same, and
what it cannot say right now is not absent (agent_watches.py)."""
from __future__ import annotations

from datetime import timedelta

import pytest
from google.api_core.exceptions import DeadlineExceeded, ServiceUnavailable

from app.services import agent_delegation, agent_watches, push
from app.services.agent_runs import AgentRunStore
from app.services.chat_store import _idempotent_turn_id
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
    monkeypatch.setattr(agent_delegation, "RECEIPT_RETRY_SECONDS", 0)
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


# --- the end of a run ----------------------------------------------------------------------

FOUND = {"finding": {"summary": "Registration opened.", "evidence_url": "https://example.com/a", "evidence_title": "A",
                     "needs_user": False}, "done": {"reason": "It is open."}}
BUSY = {"status": "failed", "consensus": "", "execution_mode": "agent", "agent_failure": {"code": "provider_unavailable"}}


def going(store, *, once, **turn):
    """A Watch whose run was taken at its time, with the run's turn, over
    since then: (watch id, the time, ``end()`` as its own process notes it)."""
    watch = planned(store)[0] if once else start(store, *proposed_chat(store))
    at = record(store, watch["id"])["next_run_at"]
    run, reason = agent_watches.claim(watch["id"], now=at, db=store.db, tier="free")
    assert reason == "", reason
    turn_id = _idempotent_turn_id(watch["chat_id"], run["request_id"])
    ended = "completed_at" if turn.get("status", "completed") == "completed" else "failed_at"
    store._turn_ref(UID, watch["chat_id"], turn_id).set(
        {"question": run["task"], "position": 2, "status": "completed", "execution_mode": "agent", ended: at, **turn})

    def end():
        return agent_watches.turn_ended(UID, watch["chat_id"], turn_id, {
            "watch_id": watch["id"], "request_id": run["request_id"], "scheduled_at": at.isoformat()}, db=store.db, now=at)
    return watch["id"], at, end


@pytest.fixture
def unreadable(monkeypatch):
    """The turn cannot be read ``unreadable["times"]`` times."""
    left, real = {"times": 0}, AgentRunStore.get_turn

    def get_turn(self, *args):
        if left["times"]:
            left["times"] -= 1
            raise ServiceUnavailable("down")
        return real(self, *args)
    monkeypatch.setattr(AgentRunStore, "get_turn", get_turn)
    return left


@pytest.mark.parametrize("once", [True, False])
def test_a_result_that_cannot_be_read_for_a_moment_is_told_all_the_same(store, database, unreadable, told, once):
    watch_id, _at, end = going(store, once=once, agent_watch_run=FOUND)
    unreadable["times"] = 1
    assert end() == "finding"
    data = record(store, watch_id)
    assert (data["ended"], data["last_run"]["summary"], data["running"]) == ("goal", "Registration opened.", None)
    assert len(outbox_items(store)) == 2


@pytest.mark.parametrize("once", [True, False])
def test_a_result_hidden_by_a_longer_outage_is_told_when_it_is_over(store, database, unreadable, told, once):
    watch_id, at, end = going(store, once=once, agent_watch_run=FOUND)
    unreadable["times"] = agent_delegation.RECEIPT_ATTEMPTS
    assert end() == ""
    data = record(store, watch_id)
    assert data["status"] == "active" and data["running"] and not data["last_run"]
    assert not outbox_items(store) and not told and agent_watches._busy_accounts() == set()
    later = at + timedelta(minutes=6)
    assert agent_watches.settle_lost_runs(now=later, db=store.db) == 1
    data = record(store, watch_id)
    assert (data["ended"], data["last_run"]["outcome"], data["running"]) == ("goal", "finding", None)
    assert len(outbox_items(store)) == 2


def test_a_turn_that_is_gone_is_a_failed_run_and_no_open_one(store, database, told):
    watch_id, _at, end = going(store, once=True)
    for path in [path for path in store.db.documents if path[-2] == "turns" and store.db.documents[path]["position"] == 2]:
        del store.db.documents[path]
    assert end() == "failed" and record(store, watch_id)["ended"] == "failed"


@pytest.mark.parametrize("saved", [True, False])
def test_an_end_noted_without_an_answer_is_noted_once(store, database, told, saved):
    watch_id, _at, end = going(store, once=True, agent_watch_run=FOUND)
    database.fails("turn_ended", saved=saved)
    assert end() == "finding"
    data = record(store, watch_id)
    assert (data["ended"], len(data["looks"]), len(outbox_items(store)), told) == ("goal", 1, 2, [(UID, BOOKMARK, push.DONE)])
    # Another process that settles the same run adds nothing.
    end()
    assert len(record(store, watch_id)["looks"]) == 1 and len(told) == 1


@pytest.mark.parametrize("once", [True, False])
def test_a_busy_provider_puts_the_run_off_also_when_its_process_died(store, database, told, once):
    """The run cost nothing and nobody noted its end: the restart does what
    the end of the run would have done."""
    watch_id, at, _end = going(store, once=once, **BUSY)
    later = at + timedelta(minutes=6)
    assert agent_watches.settle_lost_runs(now=later, db=store.db) == 1
    data = record(store, watch_id)
    assert (data["status"], data["running"], data["retry_of"]) == ("active", None, at)
    assert data["next_run_at"] == later + agent_watches.BUSY_RETRY and data["runs"] == 0
    assert not outbox_items(store) and not told
    run, reason = agent_watches.claim(watch_id, now=data["next_run_at"], db=store.db, tier="free")
    assert reason == "" and run["scheduled_at"] == at and run["retry_turn"]


def test_two_hours_after_its_time_a_restart_puts_nothing_off(store, database, told):
    watch_id, at, _end = going(store, once=True, **BUSY)
    assert agent_watches.settle_lost_runs(now=at + timedelta(minutes=115), db=store.db) == 1
    data = record(store, watch_id)
    assert (data["ended"], data["next_run_at"]) == ("failed", None) and told == [(UID, BOOKMARK, push.FAILED)]


@pytest.mark.parametrize("saved", [True, False])
def test_putting_a_run_off_without_an_answer_is_read_again(store, database, told, saved):
    watch_id, at, end = going(store, once=True, **BUSY)
    database.fails("_retry_soon", saved=saved)
    assert end() == "again"
    data = record(store, watch_id)
    assert (data["status"], data["retry_of"], data["runs"]) == ("active", at, 0) and not outbox_items(store) and not told


def test_a_run_whose_repeat_cannot_be_noted_is_left_to_the_next_look(store, database, told):
    watch_id, at, end = going(store, once=True, **BUSY)
    database.down = ("_retry_soon",)
    assert end() == ""
    assert record(store, watch_id)["running"] and not outbox_items(store)
    database.down = ()
    agent_watches.settle_lost_runs(now=at + timedelta(minutes=6), db=store.db)
    assert record(store, watch_id)["retry_of"] == at


# --- what a run is started with -----------------------------------------------------------------

@pytest.mark.parametrize("name", ["_chosen_models", "settings", "tier"])
def test_a_choice_that_cannot_be_read_puts_the_run_off_and_is_not_replaced(store, monkeypatch, starts, name):
    from fastapi import HTTPException
    from app.api.routers import agent
    from app.services.user_settings import FirestoreUserSettingsRepository
    error = HTTPException(503, "down") if name == "tier" else ServiceUnavailable("down")

    def down(*args, **kwargs):
        raise error
    watch = start(store, *proposed_chat(store))
    store._chat_ref(UID, watch["chat_id"]).update({"agent_selection": {
        "model_id": "gpt-6-luna", "reasoning_effort": "default", "comparison_models": {}}})
    target = {"_chosen_models": (agent_watches, "_chosen_models"), "settings": (FirestoreUserSettingsRepository, "get"),
              "tier": (agent, "require_model_access")}[name]
    monkeypatch.setattr(*target, down)
    at = record(store, watch["id"])["next_run_at"]
    run, _reason = agent_watches.claim(watch["id"], now=at, db=store.db, tier="free")
    assert agent_watches.start_run(run, db=store.db, now=at) is False and not starts
    data = record(store, watch["id"])
    assert (data["status"], data["retry_of"], data["next_run_at"]) == ("active", at, at + agent_watches.BUSY_RETRY)


# --- a new time ------------------------------------------------------------------------------------

@pytest.mark.parametrize("act", ["run_now", "resume", "update"])
def test_the_scheduler_looks_also_when_a_new_time_was_saved_without_an_answer(store, monkeypatch, database, act):
    watch = start(store, *proposed_chat(store))
    if act == "resume":
        agent_watches.pause(UID, watch["id"], db=store.db, now=NOW)
    woken = []
    monkeypatch.setattr(agent_watches, "_wake_scheduler", lambda: woken.append(1))
    change = {"run_now": {}, "resume": {"tier": "free"}, "update": {"tier": "free", "run_time": "14:00"}}[act]
    database.fails(act, saved=True)
    with pytest.raises(DeadlineExceeded):
        getattr(agent_watches, act)(UID, watch["id"], db=store.db, now=NOW, **change)
    assert woken == [1] and record(store, watch["id"])["next_run_at"]
