"""What a run's own process answers without the database (app.services.agent_run_memory)."""
from datetime import datetime, timedelta, timezone

import pytest

from app.services import agent_quota, agent_run_memory as module
from app.services.agent_provider_limits import AgentRunInterrupted
from app.services.agent_run_memory import RunMemories, agent_run_memory
from app.services.agent_runs import AgentRunStore
from app.services.chat_store import ChatNotFound, TurnStatusConflict
from app.services.llm.provider_runtime import ProviderCancelled
from test_agent_delegation import assignment, make_loop
from test_agent_runs import AUTH, UID, api, priced, receipt, store  # noqa: F401 (fixtures)

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")
HELPER = "a" * 32


@pytest.fixture
def run(store):  # noqa: F811
    """A run of this process with one helper at work."""
    return Run(store)


class Run:
    def __init__(self, store):
        self.store, self.loop = store, make_loop(store)
        self.args = (UID, self.loop.chat_id, self.loop.turn_id)
        self.memory = agent_run_memory.open(*self.args, self.loop.run_token)
        self.claim("completion:0")
        self.publish(assignment=assignment("Verify"), status="working", duration_ms=0,
                     created_at=datetime.now(timezone.utc).isoformat())

    def claim(self, step):
        first = {"policy": self.loop.policy.snapshot()} if step == "completion:0" else {}
        return self.store.claim(*self.args, self.loop.model, step=step, run_token=self.loop.run_token,
                                reservation=(100, priced(100)), **first)

    def publish(self, event_id=None, **patch):
        return self.store.publish_agent(*self.args, run_token=self.loop.run_token, agent_id=HELPER, patch=patch, event_id=event_id)

    def line(self, text):
        return self.store.show_line(*self.args, run_token=self.loop.run_token, agent_id=HELPER, patch={"progress_text": text})

    def settle(self, step, status="succeeded"):
        return self.store.settle(*self.args, completion=receipt(), status=status, step=step, final=False)

    def finish(self):
        self.settle(f"agent:{HELPER}:0")
        self.publish(status="completed")
        self.settle("completion:0")
        assert self.store.finish_run(*self.args, completion=receipt(), status="succeeded", run_token=self.loop.run_token)
        agent_run_memory.close(self.memory)

    def root(self, **changes):
        """Another process writes the run's root."""
        self.store.db.apply_update(self.store.receipt_ref(*self.args), changes)

    @property
    def url(self):
        return f"/agent/chats/{self.loop.chat_id}/turns/{self.loop.turn_id}/agents"

    def reads(self, call):
        self.store.db.read_log.clear()
        result = call()
        return result, len(self.store.db.read_log)


def test_the_helper_entries_of_a_running_message_cost_no_read_and_match_the_stored_ones(api):  # noqa: F811
    client, store, _ = api  # noqa: F811
    run = Run(store)
    run.claim(f"agent:{HELPER}:0")
    answer, reads = run.reads(lambda: client.get(run.url, headers=AUTH))
    data = answer.json()
    assert answer.status_code == 200 and reads == 0
    assert data["status"] == "running" and data["agents"][0]["status"] == "working"
    assert "assignment" not in data["agents"][0] and "event_ids" not in data["agents"][0]
    assert data["token_budget"]["reserved"] > 0
    assert data["token_budget"].keys() == agent_quota.snapshot(store.db, UID).keys()
    run.settle(f"agent:{HELPER}:0")
    stored = store.delegation_view(*run.args)
    shown = store.live_view(*run.args)
    for view in (stored, shown):
        view["agents"][0].pop("duration_ms")
    assert shown == stored


def test_the_end_of_a_run_is_told_from_memory_and_after_a_restart_from_the_database(api, monkeypatch):  # noqa: F811
    client, store, _ = api  # noqa: F811
    run = Run(store)
    run.claim(f"agent:{HELPER}:0")
    run.finish()
    answer, reads = run.reads(lambda: client.get(run.url, headers=AUTH).json())
    assert reads == 0 and answer["status"] == "succeeded" and answer["agents"][0]["status"] == "completed"
    monkeypatch.setattr("app.services.agent_sessions.agent_run_memory", RunMemories())
    again, reads = run.reads(lambda: client.get(run.url, headers=AUTH).json())
    assert reads > 0 and again == answer


def test_a_run_whose_end_was_not_saved_is_told_by_the_database_alone(run):
    agent_run_memory.close(run.memory)
    assert run.store.live_view(*run.args) is None
    run.root(lease_until=datetime.now(timezone.utc) - timedelta(seconds=1))
    assert run.store.delegation_view(*run.args)["status"] == "cancelled"


def test_an_ended_run_is_forgotten_after_a_while():
    now = [0.0]
    runs = RunMemories(clock=lambda: now[0])
    memory = runs.open("u", "c", "t", "token")
    memory.saw({"run_status": "succeeded"})
    runs.close(memory)
    now[0] = module.ENDED_SECONDS - 1
    assert runs.of("u", "c", "t") is memory
    now[0] = module.ENDED_SECONDS
    assert runs.of("u", "c", "t") is None and not runs._runs


def test_only_the_owner_sees_a_run_and_nobody_once_its_chat_is_deleted(api):  # noqa: F811
    client, store, _ = api  # noqa: F811
    run = Run(store)
    assert store.live_view("somebody-else", *run.args[1:]) is None
    assert client.get(run.url, headers=AUTH).status_code == 200
    store.request_chat_deletion(UID, run.loop.chat_id)
    assert client.get(run.url, headers=AUTH).status_code == 404


def test_a_deleted_account_is_answered_from_memory_no_more(run):
    agent_run_memory.forget(UID)
    assert run.store.live_view(*run.args) is None


@pytest.mark.parametrize("gone", ["account", "chat", "stopped", "lease", "token"])
def test_what_guards_a_run_is_read_in_each_of_its_transactions(run, gone):
    """Another process changed it: this one hears of it from the database."""
    if gone == "account":
        from app.services import persistence_guard
        run.store.db.apply_set(persistence_guard.deletion_ref(run.store.db, UID), {"status": "pending"})
    elif gone == "chat":
        run.store.db.apply_update(run.store._chat_ref(UID, run.loop.chat_id), {"status": "deleting"})
    else:
        run.root(**{"stopped": {"cancel_requested": True}, "token": {"run_token": "another"},
                    "lease": {"lease_until": datetime.now(timezone.utc) - timedelta(seconds=1)}}[gone])
    before = len(run.store.db.write_log)
    for write in (lambda: run.claim(f"agent:{HELPER}:0"), lambda: run.publish(status="working")):
        with pytest.raises(Exception) as refused:
            write()
        assert not isinstance(refused.value, (AttributeError, KeyError, AssertionError))
    assert len(run.store.db.write_log) == before


def test_a_run_reads_back_nothing_it_wrote_itself(run):
    paths = {run.store.agent_ref(*run.args, HELPER).path, run.store.receipt_ref(*run.args, f"agent:{HELPER}:0").path}
    step = f"agent:{HELPER}:0"
    for write in (lambda: run.claim(step), lambda: run.publish(status="working"), lambda: run.settle(step)):
        _, reads = run.reads(write)
        assert reads <= 5 and not paths & set(run.store.db.read_log)
    assert run.claim(step) is False
    assert run.settle(step) is False


def test_a_step_that_left_the_root_is_still_claimed_only_once(run):
    step = f"agent:{HELPER}:0"
    run.claim(step)
    run.settle(step)
    root = run.store.receipt_ref(*run.args).get().to_dict()
    states = {key: state for key, state in root["step_states"].items() if key != step}
    run.root(step_states=states, compacted_steps=1)
    assert run.claim(step) is False


def test_a_live_line_is_shown_without_a_write_and_the_next_status_comes_after_it(run):
    writes = len(run.store.db.write_log)
    event, reads = run.reads(lambda: run.line("Reading the second source."))
    assert reads == 0 and len(run.store.db.write_log) == writes
    assert event["agent"]["progress_text"] == "Reading the second source." and "assignment" not in event["agent"]
    assert run.store.live_view(*run.args)["agents"][0]["progress_text"] == "Reading the second source."
    done = run.publish(status="completed")
    assert done["seq"] > event["seq"]
    assert run.store.receipt_ref(*run.args).get().to_dict()["event_seq"] == done["seq"]


def test_what_a_restart_writes_comes_after_every_line_a_page_saw(run, monkeypatch):
    for index in range(50):
        shown = run.line(f"Source {index}")
    monkeypatch.setattr("app.services.agent_sessions.agent_run_memory", RunMemories())
    run.root(lease_until=datetime.now(timezone.utc) - timedelta(seconds=1))
    [helper] = AgentRunStore(run.store.db).delegation_view(*run.args)["agents"]
    assert helper["status"] == "stopped" and helper["seq"] > shown["seq"]


def test_a_write_of_unknown_outcome_is_looked_up_before_it_is_repeated(run, monkeypatch):
    transaction, lost = run.store._transaction, []

    def commit_and_lose(operation):
        result = transaction(operation)
        if not lost:
            lost.append(result)
            raise RuntimeError("the answer to the commit was lost")
        return result
    monkeypatch.setattr(run.store, "_transaction", commit_and_lose)
    with pytest.raises(RuntimeError):
        run.publish(event_id="same", status="question")
    again = run.publish(event_id="same", status="question")
    assert again["seq"] == lost[0][0]["seq"]
    assert run.store.live_view(*run.args)["agents"][0]["status"] == "question"


def test_the_watcher_takes_a_fresh_transaction_for_its_look_and_reads_without_one(run, monkeypatch):
    check = lambda: run.store.check_delegation(*run.args, run.loop.run_token, within=10)  # noqa: E731
    root, reads = run.reads(check)
    assert reads == 0 and root["run_token"] == run.loop.run_token
    run.root(cancel_requested=True)
    run.memory._checked_at -= 10
    with pytest.raises(ProviderCancelled):
        check()


def test_the_lease_is_renewed_in_time_also_without_a_look_of_its_own(run):
    soon = datetime.now(timezone.utc) + timedelta(seconds=30)
    run.root(lease_until=soon, policy={**run.loop.policy.snapshot(), "account_budget_only": True})
    run.publish(status="working")
    root = run.store.check_delegation(*run.args, run.loop.run_token, within=10)
    assert root["lease_until"] > soon + timedelta(seconds=60)
    assert run.store.receipt_ref(*run.args).get().to_dict()["lease_until"] == root["lease_until"]
    run.root(lease_until=soon - timedelta(seconds=60))
    run.memory.saw({**root, "lease_until": soon}, checked=True)
    with pytest.raises(AgentRunInterrupted):
        run.store.check_delegation(*run.args, run.loop.run_token, within=10)


def test_the_allowance_beside_a_run_is_read_again_once_somebody_else_books(run):
    db = run.store.db
    shown, reads = run.reads(lambda: agent_quota.live_snapshot(db, UID))
    assert reads == 0 and shown["reserved"] == agent_quota.snapshot(db, UID)["reserved"] > 0
    ref = agent_quota.quota_ref(db, UID, agent_quota.period_key(agent_quota.agent_budget_config.get_config(db)))
    ledger = ref.get().to_dict()
    db.run_transaction(lambda tx: agent_quota.write_ledger(tx, db, ref, ledger, {**ledger, "reserved": 0}))
    assert agent_quota.live_snapshot(db, UID)["reserved"] == 0


def test_a_step_of_a_chat_or_run_that_is_gone_is_told_as_such(run):
    run.store.db.apply_update(run.store._chat_ref(UID, run.loop.chat_id), {"status": "deleting"})
    with pytest.raises(ChatNotFound):
        run.claim(f"agent:{HELPER}:0")
    run.store.db.apply_update(run.store._chat_ref(UID, run.loop.chat_id), {"status": "active"})
    run.root(run_status="cancelled")
    with pytest.raises(TurnStatusConflict):
        run.publish(status="completed")
