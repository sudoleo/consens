import asyncio
import json
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException
from starlette.responses import StreamingResponse

from app.api.routers import agent
from app.services import agent_watches, push
from test_agent_runs import UID, store  # noqa: F401
from test_agent_watches import outbox_items, proposed_chat, record, router  # noqa: F401

CALENDAR = json.loads((Path(__file__).parent / "fixtures" / "schedule_times.json").read_text())
pytestmark = pytest.mark.usefixtures("deepseek_default_agent")


@pytest.mark.parametrize("case", CALENDAR, ids=lambda case: case["local"])
@pytest.mark.parametrize("interval", ["weekly", "once"])
def test_fixed_zone_claim_and_delivery_across_clock_changes(store, monkeypatch, case, interval):
    told = []
    monkeypatch.setattr(push, "tell", lambda *args: told.append(args) or True)
    date, time = case["local"].split("T")
    due = datetime.fromisoformat(case["due"])
    chat, turn = proposed_chat(store)
    watch = agent_watches.create(UID, chat_id=chat, task="Read the news.", tier="free", interval=interval,
                                 run_time=time, weekday="sunday", date=date, timezone_name=case["zone"],
                                 db=store.db, now=due - timedelta(days=1))
    watch_id = watch["id"]

    def claim(now):
        return agent_watches.claim(watch_id, now=now, db=store.db, tier="free")

    assert record(store, watch_id)["next_run_at"] == due
    assert claim(due - timedelta(microseconds=1)) == (None, "not_due")
    run, reason = claim(due)
    assert reason == "" and run["scheduled_at"] == due
    assert claim(due) == (None, "not_due")
    store.db.turns(UID, chat)[turn]["agent_watch_run"] = {"finding": {"summary": "Today's news."}}
    for _ in range(2):
        agent_watches.turn_ended(UID, chat, turn, {"watch_id": watch_id, "request_id": run["request_id"],
                                                  "scheduled_at": due.isoformat()}, db=store.db, now=due)
    assert claim(due + timedelta(hours=1)) == (None, "not_due")
    assert len(told) == (1 if interval == "once" else 0)
    assert len(record(store, watch_id)["looks"]) == 1
    assert sorted(item["channel"] for item in outbox_items(store)) == ["email", "telegram"]
    following = datetime.fromisoformat(case["next"])
    assert record(store, watch_id)["next_run_at"] == (following if interval == "weekly" else None)
    # The reader moved. The saved schedule still follows Berlin.
    there = following.astimezone(ZoneInfo(case["device"]))
    if interval == "weekly":
        assert claim(there)[0]["scheduled_at"] == following
    else:
        assert claim(there) == (None, "not_due")
    assert claim(datetime.fromisoformat(case["device_next"])) == (None, "not_due")


def test_refused_catch_up_across_the_repeated_hour_keeps_the_concurrent_edit(store, router, monkeypatch):
    monkeypatch.setattr("app.services.llm.mock_llm.mock_llm_enabled", lambda: False)
    monkeypatch.setattr(agent_watches, "_days_purged", None)
    chat, turn = proposed_chat(store)
    due = datetime.fromisoformat("2026-10-25T00:30:00Z")
    watch = agent_watches.create(UID, chat_id=chat, task="Read the news.", tier="free", interval="weekly",
                                 run_time="02:30", weekday="sunday", timezone_name="Europe/Berlin",
                                 db=store.db, now=due - timedelta(days=8))
    watch_id = watch["id"]

    def tick(now):
        return asyncio.run(agent_watches.run_tick(now=now, db=store.db))

    busy = router(HTTPException(status_code=409))
    missed = due - timedelta(days=6)
    assert tick(missed) == 0
    saved = record(store, watch_id)
    assert not busy.calls and saved["last_skipped_at"] == missed and saved["next_run_at"] == due

    # 02:55 CEST and 02:05 CET are ten minutes apart, in that order.
    late = due + timedelta(minutes=25)
    retry = late + agent_watches.BUSY_RETRY
    assert tick(late) == 0
    saved = record(store, watch_id)
    assert (saved["retry_of"], saved["next_run_at"]) == (due, retry)

    def edit_then_refuse(uid, payload, *, watch_run):
        agent_watches.update(uid, watch_id, interval="daily", run_time="03:00", db=store.db, now=retry)
        return busy(uid, payload, watch_run=watch_run)

    monkeypatch.setattr(agent, "start_agent_turn", edit_then_refuse)
    assert tick(retry) == 0
    first, second = [call[2] for call in busy.calls]
    assert first["scheduled_at"] == second["scheduled_at"] == due.isoformat()
    assert first["request_id"] != second["request_id"]
    moved = datetime.fromisoformat("2026-10-25T02:00:00Z")
    saved = record(store, watch_id)
    assert (saved["next_run_at"], saved["retry_of"], saved["running"], saved["runs"]) == (moved, None, None, 0)

    accepted = router(StreamingResponse(iter(())))
    assert tick(retry + agent_watches.BUSY_RETRY) == 0
    assert tick(due + timedelta(hours=1)) == 0
    assert tick(moved) == 1
    [(_, _, current)] = accepted.calls
    assert current["scheduled_at"] == moved.isoformat()
    agent_watches._refused(watch_id, {**second, "scheduled_at": due}, 409, db=store.db, now=moved)
    assert record(store, watch_id)["running"]["request_id"] == current["request_id"]
    assert agent_watches.turn_ended(UID, chat, turn, current, db=store.db, now=moved) == "quiet"
    assert tick(moved) == 0
    saved = record(store, watch_id)
    assert saved["next_run_at"] == moved + timedelta(days=1)
    assert saved["runs"] == len(saved["looks"]) == len(accepted.calls) == 1
    day = store.db.collection(agent_watches.DAYS_COLLECTION).document(moved.date().isoformat()).get().to_dict()
    assert day["runs"] == day["accounts"][UID] == 1
