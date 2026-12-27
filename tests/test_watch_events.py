"""Webhook delivery and the standard Watch claim, with the in-memory store and fake model."""
import json
from datetime import timedelta
from threading import Event

import pytest

from app.services import agent_watches as watches, watch_events
from app.services.chat_store import AnswerStillRunning
from test_agent_runs import AUTH, UID, api, store  # noqa: F401
from test_agent_watch_versions import older  # noqa: F401
from test_agent_watches import NOW, outbox_items, record, watch_api  # noqa: F401

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")
TASK = "Summarize the public release notes."
FILTER = "release.published"
LARGE = 2**53 + 3


@pytest.fixture(autouse=True)
def watch_clock(monkeypatch):
    monkeypatch.setattr(watches, "utcnow", lambda: NOW)


def setup(store, uid=UID):
    return watches.create(uid, tier="free", interval="event", event_type=FILTER, task=TASK, db=store.db, now=NOW)


def send(store, watch, identifier=LARGE, *, now=NOW):
    return watch_events.deliver(store.db, watch["webhook_token"], FILTER, str(identifier), now=now)


def test_only_explicit_new_chat_and_exact_filter_can_queue_a_run(watch_api):
    client, store, calls = watch_api
    create = {"interval": "event", "task": TASK, "event_type": FILTER}
    for bad in [{"event_type": "*"}, {"interval": "daily"}, {"goal": "end"},
                {"chat_id": "a" * 32}, {"event_type": None}, {"event_profile": "admin"}]:
        assert client.post("/agent/watches", headers=AUTH, json={**create, **bad}).status_code == 422
    response = client.post("/agent/watches", headers=AUTH, json=create)
    assert response.status_code == 201 and "no-store" in response.headers["cache-control"]
    watch, token = response.json()["watch"], response.json()["webhook_token"]
    assert watch["event_profile"] == watch_events.PROFILE and not watch["next_run_at"]
    assert not watch["email_enabled"] and not watch["telegram_enabled"]
    assert token not in str(store.db.documents)
    listing = client.get("/agent/watches", headers=AUTH).json()
    assert listing["watches"] == [watch] and "event_key" not in str(listing)
    assert not watches.due(db=store.db)
    path = "/agent/watches/" + watch["id"]
    for change in ({"task": "Change the task"}, {"interval": "daily"}, {"email_enabled": True}):
        assert client.patch(path, headers=AUTH, json=change).status_code == 409
    assert client.post(path + "/run", headers=AUTH).status_code == 409

    def post(key=token, **changes):
        return client.post("/api/watch-events", headers={"X-Consens-Webhook": key},
                           json={"type": FILTER, "id": LARGE, **changes})

    assert post("").status_code == post(token[:33] + "0" * 64).status_code == 403
    for bad in ({"id": 1.5}, {"id": True}, {"id": "a" * 129}, {"id": {}}, {"task": "write"},
                {"rights": ["admin"]}, {"uid": "other"}):
        assert post(**bad).status_code == 422
    assert post(type="Release.published").json()["status"] == "filtered"
    assert not watches.due(db=store.db)
    for n in (LARGE, LARGE + 1):
        assert post(id=n).status_code == 202
        assert post(id=str(n)).json()["status"] == "duplicate"
    data = record(store, watch["id"])
    assert [item["id"] for item in data["event_queue"]] == [str(LARGE), str(LARGE + 1)]
    assert not calls


def test_claim_pause_duplicate_resume_and_an_independent_account(store):
    watch, other = setup(store), setup(store, "another")
    db, wid = store.db, watch["id"]
    assert send(store, watch) == send(store, other) == "queued"
    assert send(store, watch, LARGE + 1) == "queued"
    run, reason = watches.claim(wid, now=NOW, db=db, tier="free")
    assert not reason and run["event"]["id"] == str(LARGE)
    assert watches.claim(wid, now=NOW, db=db)[1] == "running"
    watches.pause(UID, wid, db=db)
    assert send(store, watch) == "denied"
    assert watches.claim(wid, now=NOW, db=db)[1] == "not_due"
    watches._not_started(wid, "not_started", request_id=run["request_id"], db=db, now=NOW)
    watches.resume(UID, wid, db=db, tier="free", now=NOW)
    assert send(store, watch) == send(store, watch, LARGE + 1) == "duplicate"
    second, reason = watches.claim(wid, now=NOW, db=db, tier="free")
    assert not reason and second["event"]["id"] == str(LARGE + 1)
    assert run["request_id"] != second["request_id"] and record(store, wid)["runs"] == 2
    assert watches.claim(wid, now=NOW, db=db)[1] == "not_due"
    watches.stop(UID, wid, db=db)
    assert send(store, watch, "next") == "denied"
    watches.delete_for_account(db, UID)
    assert not list(watch_events.receipts(db, UID).stream())
    assert send(store, other) == "duplicate"


@pytest.mark.parametrize("change", ["pause", "stop", "task", "event_type", "event_profile"])
def test_claim_cannot_cross_revocation_or_version_change(store, change):
    watch = setup(store)
    db, wid = store.db, watch["id"]
    send(store, watch)
    run, _ = watches.claim(wid, db=db, now=NOW)
    if change == "pause":
        watches.pause(UID, wid, db=db)
        watches.resume(UID, wid, db=db, tier="free")
    elif change == "stop":
        watches.stop(UID, wid, db=db)
    else:
        watches._ref(db, wid).update({change: "changed"})
        assert send(store, watch, "another") == "denied"
    with pytest.raises(AnswerStillRunning):
        store.create_turn(UID, watch["chat_id"], question=TASK, mode="Agent", deep_search=False, sweep=False,
                          selected_models=["m"], consensus_model="m", execution_mode="agent",
                          client_request_id=run["request_id"], agent_settings={"watch_run": {
                              "watch_id": wid, "request_id": run["request_id"], "event": run["event"]}})


def test_recovery_keeps_order_and_a_full_queue_can_be_retried(store, monkeypatch):
    watch = setup(store)
    db, wid = store.db, watch["id"]
    monkeypatch.setattr(watch_events, "MAX_PENDING", 2)
    assert [send(store, watch, n) for n in (1, 2, 1, 3)] == ["queued", "queued", "duplicate", "busy"]
    run, _ = watches.claim(wid, db=db, now=NOW)
    assert watches._retry_soon(wid, run, db=db, now=NOW) is True
    assert watches.claim(wid, db=db, now=NOW)[1] == "not_due"
    again, _ = watches.claim(wid, db=db, now=NOW + watches.BUSY_RETRY)
    assert again["event"] == run["event"] and again["request_id"] != run["request_id"]
    assert send(store, watch, 3) == "queued"


def test_only_stored_task_and_fixed_tools_reach_the_model(watch_api, monkeypatch):
    from app.api.routers import agent
    _, store, calls = watch_api
    watch = setup(store)
    wid, db = watch["id"], store.db
    monkeypatch.setattr(agent, "vm_allowed", lambda uid: True)
    monkeypatch.setattr(watches.PICTURES, "look", lambda *args, **kwargs: None)
    finished = Event()
    original = watches.turn_ended

    def ended(*args):
        try:
            return original(*args, db=db, now=watches.utcnow())
        finally:
            finished.set()

    monkeypatch.setattr(watches, "turn_ended", ended)
    for n in (LARGE, LARGE + 1):
        assert send(store, watch, n) == "queued"
        assert send(store, watch, n) == "duplicate"
        run, reason = watches.claim(wid, db=db, now=NOW, tier="free")
        assert not reason
        finished.clear()
        assert watches.start_run(run, db=db, now=NOW)
        assert finished.wait(5)
        watches.pause(UID, wid, db=db)
        assert send(store, watch, n) == "denied"
        watches.resume(UID, wid, db=db, now=NOW, tier="free")
        assert send(store, watch, n) == "duplicate"
    assert len(calls) == 2 and not calls.reviews
    for call in calls:
        names = {t["function"]["name"] for t in call["tools"] if t.get("type") == "function"}
        assert names <= watch_events.TOOLS
        prompt = json.dumps(call["messages"])
        assert TASK in prompt and FILTER not in prompt and str(LARGE) not in prompt and watch["webhook_token"] not in prompt
    assert not outbox_items(store)
    saved, = watches.list_for(UID, db=db)
    assert [item["event_id"] for item in saved["looks"]] == [str(LARGE), str(LARGE + 1)]
    assert saved["runs"] == 2 and saved["unread"] and not saved["next_run_at"]


@pytest.mark.parametrize("reason", ["pause", "expiry", "empty", "reserved"])
def test_first_admission_stops_before_the_model(watch_api, monkeypatch, reason):
    from app.services.agent_quota import AgentTokenBudgetExceeded
    _, store, calls = watch_api
    watch = setup(store)
    wid, db = watch["id"], store.db
    send(store, watch)
    run, _ = watches.claim(wid, db=db, now=NOW)
    if reason in {"empty", "reserved"}:
        for i in range(4):
            send(store, watch, i)
    claim = type(store)._claim_delegated
    finished = Event()
    original = watches.turn_ended

    def stop_before_claim(self, *args, **kwargs):
        if reason == "pause":
            watches.pause(UID, wid, db=db, now=NOW)
            watches.resume(UID, wid, db=db, tier="free", now=NOW)
        elif reason == "expiry":
            monkeypatch.setattr(watches, "utcnow", lambda: NOW + watches.LATE_AFTER)
        else:
            raise AgentTokenBudgetExceeded(int(reason == "reserved"), 2)
        return claim(self, *args, **kwargs)

    def ended(*args):
        try:
            return original(*args, db=db, now=watches.utcnow())
        finally:
            finished.set()

    monkeypatch.setattr(type(store), "_claim_delegated", stop_before_claim)
    monkeypatch.setattr(watches, "turn_ended", ended)
    assert watches.start_run(run, db=db, now=NOW)
    assert finished.wait(5)
    assert not calls and not record(store, wid)["next_run_at"]
    saved, = watches.list_for(UID, db=db)
    if reason == "expiry":
        assert saved["looks"][-1]["outcome"] == "expired"
        assert saved["looks"][-1]["event_id"] == str(LARGE)
    if reason in {"empty", "reserved"}:
        assert saved["status"] == "paused" and saved["pending_events"] == 4
        assert saved["looks"][-1]["reason"] == "allowance"
        assert watches.claim(wid, db=db, now=NOW)[1] == "not_due"
        watches.resume(UID, wid, db=db, tier="free", now=NOW)
        assert watches.claim(wid, db=db, now=NOW)[0]["event"]["id"] == "0"
    assert send(store, watch) == "duplicate"


def test_an_old_scheduler_cannot_convert_a_webhook_to_a_timer(store, older):
    from test_agent_watch_versions import acts
    watch = setup(store)
    wid = watch["id"]
    send(store, watch)
    for paused in (False, True):
        if paused:
            watches.pause(UID, wid, db=store.db)
        before = record(store, wid)
        assert not older.due(db=store.db, now=NOW)
        acts(older, store, wid, now=NOW)
        assert record(store, wid) == before


def test_full_queue_expires_during_pause_with_every_id_visible(watch_api, monkeypatch):
    _, store, calls = watch_api
    watch = setup(store)
    wid, db = watch["id"], store.db
    ids = [str(LARGE + n) for n in range(watch_events.MAX_PENDING)]
    for identifier in ids:
        assert send(store, watch, identifier) == "queued"
    assert watches.pause(UID, wid, db=db)["pending_events"] == len(ids)
    later = NOW + timedelta(days=60)
    monkeypatch.setattr(watches, "utcnow", lambda: later)
    paused, = watches.list_for(UID, db=db)
    assert paused["pending_events"] == 0
    resumed = watches.resume(UID, wid, db=db, tier="free")
    assert paused["looks"] == resumed["looks"]
    assert [item["event_id"] for item in resumed["looks"]] == ids
    assert {item["outcome"] for item in resumed["looks"]} == {"expired"}
    assert not resumed["runs"] and not resumed["next_run_at"] and not record(store, wid)["event_queue"]
    assert watches.claim(wid, db=db)[1] == "not_due" and not calls
    assert send(store, watch, now=later) == "duplicate"


def test_expired_delivery_cannot_block_a_full_queue_or_be_replayed(store, monkeypatch):
    monkeypatch.setattr(watch_events, "MAX_PENDING", 1)
    watch = setup(store)
    assert send(store, watch) == "queued"
    later = NOW + watches.LATE_AFTER
    assert send(store, watch, "fresh", now=later) == "queued"
    assert send(store, watch, now=later) == "duplicate"
    data = record(store, watch["id"])
    assert data["last_run"]["outcome"] == "expired" and data["last_run"]["event_id"] == str(LARGE)
    assert watches.claim(watch["id"], db=store.db, now=later)[0]["event"]["id"] == "fresh"


def test_an_expired_event_does_not_cost_the_next_one_its_last_minute(store):
    watch = setup(store)
    wid, db = watch["id"], store.db
    accepted = NOW + timedelta(minutes=1)
    deadline = NOW + watches.LATE_AFTER
    assert send(store, watch) == "queued"
    assert send(store, watch, "next", now=accepted) == "queued"
    run, reason = watches.claim(wid, db=db, now=deadline)
    assert reason == "" and run["event"]["id"] == "next"
    assert run["scheduled_at"] == accepted
    data = record(store, wid)
    assert data["last_run"] == {"outcome": "expired", "event_id": str(LARGE), "at": deadline}
    assert data["runs"] == watches._day_ref(db, deadline).get().to_dict()["runs"] == 1
    assert not data["event_queue"] and send(store, watch, now=deadline) == "duplicate"


@pytest.mark.parametrize("limit,reason", [
    ("get_agent_watch_max_runs_per_day", "budget"),
    ("get_agent_watch_max_runs_per_account_day", "account_budget"),
])
def test_expiry_keeps_the_next_delivery_when_the_budget_is_spent(store, monkeypatch, limit, reason):
    watch = setup(store)
    wid, db = watch["id"], store.db
    assert send(store, watch) == "queued"
    assert send(store, watch, "next", now=NOW + timedelta(minutes=1)) == "queued"
    deadline = NOW + watches.LATE_AFTER
    with monkeypatch.context() as patch:
        patch.setattr(watches.cfg, limit, lambda: 0)
        assert watches.claim(wid, db=db, now=deadline) == (None, reason)
    data = record(store, wid)
    assert not data["runs"] and data["last_run"]["outcome"] == "expired"
    assert [event["id"] for event in data["event_queue"]] == ["next"]
    assert watches.claim(wid, db=db, now=deadline)[0]["event"]["id"] == "next"


def test_short_pause_and_busy_chat_never_extend_the_acceptance_window(store):
    watch = setup(store)
    wid, db = watch["id"], store.db
    deadline = NOW + watches.LATE_AFTER
    send(store, watch)
    send(store, watch, "next", now=NOW + timedelta(hours=1))
    watches.pause(UID, wid, db=db)
    before = deadline - timedelta(minutes=5)
    watches.resume(UID, wid, tier="free", db=db, now=before)
    run, _ = watches.claim(wid, db=db, now=before)
    assert run["scheduled_at"] == NOW
    watches._refused(wid, run, 409, db=db, now=before)
    assert record(store, wid)["next_run_at"] == deadline
    assert not record(store, wid)["runs"] and not watches._day_ref(db, NOW).get().to_dict()["runs"]
    run, reason = watches.claim(wid, db=db, now=deadline)
    assert not reason and run["event"]["id"] == "next" and not run["retry_turn"]
    data = record(store, wid)
    assert data["last_run"] == {"outcome": "expired", "event_id": str(LARGE), "at": deadline}
    assert data["runs"] == watches._day_ref(db, NOW).get().to_dict()["runs"] == 1
    assert send(store, watch, now=deadline) == "duplicate"


@pytest.mark.parametrize("stage", ["queue", "reserved", "recovery"])
def test_late_event_never_calls_the_model(watch_api, stage):
    _, store, calls = watch_api
    watch = setup(store)
    wid, db = watch["id"], store.db
    send(store, watch)
    late = NOW + timedelta(days=3)
    if stage == "queue":
        assert watches.claim(wid, db=db, now=late) == (None, "late")
    else:
        run, _ = watches.claim(wid, db=db, now=NOW)
        if stage == "reserved":
            assert not watches.start_run(run, db=db, now=late)
        else:
            assert watches.settle_lost_runs(db=db, now=late) == 1
    assert not calls
    data = record(store, wid)
    assert not data["runs"] and not data["next_run_at"]
    assert data["looks"][-1]["event_id"] == str(LARGE) and data["last_run"]["outcome"] == "expired"


def test_provider_refusal_after_first_admission_does_not_repeat_the_event(store):
    from app.services.chat_store import _idempotent_turn_id
    watch = setup(store)
    wid, db, chat = watch["id"], store.db, watch["chat_id"]
    send(store, watch)
    run, _ = watches.claim(wid, db=db, now=NOW)
    tid = _idempotent_turn_id(chat, run["request_id"])
    store.receipt_ref(UID, chat, tid).set({"at": NOW})
    store._turn_ref(UID, chat, tid).set({"status": "failed", "question": TASK, "position": 1,
                                         "execution_mode": "agent", "client_request_id": run["request_id"],
                                         "agent_failure": {"code": "provider_rate_limited"}})
    info = {"watch_id": wid, "request_id": run["request_id"], "scheduled_at": NOW.isoformat()}
    assert watches.turn_ended(UID, chat, tid, info, db=db, now=NOW) == "failed"
    assert not record(store, wid)["next_run_at"] and send(store, watch) == "duplicate"


def test_recovery_cannot_replay_an_admitted_event_even_if_the_turn_is_missing(store):
    from app.services.chat_store import _idempotent_turn_id
    watch = setup(store)
    wid, db, chat = watch["id"], store.db, watch["chat_id"]
    send(store, watch)
    run, _ = watches.claim(wid, db=db, now=NOW)
    tid = _idempotent_turn_id(chat, run["request_id"])
    store.receipt_ref(UID, chat, tid).set({"at": NOW})
    assert watches.settle_lost_runs(db=db, now=NOW + watches.LOST_RUN_AFTER) == 1
    data = record(store, wid)
    assert data["last_run"]["event_id"] == str(LARGE) and data["last_run"]["outcome"] == "failed"
    assert data["runs"] == 1 and not data["next_run_at"] and not data["event_queue"]
