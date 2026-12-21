"""What all accounts spent, for the owner's iPhone widget: one counter beside
the day ledgers (agent_quota.write_ledger), exact by construction.

Every path that writes a day's ledger is driven here, Agent and Consensus
pipeline alike; after each, the counter over all time is what all ledgers
spent (agent_quota.spent_amount), a measurement below its estimate included.
"""
from datetime import datetime, timedelta, timezone

import pytest
from google.cloud.firestore_v1.transforms import Increment

from app.services import agent_budget_config, agent_quota, agent_usage_reconciliation as reconciliation
from app.services.agent_budget_config import NANO_USD_PER_MICRO_EUR as EUR
from app.services.agent_runs import AgentRunStore
from app.services.usage_repository import (
    FirestoreUsageRepository,
    RunKind,
    TokenAdmission,
    canonical_request_fingerprint,
)
from test_agent_delegation import make_loop
from test_agent_runs import UID, Database, priced, receipt

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")


class CountingDatabase(Database):
    """The chat fake, applying Firestore's Increment in a merge."""

    def apply_set(self, ref, data, merge=False):
        if merge:
            data = _incremented(self.documents.get(ref.path) or {}, data)
        super().apply_set(ref, data, merge=merge)


def _incremented(current, incoming):
    result = {}
    for key, value in incoming.items():
        before = current.get(key) if isinstance(current, dict) else None
        if isinstance(value, Increment):
            result[key] = (before or 0) + value.value
        elif isinstance(value, dict):
            result[key] = _incremented(before or {}, value)
        else:
            result[key] = value
    return result


def is_ledger(path):
    return len(path) == 4 and path[0] == "users" and path[2] == "chat_state" and path[3].startswith("agent_tokens_")


def is_counter(path):
    return len(path) == 2 and path[0] == agent_quota.SPEND_COLLECTION and path[1].startswith("spend-")


def spent(db):
    return sum(agent_quota.spent_amount(data) for path, data in db.documents.items() if is_ledger(path))


def counted(db):
    return sum(value for path, data in db.documents.items() if is_counter(path)
               for value in (data.get("hours") or {}).values())


@pytest.fixture
def db(monkeypatch):
    # Unit tests keep the counter off (_counts_spend); here it is the subject.
    monkeypatch.setattr(agent_quota, "_counts_spend", lambda: True)
    return CountingDatabase()


@pytest.fixture
def store(db):
    return AgentRunStore(db)


def agent_call(store, completion, *, status="succeeded", reservation=20_000):
    loop = make_loop(store)
    args = (UID, loop.chat_id, loop.turn_id)
    store.claim(*args, loop.model, run_token=loop.run_token, policy=loop.policy.snapshot(),
                reservation=(reservation, priced(reservation)))
    return loop, args, lambda: store.settle(*args, completion=completion, status=status)


def test_every_ledger_write_keeps_the_counter_at_what_all_ledgers_spent(store, db):
    def holds():
        assert counted(db) == spent(db)

    # Agent: a claim holds the call's cost and spends nothing yet.
    _loop, _args, settle = agent_call(store, receipt())
    holds()
    assert counted(db) == 0
    # Its settlement charges what it measured.
    settle()
    holds()
    assert counted(db) > 0

    # A call whose cost never came: an estimate, then the provider's lower
    # measurement replaces it and the counter goes down with the ledger.
    unknown = receipt(measured=False)
    unknown.generation_id = "gen-1"
    _loop, args, settle = agent_call(store, unknown, status="failed", reservation=500)
    settle()
    holds()
    before = counted(db)
    estimate = store.receipt_ref(*args).get().to_dict()["quota_estimate"]
    assert reconciliation.reconcile_pending(store.db, UID, fetch_usage=lambda _gid: 130)["measured"] == 1
    holds()
    assert counted(db) == before - estimate + 130 < before

    # An estimate that is never measured stays charged; closing it spends nothing.
    unknown = receipt(measured=False)
    unknown.generation_id = "gen-2"
    _loop, _args, settle = agent_call(store, unknown, status="failed", reservation=500)
    settle()
    for _ in range(reconciliation.MAX_ATTEMPTS):
        reconciliation.reconcile_pending(store.db, UID, fetch_usage=lambda _gid: None)
    holds()

    # A paid service call of a run (book_service): measured at once.
    loop, args, settle = agent_call(store, receipt())
    store.book_service(*args, run_token=loop.run_token, call="b" * 32, service="exa", operation="search",
                       usage={"requests": 1, "estimated_cost_nano_usd": 5_000 * EUR, "cost_source": "provider"})
    holds()
    settle()
    holds()

    # The repair of an older ledger moves holds only.
    period = agent_quota.period_key(agent_budget_config.get_config(db))
    agent_quota.quota_ref(db, "legacy", period).set({"unknown": 300, "reserved": 300})
    store.repair_quota_period("legacy", period)
    holds()

    # The Consensus pipeline: admission, booking, admission again after its
    # hold lapsed, a run released before work, and an operation authorized
    # with its admission in one step.
    repo = FirestoreUsageRepository(db, transaction_runner=db.run_transaction)
    now = datetime.now(timezone.utc)
    later = now + timedelta(seconds=agent_quota.PIPELINE_HOLD_SECONDS + 1)
    config = agent_budget_config.snapshot({})

    def admission(estimate):
        return TokenAdmission(tier="free", mode="consensus", limit=100_000, estimate=estimate, period=period,
                              config=config)
    repo.reserve("pipeline", "run", RunKind.REGULAR, admission(30_000), now=now)
    repo.consume("pipeline", "run", now=now)
    holds()
    repo.book_operation("pipeline", "run", "ask:openai", measured=60_000, estimated=1_000, now=now)
    holds()
    repo.book_operation("pipeline", "run", "consensus", measured=2_000, estimated=0, final=True, now=now)
    holds()
    repo.reserve("pipeline", "late", RunKind.REGULAR, admission(30_000), now=now)
    assert repo.consume("pipeline", "late", admission=admission(30_000), now=later).status.value == "consumed"
    holds()
    repo.reserve("pipeline", "dropped", RunKind.REGULAR, admission(1_000), now=now)
    repo.release("pipeline", "dropped")
    holds()
    repo.authorize_operation("pipeline", "direct", RunKind.REGULAR, admission(1_000), "ask:openai",
                             canonical_request_fingerprint({"model": "m"}),
                             request_fingerprint=canonical_request_fingerprint({"question": "q"}), now=later)
    holds()
    assert spent(db) > 63_000

    # The counter is written only beside a ledger, in its transaction.
    for paths in db.transaction_commits:
        assert sum(map(is_counter, paths)) <= sum(map(is_ledger, paths))


def test_a_failed_transaction_leaves_neither_the_ledger_nor_the_counter(store, db):
    _loop, args, settle = agent_call(store, receipt())
    ledger_before = {path: dict(data) for path, data in db.documents.items() if is_ledger(path)}
    # The settlement stages the ledger, then the counter; it fails there.
    db.fail_transaction_after_staged_writes = 2
    with pytest.raises(RuntimeError):
        settle()
    db.fail_transaction_after_staged_writes = None
    assert counted(db) == 0
    assert {path: data for path, data in db.documents.items() if is_ledger(path)} == ledger_before
    settle()
    assert counted(db) == spent(db) > 0


class Staged:
    """A transaction that keeps what it is given."""

    def __init__(self):
        self.writes = []

    def set(self, ref, data, merge=False):
        self.writes.append((ref.path, data, merge))


def test_the_counter_takes_the_change_in_the_hour_of_booking(db):
    ref = agent_quota.quota_ref(db, "someone", "2026-12-19_eur")
    tx = Staged()
    booked = datetime(2026, 12, 20, 23, 59, 59, tzinfo=timezone(timedelta(hours=1)))
    agent_quota.write_ledger(tx, db, ref, {"used": 100, "estimated": 50}, {"used": 180, "estimated": 0,
                                                                         "pipeline_estimated": 5}, now=booked)
    (ledger_path, ledger, _), (counter_path, counter, merge) = tx.writes
    assert ledger_path == ref.path and ledger["used"] == 180
    # The day and hour of the booking in UTC, not the ledger's period.
    assert counter_path == ("ops_metrics", "spend-2026-12-20") and merge is True
    assert counter["day"] == "2026-12-20" and set(counter["hours"]) == {"22"}
    assert counter["hours"]["22"].value == 35
    # A measurement below its estimate: a negative change.
    tx = Staged()
    agent_quota.write_ledger(tx, db, ref, {"estimated": 250}, {"used": 130}, now=booked)
    assert tx.writes[1][1]["hours"]["22"].value == -120
    # Holds, claims and releases spend nothing: the ledger alone.
    tx = Staged()
    agent_quota.write_ledger(tx, db, ref, {"used": 5, "reserved": 0}, {"used": 5, "reserved": 900}, now=booked)
    assert [path for path, _data, _merge in tx.writes] == [ref.path]


def test_test_and_mock_profiles_count_no_spending(monkeypatch):
    """They share the real Firestore locally; what they book is no spending."""
    for key in ("UNIT_TEST_MODE", "E2E_TEST_MODE", "MOCK_LLM"):
        monkeypatch.delenv(key, raising=False)
    assert agent_quota._counts_spend() is True
    for key in ("UNIT_TEST_MODE", "E2E_TEST_MODE", "MOCK_LLM"):
        monkeypatch.setenv(key, "1")
        assert agent_quota._counts_spend() is False
        monkeypatch.delenv(key)
    monkeypatch.setenv("UNIT_TEST_MODE", "1")
    tx = Staged()
    db = CountingDatabase()
    ref = agent_quota.quota_ref(db, "someone", "2026-12-21_eur")
    agent_quota.write_ledger(tx, db, ref, {}, {"used": 10})
    assert [path for path, _data, _merge in tx.writes] == [ref.path]
