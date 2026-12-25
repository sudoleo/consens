"""A run that comes again (agent_watches._retry_soon): what it costs, when the
scheduler looks, who else may have asked meanwhile, and how it ends."""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from google.api_core.exceptions import DeadlineExceeded, ServiceUnavailable

from app.api.routers import agent
from app.core import config as cfg
from app.services import agent_delegation, agent_loop, agent_quota, agent_watches, watch_scheduler
from app.services.agent_provider_limits import ProviderCooldowns
from app.services.llm.agent_client import AgentCompletion
from app.services.llm.engines import _ProviderHTTPStatusError, _ProviderResponseError
from test_agent_runs import AUTH, UID, api, pending, store  # noqa: F401  (fixtures)
from test_agent_watch_once import AT, planned
from test_agent_watches import (  # noqa: F401
    BOOKMARK, NOW, due_watch, outbox_items, proposed_chat, record, router, start, watch_api,
)

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")
ID = "a" * 32
TASK = "Send the report to Anna."


@pytest.fixture
def woken(monkeypatch):
    calls = []
    monkeypatch.setattr(watch_scheduler, "wake_watch_scheduler", lambda: calls.append(1))
    return calls


@pytest.fixture
def scheduled(watch_api, monkeypatch, woken):
    """A Watch in a chat of its own whose runs go through the Agent route;
    ``scheduled.run()`` is the scheduler finding it due."""
    client, store, calls = watch_api
    monkeypatch.setattr(agent_watches, "db_firestore", store.db)
    monkeypatch.setattr(agent_watches, "_tier_of", lambda uid: "pro")
    monkeypatch.setattr(agent_delegation, "PASSING_RETRY_SECONDS", 0)
    monkeypatch.setattr(agent_delegation, "RATE_LIMIT_RETRY_SECONDS", 0)
    monkeypatch.setattr(agent_delegation, "RATE_LIMIT_WAIT_MAX_SECONDS", 0)
    gate = ProviderCooldowns()
    monkeypatch.setattr(agent, "provider_cooldowns", gate)
    monkeypatch.setattr(agent_loop, "provider_cooldowns", gate)
    agent_watches._running.clear()
    chat_id = client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]
    good = AgentCompletion.stream

    class Scheduled:
        ref = store.db.collection(agent_watches.COLLECTION).document(ID)
        chat, sent = chat_id, []

        def watch(self, **fields):
            now = datetime.now(timezone.utc)
            self.ref.set({"uid": UID, "chat_id": chat_id, "bookmark_id": BOOKMARK, "task": TASK, "goal": "", "interval": "once",
                          "run_date": now.date().isoformat(), "run_time": "08:00", "timezone": "UTC", "status": "active",
                          "next_run_at": now, "runs": 0, **fields})
            return self

        def answers(self, error=None):
            def stream(completion, **kwargs):
                self.sent.append(kwargs)
                if error is not None:
                    raise error
                yield from good(completion, **kwargs)
            monkeypatch.setattr(AgentCompletion, "stream", stream)

        def run(self):
            """Due now, whatever its next time says; whether a run started."""
            if record(store, ID).get("next_run_at") is None:
                return False
            # A second apart, as each attempt is named after its time.
            self.ref.update({"next_run_at": datetime.now(timezone.utc) - timedelta(seconds=60 - len(store.db.turns(UID, chat_id)))})
            return client.post("/test-due", headers=AUTH).status_code == 200

        def retry(self, turn, question=None, request="retry"):
            return client.post("/agent", headers=AUTH, json={
                "chat_id": chat_id, "question": question or turn["question"], "client_request_id": request,
                "bookmark_id": BOOKMARK, "replaces": turn["id"]})

        def turns(self):
            return store.list_turn_details(UID, chat_id)["turns"]

        def saved(self):
            return record(store, ID)

    @client.app.post("/test-due")
    def due():
        from fastapi.responses import JSONResponse
        started = {}

        def keep(*args, **kwargs):
            started["response"] = original(*args, **kwargs)
            return started["response"]
        original = agent.start_agent_turn
        agent.start_agent_turn = keep
        try:
            run, _reason = agent_watches.claim(ID, now=datetime.now(timezone.utc), db=store.db, tier="pro")
            if run is None or not agent_watches.start_run(run, db=store.db):
                return JSONResponse({}, status_code=409)
        finally:
            agent.start_agent_turn = original
        return started["response"]

    yield Scheduled()
    agent_watches._running.clear()


# --- what a repeated run costs -------------------------------------------------------------

def spent(store):
    quota = agent_quota.snapshot(store.db, UID)
    return quota["used"] + quota["estimated"] + quota["reserved"]


def test_a_provider_that_turns_the_request_away_costs_nothing_and_the_run_comes_again(scheduled, store):
    scheduled.watch().answers(_ProviderHTTPStatusError(503))
    for _ in range(3):
        assert scheduled.run()
        assert scheduled.saved()["retry_of"] and spent(store) == 0
    assert len(scheduled.sent) >= 3


@pytest.mark.parametrize("error", [
    # Accepted (HTTP 200), then broken off; and one OpenRouter can look up.
    _ProviderResponseError({"code": 503}), _ProviderHTTPStatusError(503, generation_id="gen-1")])
def test_a_run_that_may_have_cost_something_does_not_come_again(scheduled, store, error):
    scheduled.watch().answers(error)
    assert scheduled.run()
    [turn] = scheduled.turns()
    assert turn["agent_failure"]["code"] == "provider_unavailable" and turn["replaceable"]
    assert spent(store) > 0
    assert scheduled.saved()["ended"] == "failed" and not scheduled.run()


# --- when the scheduler looks ----------------------------------------------------------------

def test_a_new_an_earlier_and_a_resumed_time_wake_the_scheduler(store, woken):
    watch = start(store, *proposed_chat(store))
    assert len(woken) == 1
    agent_watches.update(UID, watch["id"], run_time="13:05", timezone_name="Europe/Berlin", db=store.db, now=NOW)
    assert len(woken) == 2
    # Its channels and a schedule saved as it stands move nothing.
    agent_watches.update(UID, watch["id"], email=False, run_time="13:05", db=store.db, now=NOW)
    agent_watches.pause(UID, watch["id"], db=store.db, now=NOW)
    assert len(woken) == 2
    agent_watches.resume(UID, watch["id"], tier="free", db=store.db, now=NOW)
    assert len(woken) == 3


def test_a_run_that_comes_again_wakes_the_scheduler(scheduled, woken):
    scheduled.watch().answers(_ProviderHTTPStatusError(429))
    assert scheduled.run() and scheduled.saved()["retry_of"]
    assert woken == [1]


def test_the_sleeping_scheduler_sees_a_time_set_meanwhile_and_looks_no_oftener(store, monkeypatch):
    """The loop itself, with a tick of a minute: a task planned while it
    sleeps is seen at its time, by two looks and not by polling."""
    monkeypatch.setattr(agent_watches, "db_firestore", store.db)
    monkeypatch.setitem(cfg.LIMITS, "consensus_watches_archived", 1)
    monkeypatch.setattr(watch_scheduler, "TICK_SECONDS", 60)
    monkeypatch.setattr(watch_scheduler, "MIN_TICK_SECONDS", 0)
    real = watch_scheduler.next_tick_seconds
    # The few seconds it adds to a time are for production.
    monkeypatch.setattr(watch_scheduler, "next_tick_seconds", lambda **kwargs: max(0.05, real(**kwargs) - 4.95))
    looks, seen = [], []

    async def scenario():
        found = asyncio.Event()

        async def nothing():
            return 0

        async def look():
            looks.append(1)
            if agent_watches.due(db=store.db):
                seen.append(len(looks))
                found.set()
            return 0
        for name in ("run_watch_tick", "run_brief_tick", "run_notification_outbox_tick"):
            monkeypatch.setattr(watch_scheduler, name, nothing)
        monkeypatch.setattr(agent_watches, "run_tick", look)
        loop = asyncio.create_task(watch_scheduler.watch_scheduler_loop())
        await asyncio.sleep(.1)
        chat_id, turn_id = proposed_chat(store)
        monkeypatch.setattr(agent_watches, "next_run", lambda schedule, *, now, previous=None: now + timedelta(seconds=.5))
        await asyncio.to_thread(agent_watches.create, UID, chat_id=chat_id, turn_id=turn_id, tier="free",
                                timezone_name="Europe/Berlin", db=store.db, now=None)
        try:
            await asyncio.wait_for(found.wait(), 10)
        finally:
            loop.cancel()

    asyncio.run(scenario())
    # At the start, at the wake-up, at its time.
    assert seen == [3]


# --- which day it counts for -------------------------------------------------------------------

def test_a_run_that_ends_after_midnight_gives_back_the_day_that_counted_it(store):
    from app.services.chat_store import _idempotent_turn_id
    late = datetime(2026, 11, 3, 23, 58, tzinfo=timezone.utc)
    watch_id = due_watch(store, next_run_at=late)
    run, _ = agent_watches.claim(watch_id, now=late, db=store.db)
    days = store.db.collection(agent_watches.DAYS_COLLECTION)
    days.document("2026-11-04").set({"runs": 7, "accounts": {UID: 3}})
    turn_id = _idempotent_turn_id(run["chat_id"], run["request_id"])
    store._turn_ref(UID, run["chat_id"], turn_id).set({
        "question": TASK, "position": 2, "execution_mode": "agent", "status": "failed", "consensus": "",
        "agent_failure": {"code": "provider_rate_limited"}})
    assert agent_watches.turn_ended(UID, run["chat_id"], turn_id, {
        "watch_id": watch_id, "scheduled_at": late.isoformat(), "request_id": run["request_id"]},
        db=store.db, now=late + timedelta(minutes=5)) == "again"
    counted = {day: (data["runs"], data["accounts"][UID]) for day in ("2026-11-03", "2026-11-04")
               for data in [days.document(day).get().to_dict()]}
    assert counted == {"2026-11-03": (0, 0), "2026-11-04": (7, 3)}


# --- a start that fails in our own storage -----------------------------------------------------

def refuse_as_the_route_does(error):
    from app.api.routers.chat_history import _raise_store_error

    def start_agent_turn(*args, **kwargs):
        try:
            raise error
        except Exception as exc:
            _raise_store_error(exc, operation="prepare agent turn", uid=UID)
    return start_agent_turn


@pytest.mark.parametrize("outage", [ServiceUnavailable("down"), DeadlineExceeded("late")])
def test_a_short_storage_outage_puts_a_one_time_task_off_for_two_hours_at_most(store, monkeypatch, outage):
    monkeypatch.setattr(agent, "start_agent_turn", refuse_as_the_route_does(outage))
    watch, _chat = planned(store)
    now, tries = AT, 0
    while record(store, watch["id"])["status"] == "active" and tries < 20:
        run, reason = agent_watches.claim(watch["id"], now=now, db=store.db)
        assert reason == "" and agent_watches.start_run(run, db=store.db, now=now) is False
        now, tries = now + agent_watches.BUSY_RETRY, tries + 1
    data = record(store, watch["id"])
    assert (data["ended"], data["runs"], tries) == ("missed", 0, 13) and data["unread"] is True


def test_a_lasting_error_at_the_start_still_ends_it_at_once(store, monkeypatch):
    monkeypatch.setattr(agent, "start_agent_turn", refuse_as_the_route_does(KeyError("bug")))
    watch, _chat = planned(store)
    run, _ = agent_watches.claim(watch["id"], now=AT, db=store.db)
    assert agent_watches.start_run(run, db=store.db, now=AT) is False
    assert record(store, watch["id"])["ended"] == "not_started"


def test_a_short_outage_while_a_full_chat_goes_on_puts_the_run_off(store, monkeypatch):
    from fastapi import HTTPException

    def full(*args, **kwargs):
        raise HTTPException(status_code=403, detail={"error_code": "turn_limit_reached"})

    def down(*args, **kwargs):
        raise ServiceUnavailable("down")
    monkeypatch.setattr(agent, "start_agent_turn", full)
    monkeypatch.setattr(agent_watches, "go_on", down)
    watch, _chat = planned(store)
    run, _ = agent_watches.claim(watch["id"], now=AT, db=store.db)
    assert agent_watches.start_run(run, db=store.db, now=AT) is False
    data = record(store, watch["id"])
    assert data["status"] == "active" and data["next_run_at"] == AT + agent_watches.BUSY_RETRY
