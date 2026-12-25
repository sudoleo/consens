"""Regression for a completed run locking the next run after a browser reload."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import pytest
from google.api_core.exceptions import ServiceUnavailable

from app.services import agent_quota
from app.services.agent_costs import aggregate_usage
from app.services.llm.agent_client import AgentCompletion, measured_usage
from test_agent_runs import AUTH, UID, api, store, receipt, totals, priced  # noqa: F401  (fixtures)
from test_agent_delegation import make_loop


def test_refresh_migrates_terminal_unknown_holds_but_preserves_live_reservations(store):
    ref = agent_quota.quota_ref(store.db, UID, agent_quota.day_key() + agent_quota.LEDGER_UNIT)
    store.db.collection('users').document(UID).set({})
    ref.set({'used': 85329, 'unknown': 154521, 'reserved': 161923})
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(lambda _: agent_quota.snapshot(store.db, UID), range(6)))
    assert all(r['used'] == 85329 and r['reserved'] == 7402 and r['remaining'] == 157269 for r in results)
    saved = ref.get().to_dict()
    assert saved['unknown'] == saved['unknown_released'] == 154521
    assert saved['revision'] == 1
    agent_quota.snapshot(store.db, UID)
    assert ref.get().to_dict() == saved
    # A last request from the old deployment can still settle during rollout.
    ref.set({**saved, 'unknown': 154621, 'reserved': 7502})
    assert agent_quota.snapshot(store.db, UID)['reserved'] == 7402
    assert ref.get().to_dict()['unknown_released'] == 154621


def test_terminal_unknown_usage_releases_admission_without_inventing_zero_usage(store):
    loop = make_loop(store)
    args = (UID, loop.chat_id, loop.turn_id)
    store.claim(*args, loop.model, run_token=loop.run_token, policy=loop.policy.snapshot(), reservation=(500, priced(500)))
    store.settle(*args, completion=receipt(measured=False), status='failed', final=False)
    budget = agent_quota.snapshot(store.db, UID)
    assert budget['used'] == budget['reserved'] == 0
    # R07 bounded uncertainty: the reservation is released, but a bounded
    # estimate (never a measured zero, never the full hold) stays charged.
    assert budget['unknown'] == 500 and budget['estimated'] == 250
    assert budget['remaining'] == budget['limit'] - 250
    assert store.receipt_ref(*args).get().to_dict()['usage'] is None
    assert totals(store)['unmetered_calls'] == 1
    before = dict(budget)
    assert not store.settle(*args, completion=receipt(), status='succeeded', final=False)
    assert agent_quota.snapshot(store.db, UID)['revision'] == before['revision']


def test_reload_reaps_lost_lease_map_and_recovers_exact_saved_single_call_usage(store):
    loop = make_loop(store)
    args = (UID, loop.chat_id, loop.turn_id)
    store.claim(*args, loop.model, run_token=loop.run_token, policy=loop.policy.snapshot(), reservation=(100, priced(100)))
    store.settle(*args, completion=receipt(), status='succeeded', final=False)
    saved_usage = measured_usage({'prompt_tokens':155, 'completion_tokens':284, 'cost':.000460410}, loop.model)
    for aid, usage in [('a'*32, aggregate_usage([saved_usage])), ('b'*32, None)]:
        store.publish_agent(*args, run_token=loop.run_token, agent_id=aid,
            patch={'assignment':{'goal':'Verify'}, 'status':'working', 'kind':'comparison'})
        store.claim(*args, loop.model, run_token=loop.run_token, policy=loop.policy.snapshot(),
                    step=f'agent:{aid}:0', reservation=(3701, priced(3701)))
        store.publish_agent(*args, run_token=loop.run_token, agent_id=aid, patch={'status':'failed', 'usage':usage})
    ref = agent_quota.quota_ref(store.db, UID, agent_quota.day_key() + agent_quota.LEDGER_UNIT)
    # The calls counted so far stay in the ledger (agent_quota.count_claim).
    ref.set({'used':85329, 'unknown':154521, 'reserved':161923, 'agent_usage':ref.get().to_dict()['agent_usage']})
    root = store.receipt_ref(*args)
    store._transaction(lambda tx: tx.update(root, {'lease_until':datetime.now(timezone.utc)-timedelta(seconds=60)}))
    store.active_ref(UID).set({'leases':{}})
    original_totals = totals(store)
    budget = agent_quota.snapshot(store.db, UID)
    # The saved call cost $0.000460410, 401 micro-euros; the unmeasured step
    # held 3701 and keeps a bounded estimate of 1851.
    assert budget['used'] == 85329 + 401 and budget['reserved'] == 0 and budget['estimated'] == 1851
    assert budget['remaining'] == 250000 - 85730 - 1851
    assert budget['unknown'] == 158222
    assert totals(store)['input_tokens'] == original_totals['input_tokens'] + 155
    assert totals(store)['output_tokens'] == original_totals['output_tokens'] + 284
    assert totals(store)['unsettled_calls'] == 0
    assert root.get().to_dict()['run_status'] == 'cancelled'
    recovered = store.receipt_ref(*args, step=f"agent:{'a'*32}:0").get().to_dict()
    assert recovered['usage']['source'] == 'saved_agent'
    assert agent_quota.snapshot(store.db, UID)['revision'] == budget['revision']
    assert store.get_turn(*args)['status'] == 'failed'


def test_live_lease_is_never_reaped_by_a_budget_refresh(store):
    loop = make_loop(store)
    args = (UID, loop.chat_id, loop.turn_id)
    store.claim(*args, loop.model, run_token=loop.run_token, policy=loop.policy.snapshot(), reservation=(500, priced(500)))
    budget = agent_quota.snapshot(store.db, UID)
    assert budget['reserved'] == 500 and budget['unknown'] == 0
    assert store.receipt_ref(*args).get().to_dict()['run_status'] == 'running'


def test_renewal_committed_after_recovery_read_cannot_be_cancelled(store, monkeypatch):
    loop = make_loop(store)
    args = (UID, loop.chat_id, loop.turn_id)
    store.claim(*args, loop.model, run_token=loop.run_token, policy=loop.policy.snapshot(), reservation=(500, priced(500)))
    root = store.receipt_ref(*args)
    store._transaction(lambda tx: tx.update(root, {'lease_until':datetime.now(timezone.utc)-timedelta(seconds=1)}))
    original = store._agent_transaction
    def renewed_before_fence(uid, operation):
        store._transaction(lambda tx: tx.update(root, {'lease_until':datetime.now(timezone.utc)+timedelta(seconds=120)}))
        return original(uid, operation)
    monkeypatch.setattr(store, '_agent_transaction', renewed_before_fence)
    assert store.reap_delegation(*args)['run_status'] == 'running'
    assert not root.get().to_dict().get('cancel_requested')
    assert agent_quota.snapshot(store.db, UID)['reserved'] == 500


@pytest.mark.parametrize('case', ['incomplete', 'provisional', 'unmetered', 'aggregate', 'multiple_steps'])
def test_recovery_never_guesses_an_individual_receipt_from_ambiguous_saved_usage(store, case):
    loop = make_loop(store)
    args = (UID, loop.chat_id, loop.turn_id)
    store.claim(*args, loop.model, run_token=loop.run_token, policy=loop.policy.snapshot(), reservation=(100, priced(100)))
    store.settle(*args, completion=receipt(), status='succeeded', final=False)
    before = totals(store)
    aid = 'a' * 32
    usage = aggregate_usage([measured_usage({'prompt_tokens':155, 'completion_tokens':284}, loop.model)])
    if case == 'incomplete':
        usage['complete'] = False
    elif case == 'provisional':
        usage['provisional'] = True
    elif case == 'unmetered':
        usage['unmetered_calls'] = 1
    elif case == 'aggregate':
        usage['measured_calls'] = 2
    store.publish_agent(*args, run_token=loop.run_token, agent_id=aid,
        patch={'assignment':{'goal':'Verify'}, 'status':'working', 'kind':'comparison'})
    store.claim(*args, loop.model, run_token=loop.run_token, policy=loop.policy.snapshot(),
                step=f'agent:{aid}:0', reservation=(500, priced(500)))
    if case == 'multiple_steps':
        store.settle(*args, completion=receipt(), status='succeeded', step=f'agent:{aid}:0', final=False)
        before = totals(store)
        store.claim(*args, loop.model, run_token=loop.run_token, policy=loop.policy.snapshot(),
                    step=f'agent:{aid}:1', reservation=(500, priced(500)))
    store.publish_agent(*args, run_token=loop.run_token, agent_id=aid, patch={'status':'failed', 'usage':usage})
    root = store.receipt_ref(*args)
    store._transaction(lambda tx: tx.update(root, {'lease_until':datetime.now(timezone.utc)-timedelta(seconds=60)}))
    assert agent_quota.snapshot(store.db, UID)['reserved'] == 0
    assert totals(store)['input_tokens'] == before['input_tokens']
    assert totals(store)['output_tokens'] == before['output_tokens']
    missing_step = 1 if case == 'multiple_steps' else 0
    assert store.receipt_ref(*args, step=f'agent:{aid}:{missing_step}').get().to_dict()['usage'] is None


def test_deleted_chat_cannot_leave_an_expired_receipt_blocking_the_account(store):
    loop = make_loop(store)
    args = (UID, loop.chat_id, loop.turn_id)
    store.claim(*args, loop.model, run_token=loop.run_token, policy=loop.policy.snapshot(), reservation=(500, priced(500)))
    root = store.receipt_ref(*args)
    store.delete_chat(UID, loop.chat_id)
    store._transaction(lambda tx: tx.update(root, {'lease_until':datetime.now(timezone.utc)-timedelta(seconds=60)}))
    budget = agent_quota.snapshot(store.db, UID)
    # The hold is released; only the bounded estimate for the unproven call stays.
    assert budget['reserved'] == 0 and budget['remaining'] == 250000 - 250
    assert root.get().to_dict()['run_status'] == 'cancelled'
    assert not store._chat_ref(UID, loop.chat_id).get().exists


def test_unreported_reservation_cannot_leak_across_day_or_reset(store, monkeypatch):
    monkeypatch.setattr(agent_quota, 'day_key', lambda: '2026-09-19')
    old = agent_quota.quota_ref(store.db, UID, '2026-09-18')
    old.set({'used':100, 'reserved':500, 'unknown':500})
    store.db.collection('users').document(UID).set({})
    assert agent_quota.snapshot(store.db, UID)['remaining'] == 250000
    store.repair_quota_period(UID, '2026-09-18')
    assert old.get().to_dict()['reserved'] == 0 and old.get().to_dict()['used'] == 100
    assert agent_quota.snapshot(store.db, UID)['remaining'] == 250000


def test_the_first_step_settles_into_the_day_it_was_claimed_on(store, monkeypatch):
    """The run's root is completion:0's own receipt, written beside its
    calls. A reviewer's round claimed after midnight (or a reset) while
    completion:0 still runs must not write its ledger day there: completion:0
    would settle into the new day, take its reservation from the reviewer's
    there and leave its own in the old day."""
    loop = make_loop(store)
    args = (UID, loop.chat_id, loop.turn_id)
    policy = loop.policy.snapshot()
    monkeypatch.setattr(agent_quota, 'day_key', lambda: '2026-11-05')
    store.claim(*args, loop.model, run_token=loop.run_token, policy=policy, reservation=(500, priced(500)))
    monkeypatch.setattr(agent_quota, 'day_key', lambda: '2026-11-06')
    aid = 'a' * 32
    store.publish_agent(*args, run_token=loop.run_token, agent_id=aid,
                        patch={'assignment': {'goal': 'Review'}, 'status': 'working', 'kind': 'audit'})
    store.claim(*args, loop.model, run_token=loop.run_token, policy=policy, step=f'agent:{aid}:0',
                reservation=(300, priced(300)))
    store.settle(*args, completion=receipt(), status='succeeded', final=False)
    ledger = lambda day: agent_quota.quota_ref(store.db, UID, day + agent_quota.LEDGER_UNIT).get().to_dict()
    old, new = ledger('2026-11-05'), ledger('2026-11-06')
    assert old['reserved'] == 0 and old['used'] > 0
    assert new['reserved'] == 300 and not new.get('used')
    assert store.receipt_ref(*args).get().to_dict()['quota_day'] == '2026-11-05' + agent_quota.LEDGER_UNIT


# --- a run whose process died and that cannot be cleaned up as it should ---------------------

def dead_run(store):
    """A run with a reserved step whose lease ran out: (its loop, its root)."""
    loop = make_loop(store)
    args = (UID, loop.chat_id, loop.turn_id)
    store.claim(*args, loop.model, run_token=loop.run_token, policy=loop.policy.snapshot(), reservation=(500, priced(500)))
    root = store.receipt_ref(*args)
    store._transaction(lambda tx: tx.update(root, {'lease_until': datetime.now(timezone.utc) - timedelta(seconds=1)}))
    return loop, root


def unreadable(*args, **kwargs):
    raise ServiceUnavailable("short outage")


def ask(client, chat_id, request="next"):
    return client.post("/agent", headers=AUTH, json={"chat_id": chat_id, "question": "And now?", "client_request_id": request,
                                                     "bookmark_id": "bm1"})


def test_a_dead_run_ends_without_its_work_log(api, monkeypatch):
    client, store, _ = api
    loop, root = dead_run(store)
    monkeypatch.setattr(type(store), "read_work_log", unreadable)
    budget = agent_quota.snapshot(store.db, UID)
    assert root.get().to_dict()["run_status"] == "cancelled" and budget["reserved"] == 0 and budget["estimated"] == 250
    assert store.get_turn(UID, loop.chat_id, loop.turn_id)["status"] == "failed"
    assert "event: final" in ask(client, loop.chat_id).text


def test_a_dead_run_that_cannot_be_ended_blocks_nothing_and_keeps_its_reservation(api, monkeypatch):
    client, store, _ = api
    loop, root = dead_run(store)
    other = store.create_chat(UID, execution_mode="agent")["id"]
    reaped = type(store).reap_delegation
    looks = []

    def look(self, uid, chat_id, turn_id):
        looks.append(turn_id)
        unreadable()
    monkeypatch.setattr(type(store), "reap_delegation", look)
    budget = agent_quota.snapshot(store.db, UID)
    # Still running, with what it holds; the next look comes with the next read.
    assert budget["reserved"] == 500 and root.get().to_dict()["run_status"] == "running"
    agent_quota.snapshot(store.db, UID)
    assert looks == [loop.turn_id] * 2 and store.recover_allowance(UID) == 1
    assert "event: final" in ask(client, other).text
    assert agent_quota.snapshot(store.db, UID)["reserved"] == 500
    monkeypatch.setattr(type(store), "reap_delegation", reaped)
    assert agent_quota.snapshot(store.db, UID)["reserved"] == 0 and root.get().to_dict()["run_status"] == "cancelled"


def test_one_dead_run_that_cannot_be_ended_does_not_keep_the_others(store, monkeypatch):
    runs = [dead_run(store) for _ in range(2)]
    reaped = type(store).reap_delegation
    stuck = min(root.id for _, root in runs)
    [first] = [loop for loop, root in runs if root.id == stuck]

    def look(self, uid, chat_id, turn_id):
        return unreadable() if turn_id == first.turn_id else reaped(self, uid, chat_id, turn_id)
    monkeypatch.setattr(type(store), "reap_delegation", look)
    assert store.recover_allowance(UID) == 2
    assert sorted(root.get().to_dict()["run_status"] for _, root in runs) == ["cancelled", "running"]


def test_runs_that_cannot_be_listed_are_looked_for_again(store, monkeypatch):
    import test_chat_history
    original, looks = test_chat_history.FakeQuery.stream, []

    def stream(self):
        if any(getattr(item, "field_path", "") == "run_status" for item in self.filters):
            looks.append(1)
            unreadable()
        return original(self)
    monkeypatch.setattr(test_chat_history.FakeQuery, "stream", stream)
    agent_quota.snapshot(store.db, UID)
    agent_quota.snapshot(store.db, UID)
    assert len(looks) == 2


def test_a_programming_error_in_the_clean_up_is_reported(store, monkeypatch):
    from app.services import agent_runs
    dead_run(store)
    told = []
    monkeypatch.setattr(agent_runs, "report_server_exception", lambda exc, **where: told.append((type(exc), where["where"])))

    def broken(*args):
        raise NameError("gone")
    monkeypatch.setattr(type(store), "reap_delegation", broken)
    assert store.recover_allowance(UID) == 1 and told == [(NameError, "agent.recover_allowance")]
