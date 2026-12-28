"""What an interrupted run may still do after a user changed its schedule."""
from datetime import timedelta

import pytest
from fastapi import HTTPException

from app.services import agent_watches
from test_agent_runs import UID, store  # noqa: F401 (fixture)
from test_agent_watch_once import AT, planned
from test_agent_watches import FAILED_AT_ONCE, FOUND, NOW, lost_run, outbox_items, record, router  # noqa: F401 (fixture)

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")


@pytest.mark.parametrize("turn, outcome", [
    (None, None),
    ({**FAILED_AT_ONCE, "failed_at": NOW + timedelta(hours=1, minutes=10)}, "failed"),
    ({"agent_watch_run": {"pause": {"reason": "Which page?"}}}, "needs_you"),
    ({"agent_watch_run": {"done": {"reason": "Registration opened."}}}, "done"),
    (FOUND, "finding"),
    ({"status": "failed", "agent_failure": {"code": "cancelled"},
      "failed_at": NOW + timedelta(hours=1, minutes=10)}, "failed"),
])
def test_recovery_keeps_the_daily_schedule_saved_during_an_hourly_run(store, turn, outcome):
    watch_id, _, restart = lost_run(store, turn=turn)
    running = record(store, watch_id)
    edit = running["running"]["started_at"] + timedelta(minutes=1)
    daily = dict(interval="daily", run_time="08:00", timezone_name="Europe/Berlin")
    tomorrow = NOW.replace(hour=7) + timedelta(days=1)
    changed = agent_watches.update(UID, watch_id, tier="pro", db=store.db, now=edit, **daily)
    assert changed["next_run_at"] == tomorrow.isoformat()

    assert agent_watches.settle_lost_runs(now=restart, db=store.db) == 1
    assert agent_watches.settle_lost_runs(now=restart, db=store.db) == 0
    saved = record(store, watch_id)
    assert saved["running"] is None
    assert (saved["status"], saved["interval"], saved["next_run_at"], saved["retry_of"]) == (
        "active", "daily", tomorrow, None)
    if outcome:
        assert saved["last_run"]["outcome"] == outcome and len(saved["looks"]) == 1
    if outcome in {"needs_you", "finding", "done"}:
        assert outbox_items(store)
    for item in outbox_items(store):
        assert not item["payload"]["paused"] and not item["payload"]["goal_met"]
        assert item["payload"]["outcome"] != "done"

    assert not agent_watches.due(now=running["next_run_at"], db=store.db)
    late = tomorrow + timedelta(minutes=20)
    run, reason = agent_watches.claim(watch_id, now=late, db=store.db)
    assert not reason and run["scheduled_at"] == tomorrow
    assert agent_watches.claim(watch_id, now=late, db=store.db) == (None, "not_due")
    assert record(store, watch_id)["next_run_at"] == tomorrow + timedelta(days=1)


@pytest.mark.parametrize("change,result", [
    ({"goal": ""}, {"done": {"reason": "Registration opened."}}),
    ({"goal": "Registration is closed"}, {"done": {"reason": "Registration opened."}}),
    ({"task": "Check the weather."}, {"pause": {"reason": "Which registration page?"}}),
])
def test_a_late_result_belongs_to_the_original_task_and_goal(store, change, result):
    watch_id, _, restart = lost_run(store, turn={"agent_watch_run": result})
    before = record(store, watch_id)
    at = before["running"]["started_at"] + timedelta(seconds=30)
    agent_watches.update(UID, watch_id, db=store.db, now=at, **change)
    assert agent_watches.settle_lost_runs(now=restart, db=store.db) == 1
    after = record(store, watch_id)
    assert after["status"] == "active" and after["next_run_at"] == before["next_run_at"]
    assert all(after[field] == value for field, value in change.items())
    payload = outbox_items(store)[0]["payload"]
    assert (payload["task"], payload["goal"]) == (before["task"], before["goal"])
    assert not payload["paused"] and not payload["goal_met"] and payload["outcome"] != "done"


def test_saving_the_same_goal_and_task_still_allows_the_current_run_to_finish(store):
    watch_id, _, restart = lost_run(store, turn={"agent_watch_run": {"done": {"reason": "Registration opened."}}})
    before = record(store, watch_id)
    agent_watches.update(UID, watch_id, db=store.db, task=before["task"], goal=before["goal"],
                         now=before["running"]["started_at"] + timedelta(seconds=30))
    assert agent_watches.settle_lost_runs(now=restart, db=store.db) == 1
    assert record(store, watch_id)["status"] == "done"


def test_resume_while_the_old_run_is_stopping_outlives_its_pause(store):
    watch_id, _, restart = lost_run(store, turn={"agent_watch_run": {"pause": {"reason": "Which page?"}}})
    at = record(store, watch_id)["running"]["started_at"]
    agent_watches.pause(UID, watch_id, db=store.db, now=at + timedelta(minutes=1))
    resumed = agent_watches.resume(UID, watch_id, tier="pro", db=store.db, now=at + timedelta(minutes=2))
    assert agent_watches.settle_lost_runs(now=restart, db=store.db) == 1
    saved = record(store, watch_id)
    assert saved["last_run"]["outcome"] == "needs_you"
    assert saved["status"] == "active" and saved["next_run_at"].isoformat() == resumed["next_run_at"]
    assert outbox_items(store)[0]["payload"]["paused"] is False


def test_saving_the_same_interval_during_a_run_still_allows_its_retry(store):
    watch_id, _, restart = lost_run(store)
    before = record(store, watch_id)
    agent_watches.update(UID, watch_id, interval="hourly", tier="pro", db=store.db,
                         now=restart - timedelta(minutes=1))
    assert agent_watches.settle_lost_runs(now=restart, db=store.db) == 1
    saved = record(store, watch_id)
    assert saved["regular_run_at"] == before["next_run_at"]
    assert saved["retry_of"] == before["running"]["scheduled_at"]


@pytest.mark.parametrize("old_result", ["recovery", "cannot_run", "already_ran"])
def test_a_one_time_task_moved_after_a_stale_run_keeps_its_new_time(store, old_result):
    watch, _ = planned(store)
    watch_id = watch["id"]
    run, reason = agent_watches.claim(watch_id, now=AT, db=store.db)
    assert run, reason
    later = AT + agent_watches.RUN_STALE_AFTER + timedelta(minutes=1)
    changed = agent_watches.update(UID, watch_id, date="2026-11-05", db=store.db, now=later)
    if old_result == "recovery":
        assert agent_watches.settle_lost_runs(now=later, db=store.db) == 1
    else:
        agent_watches._not_started(watch_id, old_result, db=store.db, now=later, request_id=run["request_id"])
    saved = record(store, watch_id)
    assert saved["status"] == "active" and saved["next_run_at"].isoformat() == changed["next_run_at"]
    assert saved["running"] is None and not outbox_items(store)
    due = saved["next_run_at"]
    next_run, reason = agent_watches.claim(watch_id, now=due, db=store.db)
    assert next_run and next_run["request_id"] != run["request_id"], reason
    before = record(store, watch_id)
    agent_watches._refused(watch_id, run, 404, db=store.db, now=due)
    agent_watches._refused(watch_id, run, 409, db=store.db, now=due)
    assert record(store, watch_id) == before and not outbox_items(store)


def test_a_refused_start_reports_the_old_failure_without_ending_the_new_schedule(store, router):
    watch_id, _, restart = lost_run(store)
    saved = record(store, watch_id)
    run = {**saved, **saved["running"], "id": watch_id}
    changed = agent_watches.update(UID, watch_id, interval="daily", run_time="08:00", db=store.db, now=restart)
    router(HTTPException(status_code=422))
    assert not agent_watches.start_run(run, db=store.db, now=restart)
    after = record(store, watch_id)
    assert after["last_run"]["outcome"] == "cannot_run" and after["running"] is None
    assert after["status"] == "active" and after["next_run_at"].isoformat() == changed["next_run_at"]
