"""A run that comes again (agent_watches._retry_soon): what it costs, when the
scheduler looks, who else may have asked meanwhile, and how it ends."""
from __future__ import annotations

import asyncio
from copy import deepcopy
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
    agent_watches._running.clear()
    chat_id = client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]
    good = AgentCompletion.stream

    class Scheduled:
        ref = store.db.collection(agent_watches.COLLECTION).document(ID)
        chat, sent = chat_id, []

        def watch(self, **fields):
            now = datetime.now(timezone.utc)
            watch = {"uid": UID, "chat_id": chat_id, "bookmark_id": BOOKMARK, "task": TASK, "goal": "", "interval": "once",
                     "run_date": now.date().isoformat(), "run_time": "08:00", "timezone": "UTC", "status": "active",
                     "next_run_at": now, "runs": 0, **fields}
            self.ref.set(agent_watches._stored(watch, watch["interval"]))
            return self

        def move(self, at):
            """Its next run, with what is noted for it, comes at ``at``."""
            self.ref.update(agent_watches._stored({"next_run_at": at, "noted_for": at}, self.saved()["interval"]))

        def answers(self, error=None):
            """From now on; what the model did before is long past."""
            gate = ProviderCooldowns()
            monkeypatch.setattr(agent, "provider_cooldowns", gate)
            monkeypatch.setattr(agent_loop, "provider_cooldowns", gate)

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
            self.move(datetime.now(timezone.utc) - timedelta(seconds=60 - len(store.db.turns(UID, chat_id))))
            return self.over(client.post("/test-due", headers=AUTH)).status_code == 200

        def retry(self, turn, question=None, request="retry"):
            return self.over(client.post("/agent", headers=AUTH, json={
                "chat_id": chat_id, "question": question or turn["question"], "client_request_id": request,
                "bookmark_id": BOOKMARK, "replaces": turn["id"]}))

        def over(self, response):
            """The response ends with the answer; the run notes its end on the
            Watch (turn_ended) only after that, on its own thread."""
            for run in list(agent.agent_background._runs.values()):
                assert run.finished.wait(10)
            return response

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


@pytest.mark.parametrize("cut", ["before_claim", "claimed", "pending", "accepted"])
def test_restart_at_first_model_call(scheduled, store, monkeypatch, cut):
    scheduled.watch().answers()
    store._chat_ref(UID, scheduled.chat).update({"agent_selection": {"comparison_models": {}}})
    at = scheduled.saved()["next_run_at"]
    if cut in {"claimed", "pending"}:
        run, reason = agent_watches.claim(ID, now=at, db=store.db)
        assert not reason and scheduled.saved()["running"]["request_id"] == run["request_id"]
        if cut == "pending":
            _, turn = pending(store, chat_id=scheduled.chat, request_id=run["request_id"])
            assert not store.receipt_ref(UID, scheduled.chat, turn["id"]).get().exists
            assert agent_watches.settle_lost_runs(now=at + agent_watches.LOST_RUN_AFTER, db=store.db) == 0
            assert store.get_turn(UID, scheduled.chat, turn["id"])["status"] == "pending"
            store._chat_ref(UID, scheduled.chat).update({"agent_lock_until": at - timedelta(seconds=1)})
    elif cut == "accepted":
        # Restart from the durable state at the provider, before a response or usage was saved.
        stream, snapshot = AgentCompletion.stream, {}

        def accept(completion, **kwargs):
            snapshot.update(deepcopy(store.db.documents))
            yield from stream(completion, **kwargs)

        with monkeypatch.context() as patch:
            patch.setattr(AgentCompletion, "stream", accept)
            assert scheduled.run()
        store.db.documents = snapshot
        [turn] = scheduled.turns()
        assert turn["status"] == "pending" and turn["client_request_id"] == scheduled.saved()["running"]["request_id"]
        store.receipt_ref(UID, scheduled.chat, turn["id"]).update({"lease_until": at - timedelta(seconds=1)})

    later = datetime.now(timezone.utc) + agent_watches.LOST_RUN_AFTER + timedelta(minutes=1)
    assert agent_watches.settle_lost_runs(now=later, db=store.db) == int(cut != "before_claim")
    if cut in {"claimed", "pending"}:
        assert scheduled.saved()["retry_of"] == at
    if cut != "accepted":
        assert scheduled.run()
    assert agent_watches.settle_lost_runs(now=later, db=store.db) == 0
    assert not scheduled.run() and len(scheduled.sent) == 1
    saved = scheduled.saved()
    assert saved["ended"] == ("failed" if cut == "accepted" else "ran")
    assert saved["unread"] and saved["runs"] == 1 and not saved["running"]
    assert saved["last_run"]["turn_id"] == scheduled.turns()[0]["id"]


@pytest.mark.parametrize("interval", ["once", "daily"])
@pytest.mark.parametrize("error", [agent.AgentShuttingDown, ServiceUnavailable])
def test_refused_after_turn_creation_retries_without_waiting_for_recovery(scheduled, store, monkeypatch, interval, error):
    following = datetime.now(timezone.utc) + timedelta(hours=20)
    scheduled.watch(interval=interval, run_time=following.strftime("%H:%M")).answers()
    store._chat_ref(UID, scheduled.chat).update({"agent_selection": {"comparison_models": {}}})

    def refuse(**kwargs):
        raise error("restart")

    with monkeypatch.context() as patch:
        patch.setattr(agent.agent_background, "start", refuse)
        assert not scheduled.run()
    [turn] = scheduled.turns()
    assert turn["status"] == "failed" and not scheduled.sent
    saved = scheduled.saved()
    assert not saved["running"] and saved["runs"] == 0 and saved["retry_turn"] == turn["id"]
    assert saved["retry_of"].isoformat() == turn["agent_settings"]["watch_run"]["scheduled_at"]
    assert scheduled.run() and len(scheduled.sent) == 1
    assert answered(scheduled) == ["completed"]
    assert scheduled.saved()["runs"] == 1


@pytest.mark.parametrize("reschedule", [False, True])
@pytest.mark.parametrize("failure", ["expired", "refused"])
def test_edit_during_first_admission_decides_which_time_runs_next(scheduled, store, monkeypatch, reschedule, failure):
    from app.services.chat_store import TurnStatusConflict
    from app.services.llm.agent_client import AgentModel

    scheduled.watch(interval="hourly", run_time="", run_date="").answers()
    store._chat_ref(UID, scheduled.chat).update({"agent_selection": {"comparison_models": {}}})
    claim = type(store)._claim_delegated
    observed = {}

    def edit():
        running = scheduled.saved()["running"]
        observed.update(running)
        change = dict(interval="daily", run_time="08:00") if reschedule else dict(interval="hourly")
        observed["next"] = agent_watches.update(UID, ID, tier="pro", db=store.db, **change)["next_run_at"]

    def refuse(**kwargs):
        edit()
        raise agent.AgentShuttingDown("restart")

    def expire(self, *args, **kwargs):
        edit()
        store._chat_ref(UID, scheduled.chat).update({"agent_lock_until": observed["scheduled_at"]})
        return claim(self, *args, **kwargs)

    with monkeypatch.context() as patch:
        if failure == "expired":
            patch.setattr(type(store), "_claim_delegated", expire)
        else:
            patch.setattr(agent.agent_background, "start", refuse)
        assert scheduled.run() == (failure == "expired")
    [failed] = scheduled.turns()
    assert failed["status"] == "failed" and not scheduled.sent
    saved = scheduled.saved()
    assert not saved["running"] and not outbox_items(store)
    if reschedule:
        assert saved["next_run_at"].isoformat() == observed["next"] and not saved.get("retry_of")
        assert not failed.get("agent_watch_again")
    else:
        assert saved["retry_of"] == observed["scheduled_at"] and saved["retry_turn"] == failed["id"]
        assert saved["regular_run_at"].isoformat() == observed["next"]
    # Neither a delayed admission nor a permanent refusal from the old worker
    # can consume the time that is now due.
    with pytest.raises(TurnStatusConflict):
        store.claim(UID, scheduled.chat, failed["id"], AgentModel())
    agent_watches._refused(ID, observed, 404, db=store.db, now=saved["next_run_at"])
    assert scheduled.saved() == saved
    assert scheduled.run() and len(scheduled.sent) == 1
    assert scheduled.saved()["last_run"]["turn_id"] != failed["id"]


def test_unclaimed_pending_turn_survives_an_early_producer_exit(scheduled, store):
    scheduled.watch().answers()
    store._chat_ref(UID, scheduled.chat).update({"agent_selection": {"comparison_models": {}}})
    at = scheduled.saved()["next_run_at"]
    run, _ = agent_watches.claim(ID, now=at, db=store.db)
    _, turn = pending(store, chat_id=scheduled.chat, request_id=run["request_id"])
    watch_run = {"watch_id": ID, "request_id": run["request_id"], "scheduled_at": at.isoformat()}
    assert agent_watches.turn_ended(UID, scheduled.chat, turn["id"], watch_run, db=store.db, now=at) == ""
    assert scheduled.saved()["running"] and not outbox_items(store)
    store._chat_ref(UID, scheduled.chat).update({"agent_lock_until": at - timedelta(seconds=1)})
    assert agent_watches.settle_lost_runs(now=at + agent_watches.LOST_RUN_AFTER, db=store.db) == 1
    assert scheduled.run() and len(scheduled.sent) == 1 and not scheduled.run()


def test_stop_after_turn_creation_is_final(scheduled, store, monkeypatch):
    scheduled.watch().answers()

    def stop(**kwargs):
        raise agent.AgentRunStopped("stop")

    monkeypatch.setattr(agent.agent_background, "start", stop)
    assert not scheduled.run() and not scheduled.saved().get("retry_of")
    later = datetime.now(timezone.utc) + timedelta(minutes=6)
    assert agent_watches.settle_lost_runs(now=later, db=store.db) == 1
    assert scheduled.saved()["ended"] == "failed" and not scheduled.run() and not scheduled.sent


@pytest.mark.parametrize("block", ["receipt", "transient_with_receipt", "too_late", "abandoned", "released"])
def test_restart_after_interruption_checks_receipt_and_deadline(scheduled, store, block):
    scheduled.watch()
    at = scheduled.saved()["next_run_at"]
    run, _ = agent_watches.claim(ID, now=at, db=store.db)
    _, turn = pending(store, chat_id=scheduled.chat, request_id=run["request_id"])
    args = UID, scheduled.chat, turn["id"]
    if block == "abandoned":
        store.fail_turn(*args, error_code="abandoned")
    else:
        code = "storage_unavailable" if block == "transient_with_receipt" else "run_interrupted"
        store.release_unclaimed(*args, failure={"code": code})
    if block in {"receipt", "transient_with_receipt"}:
        store.receipt_ref(*args).set({"run_status": "cancelled"})
    later = at + (agent_watches.LATE_AFTER if block == "too_late" else timedelta(minutes=6))
    assert agent_watches.settle_lost_runs(now=later, db=store.db) == 1
    saved = scheduled.saved()
    if block in {"receipt", "transient_with_receipt", "too_late"}:
        assert saved["ended"] == ("missed" if block == "too_late" else "failed")
        assert saved["unread"] and not scheduled.run()
    else:
        assert saved["retry_of"] == at and saved["retry_turn"] == turn["id"] and not saved["running"]


def test_shutdown_during_tick_leaves_later_claims_untouched(store, monkeypatch):
    monkeypatch.setattr("app.services.llm.mock_llm.mock_llm_enabled", lambda: False)
    monkeypatch.setattr(agent_watches, "_tier_of", lambda uid: "pro")
    monkeypatch.setattr(agent_watches, "due", lambda **kwargs: [("first", UID), ("second", UID)])
    claims = []
    monkeypatch.setattr(type(agent.agent_background), "shutting_down", property(lambda self: bool(claims)))

    def claim(watch_id, **kwargs):
        claims.append(watch_id)
        return None, "not_due"

    monkeypatch.setattr(agent_watches, "claim", claim)
    assert asyncio.run(agent_watches.run_tick(now=AT, db=store.db)) == 0
    assert claims == ["first"]


@pytest.mark.parametrize("interval", ["once", "daily"])
@pytest.mark.parametrize("first", ["turn", "retry"])
def test_a_late_start_and_recovery_cannot_both_take_the_same_time(scheduled, store, monkeypatch, interval, first):
    from app.services.chat_store import AnswerStillRunning
    scheduled.watch(interval=interval, run_time="08:00", next_run_at=AT)
    at = scheduled.saved()["next_run_at"]
    run, _ = agent_watches.claim(ID, now=at, db=store.db)
    later = at + agent_watches.LOST_RUN_AFTER

    def begin():
        return store.create_turn(UID, scheduled.chat, question=TASK, mode="Agent", deep_search=False,
                                 selected_models=["m"], consensus_model="m", execution_mode="agent",
                                 client_request_id=run["request_id"], agent_settings={"watch_run": {
                                     "watch_id": ID, "request_id": run["request_id"], "scheduled_at": at.isoformat()}})

    if first == "turn":
        read = agent.AgentRunStore.chat_and_turn

        def race(*args):
            chat, turn = read(*args)
            assert turn is None
            begin()
            return chat, turn

        monkeypatch.setattr(agent.AgentRunStore, "chat_and_turn", race)
        assert agent_watches.settle_lost_runs(now=later, db=store.db) == 0
        assert len(scheduled.turns()) == 1
        assert scheduled.saved()["running"]["request_id"] == run["request_id"]
        assert not scheduled.saved().get("retry_of") and scheduled.saved()["runs"] == 1
    else:
        assert agent_watches.settle_lost_runs(now=later, db=store.db) == 1
        retry = scheduled.saved()["next_run_at"]
        again, _ = agent_watches.claim(ID, now=retry, db=store.db)
        with pytest.raises(AnswerStillRunning):
            begin()
        agent_watches._refused(ID, run, 409, now=retry, db=store.db)
        agent_watches._refused(ID, run, 500, now=retry, db=store.db)
        assert scheduled.saved()["running"]["request_id"] == again["request_id"]
        assert scheduled.saved()["runs"] == 1 and not scheduled.turns()


def test_restart_after_unclaimed_turn_was_released(scheduled, store):
    scheduled.watch()
    at = scheduled.saved()["next_run_at"]
    run, _ = agent_watches.claim(ID, now=at, db=store.db)
    _, turn = pending(store, chat_id=scheduled.chat, request_id=run["request_id"])
    store.release_unclaimed(UID, scheduled.chat, turn["id"])
    later = datetime.now(timezone.utc) + agent_watches.LOST_RUN_AFTER
    assert agent_watches.settle_lost_runs(now=later, db=store.db) == 1
    assert scheduled.saved()["ended"] == "failed" and scheduled.saved()["unread"]
    assert not scheduled.run()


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


def test_shutdown_and_wake_during_the_scheduler_time_calculation(monkeypatch, recwarn):
    from threading import Event

    async def nothing():
        return 0

    for name in ("run_watch_tick", "run_brief_tick", "run_notification_outbox_tick"):
        monkeypatch.setattr(watch_scheduler, name, nothing)
    monkeypatch.setattr(agent_watches, "run_tick", nothing)

    async def scenario():
        loop = asyncio.get_running_loop()
        for wake in (False, True):
            calculating, again = asyncio.Event(), asyncio.Event()
            release = Event()

            def delay(**kwargs):
                loop.call_soon_threadsafe((again if release.is_set() else calculating).set)
                assert release.wait(10)
                return 3600

            monkeypatch.setattr(watch_scheduler, "next_tick_seconds", delay)
            scheduler = asyncio.create_task(watch_scheduler.watch_scheduler_loop())
            try:
                await asyncio.wait_for(calculating.wait(), 10)
                if wake:
                    watch_scheduler.wake_watch_scheduler()
                    release.set()
                    await asyncio.wait_for(again.wait(), 10)
            finally:
                scheduler.cancel()
                release.set()
                with pytest.raises(asyncio.CancelledError):
                    await scheduler
            assert watch_scheduler._scheduler_loop is watch_scheduler._scheduler_wake_event is None

    asyncio.run(scenario())
    assert not [str(w.message) for w in recwarn if "was never awaited" in str(w.message)]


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


# --- the user asks the failed run again ---------------------------------------------------------

BUSY = _ProviderHTTPStatusError(429)


def answered(scheduled):
    return [turn["status"] for turn in scheduled.turns()]


def test_the_users_retry_is_the_run_of_a_one_time_task(scheduled, store):
    scheduled.watch().answers(BUSY)
    assert scheduled.run()
    [failed] = scheduled.turns()
    scheduled.answers()
    assert "event: final" in scheduled.retry(failed).text
    sent = len(scheduled.sent)
    saved = scheduled.saved()
    [turn] = scheduled.turns()
    assert (saved["status"], saved["ended"], saved["running"], saved["runs"]) == ("done", "ran", None, 1)
    assert saved["last_run"]["turn_id"] == turn["id"] and saved["last_run"]["outcome"] == "finding"
    # They have the answer in the chat: no message about it.
    assert not outbox_items(store) and not saved.get("unread")
    assert not scheduled.run() and len(scheduled.sent) == sent and answered(scheduled) == ["completed"]


def test_the_watch_finds_a_retry_it_was_not_told_of(scheduled, monkeypatch):
    """The take-over is lost (a short outage, the Watch's own attempt on its
    way): its next attempt reads who asked."""
    monkeypatch.setattr(agent_watches, "take_over", lambda *args, **kwargs: False)
    scheduled.watch().answers(BUSY)
    scheduled.run()
    [failed] = scheduled.turns()
    scheduled.answers()
    scheduled.retry(failed)
    assert scheduled.saved()["status"] == "active"
    before = len(scheduled.sent)
    scheduled.run()
    assert (scheduled.saved()["ended"], len(scheduled.sent), answered(scheduled)) == ("ran", before, ["completed"])


def test_a_retry_that_still_runs_when_the_watch_is_due_keeps_the_run(scheduled, store, monkeypatch):
    """Also when nobody told the Watch: it hands the run over and starts nothing."""
    monkeypatch.setattr(agent_watches, "take_over", lambda *args, **kwargs: False)
    scheduled.watch().answers(BUSY)
    scheduled.run()
    [failed] = scheduled.turns()
    seen = []

    def due_meanwhile(self, **kwargs):
        scheduled.move(datetime.now(timezone.utc) - timedelta(seconds=1))
        run, reason = agent_watches.claim(ID, now=datetime.now(timezone.utc), db=store.db, tier="pro")
        assert reason == "" and agent_watches.start_run(run, db=store.db) is False
        seen.append(record(store, ID)["running"])
        yield from good(self, **kwargs)
    scheduled.answers()
    good = AgentCompletion.stream
    monkeypatch.setattr(AgentCompletion, "stream", due_meanwhile)
    before = len(scheduled.sent)
    assert "event: final" in scheduled.retry(failed).text
    assert seen[0]["request_id"] == "retry" and seen[0]["asked"] is True
    assert (scheduled.saved()["ended"], scheduled.saved()["running"], len(scheduled.sent)) == ("ran", None, before + 1)


def test_a_retry_that_meets_the_same_busy_provider_leaves_the_task_to_the_watch(scheduled, store):
    scheduled.watch().answers(BUSY)
    scheduled.run()
    first = scheduled.saved()["retry_of"]
    [failed] = scheduled.turns()
    scheduled.retry(failed)
    saved = scheduled.saved()
    [again] = scheduled.turns()
    # Still the run of its first time, so its two hours do not start anew.
    assert (saved["status"], saved["running"], saved["retry_turn"], saved["retry_of"], saved["runs"]) == (
        "active", None, again["id"], first, 0)
    scheduled.answers()
    assert scheduled.run()
    assert answered(scheduled) == ["completed"] and scheduled.saved()["ended"] == "ran" and len(outbox_items(store)) == 2


def test_a_retry_that_fails_otherwise_ends_the_task(scheduled, store):
    scheduled.watch().answers(BUSY)
    scheduled.run()
    [failed] = scheduled.turns()
    scheduled.answers(_ProviderHTTPStatusError(400))
    scheduled.retry(failed)
    assert (scheduled.saved()["ended"], scheduled.saved()["last_run"]["outcome"]) == ("failed", "failed")
    before = len(scheduled.sent)
    assert not scheduled.run() and len(scheduled.sent) == before


def test_a_retry_that_never_began_leaves_the_task_to_the_watch(scheduled, monkeypatch):
    from app.services.agent_background import agent_background
    scheduled.watch().answers(BUSY)
    scheduled.run()
    [failed] = scheduled.turns()
    scheduled.answers()
    with monkeypatch.context() as patch:
        def refuse(**kwargs):
            raise RuntimeError("no thread")
        patch.setattr(agent_background, "start", refuse)
        try:
            scheduled.retry(failed)
        except RuntimeError:
            pass
    assert scheduled.saved()["status"] == "active"
    assert scheduled.run() and scheduled.saved()["ended"] == "ran"


def test_the_users_retry_is_the_run_of_a_repeating_watch_and_its_next_time_stands(scheduled, store):
    following = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(hours=20)
    run_time = following.strftime("%H:%M")
    scheduled.watch(interval="daily", run_date="", run_time=run_time).answers(BUSY)
    scheduled.run()
    regular = scheduled.saved()["regular_run_at"]
    [failed] = scheduled.turns()
    scheduled.answers()
    scheduled.retry(failed)
    saved = scheduled.saved()
    assert (saved["status"], saved["next_run_at"], saved["running"], saved["runs"]) == ("active", regular, None, 1)
    assert saved.get("retry_of") is None and saved["last_run"]["outcome"] == "finding" and not outbox_items(store)
    # The next regular run is a run of its own, whatever became of this one.
    assert scheduled.run() and answered(scheduled) == ["completed", "completed"]


def test_a_new_question_in_the_place_of_a_failed_run_is_not_its_run(scheduled):
    scheduled.watch().answers(BUSY)
    scheduled.run()
    [failed] = scheduled.turns()
    scheduled.answers()
    scheduled.retry(failed, question="What is the weather like?")
    assert scheduled.saved()["retry_of"] and answered(scheduled) == ["failed", "completed"]
    assert scheduled.run() and scheduled.saved()["ended"] == "ran"


def test_a_run_never_takes_the_place_of_one_that_was_asked_again(store):
    """The last word in the transaction that makes the message: whoever
    comes second finds the place taken."""
    from app.services.chat_store import AnswerStillRunning
    chat_id = store.create_chat(UID, execution_mode="agent")["id"]
    settings = {"watch_run": {"watch_id": ID, "scheduled_at": NOW.isoformat()}}

    def ask(request, **fields):
        if fields.get("agent_settings"):
            agent_watches._ref(store.db, ID).set({"uid": UID, "chat_id": chat_id, "running": {"request_id": request}})
            fields["agent_settings"] = {"watch_run": {**settings["watch_run"], "request_id": request}}
        turn = store.create_turn(UID, chat_id, question=TASK, mode="Agent", deep_search=False, selected_models=["m"],
                                 consensus_model="m", client_request_id=request, execution_mode="agent", **fields)
        store._turn_ref(UID, chat_id, turn["id"]).update({"status": "failed"})
        store._chat_ref(UID, chat_id).update({"agent_lock_until": None})
        return turn
    failed = ask("watch.1", agent_settings=settings)
    asked = ask("retry", agent_settings={}, replaces=failed["id"])
    assert asked["asked_watch_run"] == settings["watch_run"]
    with pytest.raises(AnswerStillRunning):
        ask("watch.2", agent_settings=settings, replaces=failed["id"])
    # Asked once more, the newest message stands for the run.
    assert ask("retry2", agent_settings={}, replaces=asked["id"])["asked_watch_run"] == settings["watch_run"]


def test_the_failed_message_says_when_its_run_comes_again(scheduled):
    scheduled.watch().answers(BUSY)
    scheduled.run()
    [failed] = scheduled.turns()
    assert datetime.fromisoformat(failed["agent_watch_again"]) == scheduled.saved()["next_run_at"]


# --- what else of the account is in its way ----------------------------------------------------

@pytest.mark.parametrize("broken", ["read_work_log", "reap_delegation"])
def test_a_dead_run_in_another_chat_does_not_end_a_one_time_task(scheduled, store, monkeypatch, broken):
    from test_agent_quota_recovery import dead_run, unreadable
    dead_run(store)
    scheduled.watch().answers()
    monkeypatch.setattr(type(store), broken, unreadable)
    assert scheduled.run() and scheduled.saved()["ended"] == "ran"


def test_a_storage_that_has_no_room_for_a_moment_puts_a_one_time_task_off(scheduled, monkeypatch):
    from google.api_core.exceptions import ResourceExhausted

    def full(*args, **kwargs):
        raise ResourceExhausted("later")
    scheduled.watch().answers()
    with monkeypatch.context() as patch:
        patch.setattr(agent.AgentRunStore, "chat_and_turn", full)
        assert not scheduled.run()
    assert scheduled.saved()["status"] == "active" and scheduled.saved()["retry_of"]
    assert scheduled.run() and scheduled.saved()["ended"] == "ran"
