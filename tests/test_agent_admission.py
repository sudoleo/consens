"""Budget-pressure regressions through real admission/receipts, without paid APIs."""
import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import threading

import pytest

from app.services import agent_quota
from app.services.agent_costs import input_bound
from app.services.agent_tokens import input_estimate
from app.services.agent_policy import AgentPolicy
from app.services.agent_tools import ToolRegistry
from app.services.llm.agent_client import AgentCompletion, measured_usage
from app.services.llm.provider_runtime import AnalysisBudget, AnalysisBudgetExceeded, ProviderCancelled
from test_agent_runs import UID, store, totals, priced
from test_agent_continuation import chat_loop
from test_agent_comparison import Script, make_loop


class Completion(AgentCompletion):
    def stream(self, *, model, **kwargs):
        self.text, self.finish_reason = "Available answer.", "stop"
        self.usage = measured_usage({"prompt_tokens": 120, "completion_tokens": 30}, model)
        yield {"type": "delta", "text": self.text}


def quota(store, remaining):
    ref = agent_quota.quota_ref(store.db, UID, agent_quota.day_key() + agent_quota.LEDGER_UNIT)
    # The calls counted so far stay (agent_quota.count_claim).
    counted = (ref.get().to_dict() or {}).get("agent_usage")
    ref.set({"used": 250000 - remaining, **({"agent_usage": counted} if counted else {})})
    return ref


def exhaust(generator):
    while True:
        try:
            next(generator)
        except StopIteration as done:
            return done.value


def root(loop):
    args = UID, loop.chat_id, loop.turn_id
    assert loop.store.claim(*args, loop.model, policy=loop.policy.snapshot(), run_token=loop.run_token, reservation=(1, priced(1)))
    value = AgentCompletion()
    value.usage = measured_usage({"prompt_tokens": 0, "completion_tokens": 0}, loop.model)
    loop.store.settle(*args, completion=value, status="succeeded", final=False)
    loop.claimed = True


def test_screenshot_sized_prompt_fits_20933_tokens_without_byte_reservation(store):
    observed = []
    class Capture(Completion):
        def stream(self, **kwargs):
            observed.append(kwargs)
            yield from super().stream(**kwargs)
    loop = chat_loop(store, Capture)
    loop.messages.append({"role": "user", "content": "Vergleiche die Ergebnisse und belege die Unsicherheit. " * 400})
    old = input_bound(loop.messages, loop.registry.schemas) + loop.model.max_output_tokens
    assert old > 26283
    ref = quota(store, 20933)
    list(loop.run())
    # With its search: a search holds nothing before it runs.
    assert len(observed) == 1 and observed[0]["native_searches"] == 1
    assert ref.get().to_dict()["reserved"] == 0
    assert ref.get().to_dict()["used"] == 250000 - 20933 + 150
    assert store.get_turn(UID, loop.chat_id, loop.turn_id)["status"] == "completed"


@pytest.mark.parametrize("text", ["Deutsche Umlaute: Größe und äußere Ähnlichkeit. ", "中文问题与回答。", "🚵🏽‍♀️⚡", "<|endoftext|>"])
def test_offline_counting_accepts_unicode_and_special_token_literals(text, monkeypatch):
    import socket
    monkeypatch.setattr(socket, "create_connection", lambda *a, **k: pytest.fail("Tokenizer must stay offline"))
    from app.services.agent_tokens import encoding
    encoding.cache_clear()
    messages = [{"role": "user", "content": text * 100}]
    count = input_estimate(messages)
    assert 256 < count < input_bound(messages) + 512
    assert input_estimate(messages, request_config={"response_format": {"schema": text * 500}}) > count


def test_small_remaining_budget_sets_provider_and_receipt_output_cap(store):
    observed = []
    class Capture(Completion):
        def stream(self, **kwargs):
            observed.append(kwargs["model"])
            yield from super().stream(**kwargs)
    loop = chat_loop(store, Capture)
    inputs = input_estimate(loop.messages, loop.registry.schemas, loop.model.request_config)
    ref = quota(store, inputs + 900)
    list(loop.run())
    assert len(observed) == 1 and 256 <= observed[0].max_output_tokens < 1000
    saved = store.receipt_ref(UID, loop.chat_id, loop.turn_id).get().to_dict()
    assert saved["model"]["max_output_tokens"] == observed[0].max_output_tokens
    assert saved["quota_reserved"] <= inputs + 900
    assert ref.get().to_dict()["reserved"] == 0
    assert totals(store)["calls"] == loop.costs.calls == 1


def test_the_agents_step_holds_its_routing_allowance_and_keeps_its_search(store):
    """The agent's own step holds what it sends and its routing allowance,
    once: neither its search rounds nor the answer it may write on top
    (RunCosts.estimate). Held for every round, one step of a Free account
    took 76 to 100 % of its day and never got its five rounds."""
    from app.services.agent_tools import search_tools
    from app.services.llm.agent_client import routing_output_limit
    observed = []
    class Capture(Completion):
        def stream(self, **kwargs):
            observed.append((kwargs["native_searches"], kwargs["model"].max_output_tokens))
            yield from super().stream(**kwargs)
    loop = chat_loop(store, Capture)
    routing = routing_output_limit(loop.model)
    tools = [*loop.registry.schemas, *search_tools(loop.model, 1)]
    inputs = input_estimate(loop.messages, tools, loop.model.request_config)
    # Room for the request and one routing allowance, with a little to spare.
    quota(store, inputs + routing + 300)
    list(loop.run())
    assert observed == [(1, routing)]
    saved = store.receipt_ref(UID, loop.chat_id, loop.turn_id).get().to_dict()
    assert inputs + routing <= saved["quota_reserved"] <= inputs + routing + 300


@pytest.mark.parametrize("cancel", [False, True])
def test_parallel_comparison_waits_for_receipt_instead_of_failing_or_shrinking(store, cancel):
    entered, finish, waiting = threading.Event(), threading.Event(), threading.Event()
    calls, caps = [], []
    class Slow(Completion):
        def stream(self, **kwargs):
            calls.append(self.step_id)
            caps.append(kwargs["model"].max_output_tokens)
            if len(calls) == 1:
                entered.set()
                assert finish.wait(5)
            yield from super().stream(**kwargs)
    loop = make_loop(store, Script())
    loop.policy = AgentPolicy.for_chat(loop.config)
    loop.costs.policy, loop.budget, loop.factory = loop.policy, AnalysisBudget(unlimited=True), Slow
    root(loop)
    model = next(iter(loop.comparison.models.values()))
    messages = [{"role": "system", "content": "Answer"}, {"role": "user", "content": "Which option?"}]
    bound = loop.costs.estimate(model, messages)[0]
    ref = quota(store, bound + 300)
    original = loop._state
    def state(worker, status, **patch):
        result = original(worker, status, **patch)
        if status == "waiting":
            waiting.set()
        return result
    loop._state = state
    slots = threading.BoundedSemaphore(2)
    def call():
        return loop.comparison.call(model, messages, title="Compare", comparison_id=None, slots=slots,
                                    cancellation=loop.cancellation, partial={})
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(call)
        assert entered.wait(5)
        second = pool.submit(call)
        try:
            assert waiting.wait(5)
            assert len(calls) == 1
            if cancel:
                loop.cancellation.cancel()
        finally:
            finish.set()
        if cancel:
            for future in (first, second):
                with pytest.raises(ProviderCancelled):
                    future.result(timeout=5)
        else:
            assert first.result(timeout=5).text == second.result(timeout=5).text
            assert caps == [model.max_output_tokens] * 2
    assert len(calls) == (1 if cancel else 2)
    assert ref.get().to_dict()["reserved"] == 0
    assert loop.costs.calls == totals(store)["calls"] - 1


def test_truly_exhausted_budget_does_not_dispatch_or_leak_local_reservation(store):
    loop = chat_loop(store, Completion)
    ref = quota(store, 100)
    with pytest.raises(agent_quota.AgentTokenBudgetExceeded):
        list(loop.run())
    assert loop.costs.calls == loop.costs.tokens == 0
    assert ref.get().to_dict() == {"used": 249900}


def test_output_limit_preserves_partial_answer_without_claiming_completion(store):
    class Truncated(Completion):
        def stream(self, **kwargs):
            yield from super().stream(**kwargs)
            self.finish_reason = "length"
    loop = chat_loop(store, Truncated)
    with pytest.raises(AnalysisBudgetExceeded, match="output token limit"):
        list(loop.run())
    saved = store.get_turn(UID, loop.chat_id, loop.turn_id)
    assert saved["status"] == "failed" and saved["consensus"] == "Available answer."
    assert agent_quota.snapshot(store.db, UID)["reserved"] == 0


def test_context_window_can_fit_reduced_output_without_losing_messages(store):
    loop = chat_loop(store, Completion)
    inputs = input_estimate(loop.messages)
    model = replace(loop.model, context_length=inputs + 600)
    value = exhaust(loop._step(model, loop.messages, "completion:0", ToolRegistry(), loop.cancellation, searches_enabled=False))
    assert value.text == "Available answer."
    saved = store.receipt_ref(UID, loop.chat_id, loop.turn_id).get().to_dict()
    assert saved["model"]["max_output_tokens"] == 600


def test_explicit_reasoning_budget_is_not_shrunk_below_provider_minimum(store):
    loop = chat_loop(store, Completion)
    model = replace(loop.model, request_config={"reasoning": {"max_tokens": 1024}})
    inputs = input_estimate(loop.messages)
    quota(store, inputs + 1100)
    with pytest.raises(agent_quota.AgentTokenBudgetExceeded):
        exhaust(loop._step(model, loop.messages, "completion:0", ToolRegistry(), loop.cancellation, searches_enabled=False))
    assert loop.costs.calls == 0


def test_the_code_prompt_is_the_agents_one_mode_and_disabled_workers_are_not_advertised(store):
    script = Script()
    loop = make_loop(store, script)
    system = loop.messages[0]["content"]
    # The agent's instructions are code-owned, one mode for every account;
    # a prompt without the app's facts gets them appended,
    # and the loop adds no second protocol and no worker catalog while
    # delegation is off.
    from app.services.prompt_defaults import AGENT_AUDIT_ANSWER_SECTION, AGENT_AUDIT_SYSTEM_PROMPT, DEFAULT_PROMPTS
    assert DEFAULT_PROMPTS["agent"] == AGENT_AUDIT_SYSTEM_PROMPT and "agent_audit" not in DEFAULT_PROMPTS
    assert system.startswith("Answer.\n\n" + AGENT_AUDIT_ANSWER_SECTION)
    assert "COMPARE OR ANSWER DIRECTLY" not in system and "check_text" not in system
    assert "orchestrator in consens.io Agent Beta" not in system and "judge_answer" not in system
    assert "Available worker models" not in system
    list(loop.run())
    assert script.prompts and all("An AI agent working for the user weighs your answer" in messages[0]["content"]
                                  for messages in script.prompts)


def test_a_reply_after_the_steps_own_search_stands_and_every_step_may_research(store):
    """The agent researches itself in every step, up to AGENT_SEARCH_ROUNDS
    for every account: a reply written from its own search is the answer,
    never sent back for a comparison."""
    from app.services.agent_audit import AGENT_SEARCH_ROUNDS
    script = Script()
    base = type(script.factory())
    root_calls = []
    class Researched(base):
        def stream(self, *, model, messages, **kwargs):
            root_calls.append(kwargs['native_searches'])
            self.text, self.finish_reason = 'Research findings.', 'stop'
            self.sources = [{'url': 'https://example.org/current', 'title': 'Current evidence'}]
            self.usage = measured_usage({'prompt_tokens': 100, 'completion_tokens': 20}, model)
            yield {'type': 'delta', 'text': self.text}
    from app.services import agent_budget_config
    # Five research rounds with the routing reasoning headroom need more than
    # the suite's 250,000 test micro-euros.
    agent_budget_config.store(store.db).save(expected_revision=0, updated_by="admin", tier_limits={"pro": 5_000_000})
    loop = make_loop(store, script)
    loop.policy = AgentPolicy.for_chat(loop.config)
    loop.costs.policy, loop.budget, loop.factory = loop.policy, AnalysisBudget(unlimited=True), Researched
    list(loop.run())
    saved = store.get_turn(UID, loop.chat_id, loop.turn_id)
    assert root_calls == [AGENT_SEARCH_ROUNDS]
    assert saved['status'] == 'completed' and saved['consensus'] == 'Research findings.'
    assert not any(m['role'] == 'user' and 'web-search phase' in m['content'] for m in loop.messages)
    assert agent_quota.snapshot(store.db, UID)['reserved'] == 0


def test_parallel_comparison_keeps_its_search_instead_of_waiting(store):
    from app.services.agent_tools import search_tools
    entered, finish, waiting = threading.Event(), threading.Event(), threading.Event()
    searches = []
    class Slow(Completion):
        def stream(self, **kwargs):
            searches.append(kwargs["native_searches"])
            if len(searches) == 1:
                entered.set()
                assert finish.wait(5)
            yield from super().stream(**kwargs)
    loop = make_loop(store, Script())
    loop.policy = AgentPolicy.for_chat(loop.config)
    loop.costs.policy, loop.budget, loop.factory = loop.policy, AnalysisBudget(unlimited=True), Slow
    root(loop)
    model = next(iter(loop.comparison.models.values()))
    searching = model
    messages = [{"role": "system", "content": "Answer"}, {"role": "user", "content": "Which option?"}]
    with_search = loop.costs.estimate(searching, messages, search_tools(searching, 1), native_searches=1)[0]
    without = loop.costs.estimate(model, messages)[0]
    # Room for one searching answer plus one without search, not for two searching.
    ref = quota(store, with_search + without + 300)
    original = loop._state
    def state(worker, status, **patch):
        if status == "waiting":
            waiting.set()
        return original(worker, status, **patch)
    loop._state = state
    slots = threading.BoundedSemaphore(2)
    def call():
        return loop.comparison.call(model, messages, title="Compare", comparison_id=None, slots=slots,
                                    cancellation=loop.cancellation, partial={})
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(call)
        assert entered.wait(5)
        second = pool.submit(call)
        try:
            # The sibling starts at once, with the same search, while the first
            # still runs: comparison answers do not reserve their search tokens.
            second.result(timeout=5)
            assert searches == [1, 1] and not waiting.is_set()
        finally:
            finish.set()
        first.result(timeout=5)
    assert ref.get().to_dict()["reserved"] == 0


def test_google_chat_tells_the_model_that_web_search_is_unavailable(store):
    from app.services.agent_delegation import GOOGLE_NO_SEARCH
    observed = []
    class Capture(Completion):
        def stream(self, **kwargs):
            observed.append(kwargs)
            yield from super().stream(**kwargs)
    loop = chat_loop(store, Capture)
    store._chat_ref(UID, loop.chat_id).update({"google_data": True})
    loop.google_data_consent = True
    # The first step goes by what the route read (google_data), not by
    # another read of the chat; a later one of a message with Google tools
    # reads it, after a Gmail import (_chat_google_data, only such a
    # message: without them no Google data can join).
    loop.google_data = True
    exhaust(loop._step(loop.model, loop.messages, "completion:0", ToolRegistry(), loop.cancellation, search_rounds=3))
    loop.google_data, loop.google_tools = False, True
    exhaust(loop._step(loop.model, loop.messages, "completion:1", ToolRegistry(), loop.cancellation, search_rounds=3))
    assert [call["native_searches"] for call in observed] == [0, 0]
    assert loop.google_data is True
    # Without Google tools the route's answer stands: no read of the chat.
    loop.google_data, loop.google_tools = False, False
    exhaust(loop._step(loop.model, loop.messages, "completion:2", ToolRegistry(), loop.cancellation, search_rounds=3))
    assert observed[-1]["native_searches"] == 3
    # After the newest message: the system prompt, and with it the prefix the
    # chat's steps have cached, stays as it was (with_step_note).
    assert observed[0]["messages"][-1] == {"role": "user", "content": GOOGLE_NO_SEARCH}
    assert observed[0]["messages"][:-1] == loop.messages
    # Only this request carries the note; the chat's own messages stay unchanged.
    assert all(GOOGLE_NO_SEARCH not in str(message["content"]) for message in loop.messages)


def test_a_search_that_does_not_fit_the_window_is_noted_after_the_newest_message(store):
    """Only a context window too small for it takes a step's search: never
    what is left of the day."""
    observed = []
    class Capture(Completion):
        def stream(self, **kwargs):
            observed.append(kwargs)
            yield from super().stream(**kwargs)
    loop = chat_loop(store, Capture)
    model = replace(loop.model, context_length=input_estimate(loop.messages) + 900)
    exhaust(loop._step(model, loop.messages, "completion:0", ToolRegistry(), loop.cancellation, search_rounds=1))
    assert observed[0]["native_searches"] == 0
    assert observed[0]["messages"][0] == loop.messages[0]
    assert observed[0]["messages"][-1]["role"] == "user"
    assert observed[0]["messages"][-1]["content"].startswith("Web search is unavailable for this step")


def test_a_nearly_spent_day_keeps_the_steps_search(store):
    observed = []
    class Capture(Completion):
        def stream(self, **kwargs):
            observed.append(kwargs)
            yield from super().stream(**kwargs)
    loop = chat_loop(store, Capture)
    inputs = input_estimate(loop.messages, loop.registry.schemas, loop.model.request_config)
    # Too little for the whole routing allowance: the output shrinks to what
    # is left, the search stays.
    quota(store, inputs + 2_000)
    list(loop.run())
    assert observed[0]["native_searches"] == 1
    assert not any("Web search is unavailable" in str(message["content"]) for message in observed[0]["messages"])
    assert 256 <= observed[0]["model"].max_output_tokens < 2_000


def test_in_the_days_last_cents_the_search_gives_way_before_the_step_is_refused(store, monkeypatch):
    """A search holds only its fees. Where not even the smallest answer fits
    beside them, the step runs without the search instead of ending the day
    on an allowance that still pays for an answer."""
    from app.services import agent_budget_config, agent_costs
    from app.services.agent_tools import search_tools
    # A search fee of 500 micro-euros (the suite's flat price makes it one).
    monkeypatch.setattr(agent_costs, "search_cost_nanos", lambda model: agent_budget_config.nano_usd(500))
    observed = []
    class Capture(Completion):
        def stream(self, **kwargs):
            observed.append(kwargs)
            yield from super().stream(**kwargs)
    loop = chat_loop(store, Capture)
    searching = [*loop.registry.schemas, *search_tools(loop.model, 1)]
    inputs = input_estimate(loop.messages, searching, loop.model.request_config)
    # The smallest answer fits, but not beside the search's fee.
    quota(store, inputs + 256 + 400)
    list(loop.run())
    assert store.get_turn(UID, loop.chat_id, loop.turn_id)["status"] == "completed"
    assert observed[0]["native_searches"] == 0
    assert observed[0]["messages"][-1]["content"].startswith("Web search is unavailable for this step")


@pytest.mark.parametrize("answer", ["lost", "retried"])
def test_a_claim_that_landed_while_its_answer_was_lost_goes_on_as_claimed(store, monkeypatch, answer):
    """The claim's commit can land while the client sees a Firestore error
    (an ambiguous commit), or the SDK's retry then finds the receipt it had
    just written. Unsettled, the turn would stay pending until the reaper,
    which charges half the reservation for a call that was never sent. A
    claim found under this run is taken as claimed."""
    from google.api_core.exceptions import DeadlineExceeded
    streamed = []

    class Counted(Completion):
        def stream(self, **kwargs):
            streamed.append(self.step_id)
            yield from super().stream(**kwargs)
    loop = chat_loop(store, Counted)
    claim = type(store).claim

    def landed(self, *args, **kwargs):
        claim(self, *args, **kwargs)
        if answer == "retried":
            return claim(self, *args, **kwargs)
        raise DeadlineExceeded("The commit's answer was lost.")
    monkeypatch.setattr(type(store), "claim", landed)
    list(loop.run())
    assert streamed == ["completion:0"]
    assert store.get_turn(UID, loop.chat_id, loop.turn_id)["status"] == "completed"
    ledger = agent_quota.snapshot(store.db, UID)
    assert ledger["reserved"] == 0 and ledger["estimated"] == 0 and ledger["used"] > 0


def test_a_claim_that_did_not_land_still_fails_the_step(store, monkeypatch):
    from google.api_core.exceptions import DeadlineExceeded
    loop = chat_loop(store, Completion)

    def refused(self, *args, **kwargs):
        raise DeadlineExceeded("Firestore did not answer.")
    monkeypatch.setattr(type(store), "claim", refused)
    with pytest.raises(DeadlineExceeded):
        list(loop.run())
    assert store.get_turn(UID, loop.chat_id, loop.turn_id)["status"] == "failed"


def test_unchanged_messages_are_counted_once_and_only_as_hashes(monkeypatch):
    """Every step and every reviewer counts the whole conversation again."""
    from app.services import agent_tokens
    monkeypatch.setattr(agent_tokens, "_counts", type(agent_tokens._counts)())
    real, counted = agent_tokens.encoding(), []

    class Counting:
        def encode_ordinary(self, text):
            counted.append(len(text))
            return real.encode_ordinary(text)

    monkeypatch.setattr(agent_tokens, "encoding", Counting)
    messages = [{"role": "user", "content": f"Private question {number}. " * 40} for number in range(30)]
    first = input_estimate(messages)
    counted.clear()
    assert input_estimate(messages) == first
    grown = input_estimate([*messages, {"role": "user", "content": "One more private thing. " * 40}])
    assert grown > first
    # Only the new message, and the texts too short to keep.
    assert [size for size in counted if size >= agent_tokens._COUNT_AT_ONCE] == [counted[-3]]
    assert all(type(key) is bytes and len(key) == 16 and type(count) is int
               for key, count in agent_tokens._counts.items())
    # No lower than the conversation counted as one text, and close to it.
    whole = len(real.encode_ordinary(json.dumps([messages, (), None], ensure_ascii=False, separators=(",", ":"))))
    assert (whole * 5 + 3) // 4 <= first - 256 - 16 * len(messages) <= whole * 1.25 * 1.03
