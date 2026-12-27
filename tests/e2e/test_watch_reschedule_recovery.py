"""A scheduler process dies before it can settle a run on the Firestore emulator."""
from datetime import datetime, timedelta, timezone
import multiprocessing

from google.auth.credentials import AnonymousCredentials
from google.cloud import firestore

from app.core.e2e_profile import assert_safe_e2e_environment, e2e_test_mode_enabled
from app.services import agent_watches
from app.services.agent_runs import AgentRunStore
from app.services.chat_store import _idempotent_turn_id
from native_support import native_db  # noqa: F401 (fixture)
from tests.e2e_worker import PROJECT_ID


def _hourly_run(watch_id, at, pipe):
    assert e2e_test_mode_enabled()
    assert_safe_e2e_environment()
    db = firestore.Client(project=PROJECT_ID, credentials=AnonymousCredentials())
    run, reason = agent_watches.claim(watch_id, now=at, db=db, tier="pro")
    assert run, reason
    chat, request = run["chat_id"], run["request_id"]
    turn = AgentRunStore(db)._turn_ref(run["uid"], chat, _idempotent_turn_id(chat, request))
    turn.set({"position": 1, "question": "Check", "execution_mode": "agent", "client_request_id": request,
              "status": "pending"})
    pipe.send("running")
    assert pipe.recv() == "edited"
    turn.update({"status": "failed", "consensus": "", "failed_at": at + timedelta(minutes=2),
                 "agent_failure": {"code": "provider_unavailable"}})
    pipe.send("before turn_ended")
    pipe.recv()


def test_daily_time_survives_killing_the_hourly_worker(native_db):
    db, uid = native_db, native_db.owner()
    chat = AgentRunStore(db).create_chat(uid, execution_mode="agent")["id"]
    watch = db.tracked(agent_watches.COLLECTION)
    at = datetime(2001, 3, 10, 12, tzinfo=timezone.utc)
    tomorrow = at.replace(hour=8) + timedelta(days=1)
    for day in (at, tomorrow):
        db.tracked(agent_watches.DAYS_COLLECTION, day.date().isoformat())
    watch.set({"uid": uid, "chat_id": chat, "interval": "hourly", "status": "active",
               "next_run_at": at, "timezone": "UTC"})
    ctx = multiprocessing.get_context("spawn")
    parent, child = ctx.Pipe()
    worker = ctx.Process(target=_hourly_run, args=(watch.id, at, child))
    worker.start()
    child.close()
    try:
        assert parent.poll(30) and parent.recv() == "running"
        changed = agent_watches.update(uid, watch.id, interval="daily", run_time="08:00", tier="pro",
                                       db=db, now=at + timedelta(minutes=1))
        assert changed["next_run_at"] == tomorrow.isoformat()
        parent.send("edited")
        assert parent.poll(30) and parent.recv() == "before turn_ended"
    finally:
        worker.kill()
        worker.join(timeout=10)
        parent.close()
    assert worker.exitcode
    restart = at + timedelta(minutes=20)
    assert agent_watches.settle_lost_runs(db=db, now=restart) == 1
    assert agent_watches.settle_lost_runs(db=db, now=restart) == 0
    saved = watch.get().to_dict()
    assert saved["last_run"]["outcome"] == "failed"
    assert (saved["interval"], saved["next_run_at"], saved["retry_of"]) == ("daily", tomorrow, None)
    late = tomorrow + timedelta(minutes=20)
    run, reason = agent_watches.claim(watch.id, now=late, db=db)
    assert not reason and run["scheduled_at"] == tomorrow
    assert agent_watches.claim(watch.id, now=late, db=db) == (None, "not_due")
