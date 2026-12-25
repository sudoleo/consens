"""A few seeds of agent_marathon.py: what must hold however long a response
works, and what it may cost."""
import json
import os
from datetime import datetime, timedelta, timezone

import pytest

from agent_marathon import DONE, SUMMARY, Marathon
from app.services import agent_compaction
from test_agent_long_runs import LongAgent, loop_after
from test_agent_runs import UID, store  # noqa: F401  (fixture)
from test_agent_vm import _admin_allowance, fake_vm  # noqa: F401  (fixtures)

STEPS = int(os.environ.get("AGENT_MARATHON_STEPS", "50"))


def seeds():
    first, _, last = os.environ.get("AGENT_MARATHON", "1-2").partition("-")
    return range(int(first), int(last or first) + 1)


@pytest.fixture(autouse=True)
def roomy_day(monkeypatch, tmp_path):
    from app.services import agent_budget_config
    monkeypatch.setitem(agent_budget_config.DEFAULT_TIER_LIMITS, "pro", 500_000_000)
    # The store for long entries of the work log, as in production.
    monkeypatch.setenv("UNIT_TEST_MODE", "1")
    monkeypatch.setenv("AGENT_FILES_LOCAL_DIR", str(tmp_path))


@pytest.mark.parametrize("seed", seeds())
def test_a_long_response(store, fake_vm, monkeypatch, seed):  # noqa: F811
    marathon = Marathon(seed, store, fake_vm, monkeypatch, steps=STEPS)
    turn = marathon.run()
    report = marathon.report()
    print("\n" + json.dumps(report))
    assert turn["status"] == "completed" and turn["assistant_response"].strip() == DONE.strip()
    # Every call has a result, every message of the user reached the agent.
    last = marathon.requests[-1][1]
    asked = [json.loads(text) for text in last]
    calls = [call["id"] for message in asked for call in message.get("tool_calls") or []]
    results = [message["tool_call_id"] for message in asked if message.get("role") == "tool"]
    assert calls == results
    # Whatever was cut or summarized on the way, the last step still has them
    # word for word, and knows its plan.
    seen = "".join(last)
    assert all(note["text"] in seen for note in marathon.notes)
    assert not marathon.plan or all(item["content"] in seen for item in marathon.plan)
    # The conversation only grows at its end, but where its old output is cut
    # or it is summarized: the provider serves the rest from its cache.
    cuts = sum(1 for entry, _ in marathon.loop.work_log.entries_after(0) if entry["name"] in {"compacted", "summarized"})
    assert report["prefix_breaks"] <= cuts
    assert report["context_kb"] < agent_compaction.COMPACT_ABOVE_CHARS * 3 / 1000
    assert report["turn_kb"] < 700 and report["receipt_kb"] < 256


@pytest.mark.parametrize("seed", seeds())
def test_a_long_response_whose_server_died_goes_on(store, fake_vm, monkeypatch, seed):  # noqa: F811
    died = STEPS * 3 // 4
    marathon = Marathon(seed, store, fake_vm, monkeypatch, steps=STEPS, dies_at=died)
    marathon.run()
    store.db.documents.clear()
    store.db.documents.update(marathon.left)
    chat, turn = marathon.loop.chat_id, marathon.loop.turn_id
    store.receipt_ref(UID, chat, turn).update({"lease_until": datetime.now(timezone.utc) - timedelta(seconds=1)})
    assert store.reap_delegation(UID, chat, turn)
    assert marathon.turn()["agent_failure"]["resumable"]
    follow = loop_after(store, LongAgent(), chat, "two", "Continue.")
    told = "".join(str(message["content"]) for message in follow.messages)
    # The commands right before it (what came before a summary is in the
    # summary), and every message of the user.
    recent = [command for step, command in marathon.commands if marathon.left_since < step < died][-3:]
    assert all(command in told for command in recent)
    assert not marathon.left_since or SUMMARY.strip() in told
    assert all(note["text"] in told for note in marathon.notes if int(note["id"][1:]) < died)
    assert len(told) < 80_000
    list(follow.run())
    assert store.get_turn(UID, chat, follow.turn_id)["status"] == "completed"
