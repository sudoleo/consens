"""Agent admission and accounting races against the isolated Firestore emulator."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import threading
import uuid

from google.cloud import firestore
import pytest

from app.core.e2e_profile import assert_safe_e2e_environment
from tests.e2e_worker import PROJECT_ID
from app.services.account_deletion import FirestoreAccountDeletion
from app.services.agent_runs import AgentRunStore
from app.services.agent_costs import aggregate_usage
from app.services.agent_policy import AgentPolicy
from app.services.agent_runtime import AgentCapacityExceeded
from app.services.llm.agent_client import AgentModel, AgentCompletion, measured_usage
from app.services.agent_delegation_config import defaults
from app.services.llm.provider_runtime import AnalysisBudgetExceeded
from app.services import agent_budget_config, agent_quota
from app.services.chat_store import ChatNotFound, TurnStatusConflict
from dataclasses import replace


# One micro-euro per token (1 EUR = 1.15 USD): the account counts money, and
# at this price the ledger arithmetic of these races stays in whole numbers,
# one per token.
FLAT = AgentModel(input_usd_per_million="1.15", output_usd_per_million="1.15",
                  cache_read_usd_per_million="1.15", cache_write_usd_per_million="1.15")


def unlocked(self, _uid, operation, done=None):
    result = self._transaction(operation)
    if done is not None:
        done(result)
    return result


def test_stop_and_first_admission_are_atomic_without_process_lock(monkeypatch):
    assert_safe_e2e_environment()
    db = firestore.Client(project=PROJECT_ID)
    uid = 'agent-stop-race-' + uuid.uuid4().hex
    store = AgentRunStore(db)
    model = FLAT
    # Exercise Firestore contention, as on two server processes. The normal
    # per-account Python lock would otherwise serialize these two operations.
    monkeypatch.setattr(AgentRunStore, '_agent_transaction', unlocked)
    try:
        for index in range(6):
            chat = store.create_chat(uid, execution_mode='agent')['id']
            turn = store.create_turn(uid, chat, question='Stop race', mode='Agent', deep_search=False,
                selected_models=[model.model], consensus_model=model.model,
                client_request_id=str(index), execution_mode='agent')['id']
            gate = threading.Barrier(2)
            def claim():
                gate.wait(timeout=5)
                try:
                    return AgentRunStore(db).claim(uid, chat, turn, model, run_token='producer',
                        policy=AgentPolicy.for_chat(defaults()).snapshot(), reservation=(1000, 1))
                except TurnStatusConflict:
                    return False
            def stop():
                gate.wait(timeout=5)
                AgentRunStore(db).stop_delegation(uid, chat, turn)
            with ThreadPoolExecutor(max_workers=2) as pool:
                admitted, stopped = pool.submit(claim), pool.submit(stop)
                started = admitted.result(timeout=15)
                stopped.result(timeout=15)
            root = store.receipt_ref(uid, chat, turn).get().to_dict()
            if started:
                assert root['cancel_requested'] is True
                value = AgentCompletion()
                value.record_unstarted(model)
                store.settle(uid, chat, turn, completion=value, status='cancelled', final=False)
                store.finish_run(uid, chat, turn, completion=value, status='cancelled', run_token='producer')
            else:
                assert root is None and store.get_turn(uid, chat, turn)['agent_failure']['code'] == 'cancelled'
            quota = agent_quota.snapshot(db, uid)
            assert quota['used'] == quota['reserved'] == quota['unknown'] == 0
    finally:
        FirestoreAccountDeletion(db)._delete_user_subcollections(uid)
        db.collection('users').document(uid).delete()
        db.close()


def test_first_messages_open_each_chat_once_in_firestore():
    # Three new chats at once on an account without a counter, each message
    # sent twice, as after a line that broke before the server's first word.
    assert_safe_e2e_environment()
    db = firestore.Client(project=PROJECT_ID)
    uid = 'agent-first-race-' + uuid.uuid4().hex
    store, gate = AgentRunStore(db), threading.Barrier(6)

    def begin(number, *, wait=True):
        if wait:
            gate.wait(timeout=5)
        return AgentRunStore(db).create_turn(uid, f'{number:032x}', question='Hello', mode='Agent', deep_search=False,
            selected_models=[FLAT.model], consensus_model=FLAT.model, client_request_id=f'r{number}',
            execution_mode='agent', agent_settings={}, sweep=False, read_back=False,
            first_chat={'title': 'Hello', 'mcp_servers': None, 'opening': f'{number:013d}-x'})
    try:
        with ThreadPoolExecutor(max_workers=6) as pool:
            turns = list(pool.map(begin, [1, 1, 2, 2, 3, 3]))
        assert len({turn['id'] for turn in turns}) == 3
        assert all(len(list(store._chat_ref(uid, f'{n:032x}').collection('turns').stream())) == 1 for n in (1, 2, 3))
        counter = store._chat_counter_ref(uid).get().to_dict()
        assert counter['active_count'] == 3 and len(counter['agent_openings']) == 3
        store.delete_chat(uid, f'{1:032x}')
        with pytest.raises(ChatNotFound):
            begin(1, wait=False)
        assert store._chat_counter_ref(uid).get().to_dict()['active_count'] == 2
    finally:
        store.delete_all_chats(uid)


def test_chat_admission_waits_across_runs_then_uses_released_allowance():
    from app.services.agent_delegation import DelegationLoop
    from app.services.agent_tools import ToolRegistry
    from app.services.llm.provider_runtime import ProviderCancellation
    assert_safe_e2e_environment()
    db = firestore.Client(project=PROJECT_ID)
    uid = 'agent-admission-wait-' + uuid.uuid4().hex
    store = AgentRunStore(db)
    entered, finish, waiting = threading.Event(), threading.Event(), threading.Event()
    calls, loops = [], []
    model = replace(FLAT, max_output_tokens=2048)
    class Completion(AgentCompletion):
        def stream(self, *, model, **kwargs):
            calls.append(model.max_output_tokens)
            if len(calls) == 1:
                entered.set()
                assert finish.wait(10)
            self.text, self.finish_reason = 'Verified answer.', 'stop'
            self.usage = measured_usage({'prompt_tokens': 100, 'completion_tokens': 50}, model)
            yield {'type': 'delta', 'text': self.text}
    try:
        for i in range(2):
            chat = store.create_chat(uid, execution_mode='agent')['id']
            turn = store.create_turn(uid, chat, question='Question', mode='Agent', deep_search=False,
                selected_models=[model.model], consensus_model=model.model, client_request_id=str(i), execution_mode='agent')['id']
            loop = DelegationLoop(store=store, uid=uid, chat_id=chat, turn_id=turn, model=model,
                messages=[{'role': 'system', 'content': 'Answer.'}, {'role': 'user', 'content': 'Question'}],
                api_key='test', cancellation=ProviderCancellation(), policy=AgentPolicy.for_chat(defaults()),
                delegation_config=defaults(), completion_factory=Completion)
            loop.registry = ToolRegistry()
            loop.messages[0]['content'] = 'Answer.'
            loops.append(loop)
        quota = agent_quota.quota_ref(db, uid, agent_quota.day_key() + agent_quota.LEDGER_UNIT)
        quota.set({'used': 246500})
        def run(loop):
            for event in loop.run():
                if event and event.get('status') == 'waiting':
                    waiting.set()
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(run, loops[0])
            assert entered.wait(10)
            second = pool.submit(run, loops[1])
            try:
                assert waiting.wait(10)
                # A step that may write the answer asks for the answer
                # allowance; near the daily limit it gets what remains, more
                # than the routing allowance, so the second run has to wait.
                assert len(calls) == 1 and calls[0] > 2048
            finally:
                finish.set()
            first.result(timeout=10)
            second.result(timeout=10)
        # Same messages, so the second gets exactly what the first released:
        # everything except its 150 measured tokens.
        assert calls == [calls[0], calls[0] - 150]
        assert quota.get().to_dict()['used'] == 246800
        assert quota.get().to_dict()['reserved'] == 0
        assert all(store.get_turn(uid, loop.chat_id, loop.turn_id)['status'] == 'completed' for loop in loops)
    finally:
        finish.set()
        FirestoreAccountDeletion(db)._delete_user_subcollections(uid)
        db.collection('users').document(uid).delete()
        db.close()


def test_parallel_legacy_hold_repair_preserves_measured_usage_and_live_reservations():
    assert_safe_e2e_environment()
    db = firestore.Client(project=PROJECT_ID)
    uid = 'agent-hold-repair-' + uuid.uuid4().hex
    try:
        db.collection('users').document(uid).set({})
        day = agent_quota.day_key()
        ref = agent_quota.quota_ref(db, uid, day)
        ref.set({'used':85329, 'reserved':161923, 'unknown':154521})
        barrier = threading.Barrier(6)
        def repair(_):
            barrier.wait(timeout=5)
            return AgentRunStore(db).repair_quota_period(uid, day)
        with ThreadPoolExecutor(max_workers=6) as pool:
            outcomes = list(pool.map(repair, range(6)))
        assert all(value['reserved'] == 7402 and value['used'] == 85329 for value in outcomes)
        assert ref.get().to_dict()['revision'] == 1
        assert ref.get().to_dict()['unknown_released'] == 154521
    finally:
        FirestoreAccountDeletion(db)._delete_user_subcollections(uid)
        db.collection('users').document(uid).delete()
        db.close()


def test_concurrent_budget_refresh_recovers_orphaned_receipt_and_saved_usage_once():
    assert_safe_e2e_environment()
    db = firestore.Client(project=PROJECT_ID)
    uid = 'agent-orphan-repair-' + uuid.uuid4().hex
    store, model = AgentRunStore(db), FLAT
    try:
        for index in range(25):
            db.collection('users').document(uid).collection('llm_calls').document(f'000-legacy-{index}').set({
                'run_status':'running', 'status':'succeeded', 'policy':{}})
        chat = store.create_chat(uid, execution_mode='agent')['id']
        turn = store.create_turn(uid, chat, question='Orphan recovery', mode='Agent', deep_search=False,
            selected_models=[model.model], consensus_model=model.model, client_request_id='orphan', execution_mode='agent')['id']
        args = (uid, chat, turn)
        config = defaults()
        config['enabled'] = True
        policy = AgentPolicy.from_config(config)
        store.claim(*args, model, run_token=uid, policy=policy.snapshot(), reservation=(20, 100))
        completion = AgentCompletion()
        completion.usage = measured_usage({'prompt_tokens':10, 'completion_tokens':5}, model)
        store.settle(*args, completion=completion, status='succeeded', final=False)
        aid = uuid.uuid4().hex
        store.publish_agent(*args, run_token=uid, agent_id=aid, patch={'status':'working', 'assignment':{'goal':'Check'}})
        store.claim(*args, model, run_token=uid, step=f'agent:{aid}:0', reservation=(500, 100))
        usage = aggregate_usage([measured_usage({'prompt_tokens':155, 'completion_tokens':284}, model)])
        store.publish_agent(*args, run_token=uid, agent_id=aid, patch={'status':'failed', 'usage':usage})
        root = store.receipt_ref(*args)
        root.update({'lease_until':datetime.now(timezone.utc)-timedelta(seconds=60)})
        store.active_ref(uid).set({'leases':{}})
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: agent_quota.snapshot(db, uid), range(2)))
        assert all(result['used'] == 454 and result['reserved'] == 0 for result in results)
        totals = agent_quota.usage_totals(db, uid)
        assert totals['measured_calls'] == 2 and totals['unsettled_calls'] == 0
        assert root.get().to_dict()['run_status'] == 'cancelled'
        assert store.receipt_ref(*args, step=f'agent:{aid}:0').get().to_dict()['usage']['source'] == 'saved_agent'
    finally:
        FirestoreAccountDeletion(db)._delete_user_subcollections(uid)
        db.collection('users').document(uid).delete()
        db.close()


def test_daily_token_admission_and_idempotent_settlement_in_firestore(monkeypatch):
    assert_safe_e2e_environment()
    monkeypatch.setitem(agent_budget_config.DEFAULT_TIER_LIMITS, "pro", 100)
    db = firestore.Client(project=PROJECT_ID)
    uid = "agent-token-race-" + uuid.uuid4().hex
    store, model = AgentRunStore(db), FLAT
    config = defaults()
    config["enabled"] = True
    policy = AgentPolicy.from_config(config)
    try:
        identities = []
        for i in range(2):
            chat = store.create_chat(uid, execution_mode="agent")["id"]
            turn = store.create_turn(uid, chat, question="Budget race", mode="Agent", deep_search=False,
                selected_models=[model.model], consensus_model=model.model, client_request_id=str(i), execution_mode="agent")["id"]
            identities.append((uid, chat, turn))
        def claim(args):
            try:
                return AgentRunStore(db).claim(*args, model, run_token=args[1], policy=policy.snapshot(), reservation=(60, 60 * 1_150))
            except AnalysisBudgetExceeded:
                return False
        with ThreadPoolExecutor(max_workers=2) as pool:
            admitted = list(pool.map(claim, identities))
        assert sum(admitted) == 1
        args = identities[admitted.index(True)]
        value = AgentCompletion()
        value.usage = measured_usage({"prompt_tokens": 10, "completion_tokens": 5,
            "prompt_tokens_details": {"cached_tokens": 5}, "completion_tokens_details": {"reasoning_tokens": 4}}, model)
        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sum(pool.map(lambda _: AgentRunStore(db).settle(*args, completion=value,
                status="cancelled", final=False), range(2))) == 1
        quota = agent_quota.quota_ref(db, uid, agent_quota.day_key() + agent_quota.LEDGER_UNIT).get().to_dict()
        # 15 tokens at one micro-euro each (FLAT), settled once.
        assert quota["used"] == 15 and quota["reserved"] == 0
        assert quota['revision'] == 2  # one admitted call, one settlement despite retries
        store.finish_run(*args, completion=value, status="cancelled", run_token=args[1])
        store.delete_chat(uid, args[1])
        assert agent_quota.quota_ref(db, uid, agent_quota.day_key() + agent_quota.LEDGER_UNIT).get().to_dict()["used"] == 15
    finally:
        FirestoreAccountDeletion(db)._delete_user_subcollections(uid)
        db.collection("users").document(uid).delete()
        db.close()


def test_delegation_budget_journal_and_receipts_are_atomic_in_firestore():
    assert_safe_e2e_environment()
    db = firestore.Client(project=PROJECT_ID)
    uid = "delegation-race-" + uuid.uuid4().hex
    store, model = AgentRunStore(db), FLAT
    try:
        chat = store.create_chat(uid, execution_mode="agent")["id"]
        turn = store.create_turn(uid, chat, question="Two workers", mode="Agent", deep_search=False,
            selected_models=[model.model], consensus_model=model.model, client_request_id="delegation", execution_mode="agent")["id"]
        config = defaults()
        config["enabled"] = True
        config["max_cost_nano_usd"] = 100
        policy = AgentPolicy.from_config(config)
        args = (uid, chat, turn)
        assert store.claim(*args, model, run_token=uid, policy=policy.snapshot(), reservation=(1, 10))
        completion = AgentCompletion()
        store.settle(*args, completion=completion, status="succeeded", final=False)
        ids = [uuid.uuid4().hex, uuid.uuid4().hex]
        def publish(aid):
            return AgentRunStore(db).publish_agent(*args, run_token=uid, agent_id=aid,
                patch={"assignment": {"goal": "Independent check"}, "status": "waiting"}, event_id=aid)
        with ThreadPoolExecutor(max_workers=2) as pool:
            events = list(pool.map(publish, ids))
        assert sorted(e["seq"] for e in events) == [1, 2]
        assert publish(ids[0]) in events
        def claim(aid):
            try:
                return AgentRunStore(db).claim(*args, model, step=f"agent:{aid}:0", run_token=uid, reservation=(1, 80))
            except AnalysisBudgetExceeded:
                return False
        with ThreadPoolExecutor(max_workers=2) as pool:
            admitted = list(pool.map(claim, ids))
        assert sum(admitted) == 1
        winner = ids[admitted.index(True)]
        completion.usage = measured_usage({"prompt_tokens": 1, "completion_tokens": 1, "cost": .00000005}, model)
        with ThreadPoolExecutor(max_workers=3) as pool:
            assert sum(pool.map(lambda _: AgentRunStore(db).settle(*args, completion=completion, status="succeeded",
                step=f"agent:{winner}:0", final=False), range(3))) == 1
        root = store.receipt_ref(*args).get().to_dict()
        assert root["reserved_cost"] == 60
        assert store.delegation_view(*args)["usage"]["estimated_cost_nano_usd"] == 50
        assert store.delegation_view(*args)["usage"]["cost_complete"] is False
        store.publish_agent(*args, run_token=uid, agent_id=winner,
            message={"sender": winner, "recipient": "orchestrator", "kind": "question", "text": "Which period?"})
        assert store.delegation_view(*args, agent_id=winner)["messages"][0]["text"] == "Which period?"
        store.finish_run(*args, completion=completion, status="succeeded", run_token=uid)
        assert agent_quota.usage_totals(db, uid)["calls"] == 2
        store.delete_chat(uid, chat)
        assert not list(store._turn_ref(*args).collection("agents").stream())
    finally:
        FirestoreAccountDeletion(db)._delete_user_subcollections(uid)
        db.collection("users").document(uid).delete()
        db.close()


def test_a_journal_batch_is_one_transaction_with_its_own_refusals_in_firestore(monkeypatch):
    """The run's journal saves several sessions in one transaction
    (publish_agents): one refused update leaves the others
    saved, a retried batch finds its first commit, and two batches racing
    without the process lock still number every event exactly once."""
    assert_safe_e2e_environment()
    db = firestore.Client(project=PROJECT_ID)
    uid = "journal-batch-" + uuid.uuid4().hex
    store, model = AgentRunStore(db), FLAT
    monkeypatch.setattr(AgentRunStore, '_agent_transaction', unlocked)
    try:
        chat = store.create_chat(uid, execution_mode="agent")["id"]
        turn = store.create_turn(uid, chat, question="Six answers", mode="Agent", deep_search=False,
            selected_models=[model.model], consensus_model=model.model, client_request_id="batch", execution_mode="agent")["id"]
        config = defaults()
        config["enabled"] = True
        args = (uid, chat, turn)
        assert store.claim(*args, model, run_token=uid, policy=AgentPolicy.from_config(config).snapshot(), reservation=(1, 10))
        ids = [uuid.uuid4().hex for _ in range(3)]
        task = {"assignment": {"goal": "Answer"}, "status": "waiting"}
        updates = [(ids[0], task, None, uuid.uuid4().hex),
                   (ids[1], {"status": "waiting"}, None, uuid.uuid4().hex),  # no assignment: refused alone
                   (ids[2], task, None, uuid.uuid4().hex),
                   (ids[0], {"status": "completed"}, {"sender": ids[0], "recipient": "orchestrator", "kind": "result",
                                                       "text": "Done."}, uuid.uuid4().hex)]
        first = store.publish_agents(*args, run_token=uid, updates=updates)
        assert isinstance(first[1], TurnStatusConflict)
        assert [first[i]["seq"] for i in (0, 2, 3)] == [1, 2, 3]
        # The second update of a session builds on its first in the same batch.
        assert first[3]["agent"]["status"] == "completed" and first[3]["agent"]["message_seq"] == 3
        saved = store.agent_ref(uid, chat, turn, ids[0]).get().to_dict()
        assert saved["assignment"] == {"goal": "Answer"} and saved["status"] == "completed"
        again = store.publish_agents(*args, run_token=uid, updates=updates)
        # A retried id returns the session as the first commit left it (its
        # event_ids): both updates of ids[0] report its end.
        assert [again[i] for i in (2, 3)] == [first[i] for i in (2, 3)]
        assert again[0] == {**first[3], "id": first[0]["id"]}
        root = store.receipt_ref(*args).get().to_dict()
        assert (root["event_seq"], root["agent_count"], root["message_count"]) == (3, 2, 1)
        view = store.delegation_view(*args)
        assert sorted(a["id"] for a in view["agents"]) == sorted([ids[0], ids[2]])
        assert store.delegation_view(*args, agent_id=ids[0])["messages"][0]["text"] == "Done."
        racers = [[(uuid.uuid4().hex, task, None, uuid.uuid4().hex) for _ in range(3)] for _ in range(2)]
        with ThreadPoolExecutor(max_workers=2) as pool:
            raced = list(pool.map(lambda batch: AgentRunStore(db).publish_agents(*args, run_token=uid, updates=batch),
                                  racers))
        assert sorted(event["seq"] for batch in raced for event in batch) == [4, 5, 6, 7, 8, 9]
        assert store.receipt_ref(*args).get().to_dict()["event_seq"] == 9
    finally:
        FirestoreAccountDeletion(db)._delete_user_subcollections(uid)
        db.collection("users").document(uid).delete()
        db.close()


def test_parallel_workers_share_admission_and_settle_each_receipt_once():
    assert_safe_e2e_environment()
    db = firestore.Client(project=PROJECT_ID)
    uid = "agent-race-" + uuid.uuid4().hex
    store = AgentRunStore(db)
    model = FLAT
    turns = []
    try:
        for i in range(6):
            chat = store.create_chat(uid, execution_mode="agent")
            turn = store.create_turn(uid, chat["id"], question=f"Question {i}", mode="Agent", deep_search=False,
                selected_models=[model.model], consensus_model=model.model,
                client_request_id=f"run-{i}", execution_mode="agent")
            turns.append((chat["id"], turn["id"]))
        gate = threading.Barrier(len(turns))

        def claim(item):
            gate.wait(timeout=5)
            try:
                return AgentRunStore(db).claim(uid, *item, model, run_token=uid, policy=AgentPolicy().snapshot())
            except AgentCapacityExceeded:
                return False

        with ThreadPoolExecutor(max_workers=len(turns)) as pool:
            admitted = list(pool.map(claim, turns))
        assert sum(admitted) == 2
        assert db.collection("users").document(uid).get().to_dict()["agent_usage"]["calls"] == 2
        winners = [item for item, allowed in zip(turns, admitted) if allowed]
        # A duplicate paid step remains a read-only result even at full capacity.
        with ThreadPoolExecutor(max_workers=4) as pool:
            assert not any(pool.map(lambda _: AgentRunStore(db).claim(uid, *winners[0], model), range(4)))
        completion = AgentCompletion()
        completion.text, completion.finish_reason = "Saved answer", "stop"
        completion.usage = measured_usage({"prompt_tokens": 100, "completion_tokens": 10,
            "prompt_tokens_details": {"cache_write_tokens": 40}, "cost": .0123}, model)

        def settle(_):
            return AgentRunStore(db).settle(uid, *winners[0], completion=completion, status="succeeded", final=False)

        with ThreadPoolExecutor(max_workers=4) as pool:
            assert sum(pool.map(settle, range(4))) == 1
        totals = db.collection("users").document(uid).get().to_dict()["agent_usage"]
        assert totals["measured_calls"] == 1 and totals["unsettled_calls"] == 1
        assert totals["estimated_cost_nano_usd"] == completion.usage["estimated_cost_nano_usd"]
        assert len(store.active_ref(uid).get().to_dict()["leases"]) == 2
        # A paid continuation keeps the SAME owner slot and has its own receipt.
        with ThreadPoolExecutor(max_workers=4) as pool:
            assert sum(pool.map(lambda _: AgentRunStore(db).claim(uid, *winners[0], model,
                step="completion:1", run_token=uid), range(4))) == 1
        with ThreadPoolExecutor(max_workers=4) as pool:
            assert sum(pool.map(lambda _: AgentRunStore(db).settle(uid, *winners[0], completion=completion,
                status="succeeded", step="completion:1", final=False), range(4))) == 1
        assert len(store.active_ref(uid).get().to_dict()["leases"]) == 2
        with ThreadPoolExecutor(max_workers=4) as pool:
            assert sum(pool.map(lambda _: AgentRunStore(db).finish_run(uid, *winners[0], completion=completion,
                status="succeeded", run_token=uid), range(4))) == 1
        totals = db.collection("users").document(uid).get().to_dict()["agent_usage"]
        assert totals["measured_calls"] == 2 and totals["unsettled_calls"] == 1
        assert totals["estimated_cost_nano_usd"] == 2 * completion.usage["estimated_cost_nano_usd"]
        assert totals["provider_cost_nano_usd"] == 24_600_000
        assert totals["cache_write_tokens"] == 80
        replacement = next(item for item, allowed in zip(turns, admitted) if not allowed)
        assert store.claim(uid, *replacement, model)
        # Chat deletion does not prevent the receipt from freeing its owner slot.
        store.delete_chat(uid, winners[1][0])
        assert store.settle(uid, *winners[1], completion=completion, status="cancelled")
        assert len(store.active_ref(uid).get().to_dict()["leases"]) == 1
        assert not store._chat_ref(uid, winners[1][0]).get().exists
    finally:
        FirestoreAccountDeletion(db)._delete_user_subcollections(uid)
        db.collection("users").document(uid).delete()
        db.close()
