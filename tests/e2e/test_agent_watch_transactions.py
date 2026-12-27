"""A delayed Watch start and a recovering scheduler in separate Firestore transactions."""
from datetime import datetime, timedelta, timezone
import threading

import pytest

from app.services import agent_watches
from app.services.agent_runs import AgentRunStore
from app.services.chat_store import AnswerStillRunning, _idempotent_turn_id
from native_support import native_db, race_with_worker_retry


@pytest.mark.parametrize("first", ["start", "retry"])
def test_delayed_watch_start_and_recovery_are_exclusive(native_db, monkeypatch, first):
    db, uid = native_db, native_db.owner()
    store = AgentRunStore(db)
    chat = store.create_chat(uid, execution_mode="agent")["id"]
    watch = db.tracked(agent_watches.COLLECTION)
    at = datetime(2089, 3, 10, tzinfo=timezone.utc)
    day = db.tracked(agent_watches.DAYS_COLLECTION, at.date().isoformat())
    watch.set({"uid": uid, "chat_id": chat, "interval": "once", "status": "planned", "once_at": at})
    run, reason = agent_watches.claim(watch.id, now=at, db=db)
    assert not reason
    request = run["request_id"]
    turn = store._turn_ref(uid, chat, _idempotent_turn_id(chat, request))
    later = at + agent_watches.LOST_RUN_AFTER

    # Let the first worker finish its reads before the other starts. Both
    # transactions must be open before either commits. SDK retries run freely.
    ready, both = threading.Event(), threading.Event()
    transaction = type(db.transaction())
    commit = transaction._commit

    def overlap(tx):
        if not ready.is_set():
            ready.set()
            assert both.wait(15)
        else:
            both.set()
        return commit(tx)

    monkeypatch.setattr(transaction, "_commit", overlap)

    def start():
        if first != "start":
            assert ready.wait(15)
        try:
            store.create_turn(uid, chat, question="Check", mode="Agent", deep_search=False, sweep=False,
                              selected_models=["m"], consensus_model="m", execution_mode="agent",
                              client_request_id=request, agent_settings={"watch_run": {
                                  "watch_id": watch.id, "request_id": request, "scheduled_at": at.isoformat()}})
            return True
        except AnswerStillRunning:
            return False

    def retry():
        if first != "retry":
            assert ready.wait(15)
        return agent_watches._retry_soon(watch.id, run, db=db, now=later) is True

    def snapshot():
        return watch.get().to_dict(), turn.get().to_dict(), day.get().to_dict()

    began, retried = race_with_worker_retry(start, retry, snapshot=snapshot)
    data = agent_watches.watch_data(watch.get())
    assert began != retried
    assert turn.get().exists == began
    assert data["runs"] == day.get().to_dict()["runs"] == int(began)
    if began:
        assert data["running"]["request_id"] == request and not data.get("next_run_at")
    else:
        assert not data["running"] and data["retry_of"] == at
        assert data["next_run_at"] == later + agent_watches.BUSY_RETRY


@pytest.mark.parametrize("expired_first", [False, True])
def test_concurrent_webhooks_share_one_receipt_and_claim(native_db, monkeypatch, expired_first):
    from app.services import watch_events
    db, uid = native_db, native_db.owner()
    at = datetime(2089, 3, 11, tzinfo=timezone.utc)
    monkeypatch.setattr(agent_watches, "_wake_scheduler", lambda: None)
    watch = agent_watches.create(uid, tier="free", interval="event", task="Check the release notes.",
                                 event_type="published", db=db, now=at)
    ref = db.tracked(agent_watches.COLLECTION, watch["id"])
    db.tracked(agent_watches.DAYS_COLLECTION, at.date().isoformat())

    def send():
        return watch_events.deliver(db, watch["webhook_token"], "published", str(2**53 + 1), now=at)

    def snapshot():
        return ref.get().to_dict(), [r.id for r in watch_events.receipts(db, uid).stream()]

    assert sorted(race_with_worker_retry(send, send, snapshot=snapshot)) == ["duplicate", "queued"]
    assert len(snapshot()[1]) == 1

    due = at
    if expired_first:
        assert watch_events.deliver(db, watch["webhook_token"], "published", "next",
                                    now=at + timedelta(minutes=1)) == "queued"
        due = at + agent_watches.LATE_AFTER

    def claim():
        return agent_watches.claim(ref.id, db=db, now=due)[1]

    assert sorted(race_with_worker_retry(claim, claim, snapshot=snapshot)) == ["", "not_due"]
    assert send() == "duplicate"
    saved = agent_watches.watch_data(ref.get())
    assert saved["runs"] == 1 and not saved["event_queue"]
    if expired_first:
        assert saved["running"]["event"]["id"] == "next"
        assert saved["last_run"] == {"outcome": "expired", "at": due, "event_id": str(2**53 + 1)}
