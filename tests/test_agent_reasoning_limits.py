"""Reasoning that outgrows its allowance, its live progress, and the turn clock.

Every step of the agent may write the answer (agent_answer_mode): it gets
reasoning headroom and the answer allowance, and one lighter retry when it
thinks through it, also the last step at a turn limit (_merged_wrap_up). A
cut tool call or a silent stop after thinking is an output limit, not a
provider error; thinking past the stored bound keeps the progress line alive;
waiting for every comparison model never eats the answer's time; a free 429
after paid comparisons is retried once. No real paid model calls.
"""
from dataclasses import replace
import json
import threading

import pytest

from app.services import agent_delegation
from app.services.agent_delegation import TURN_TIME_LIMIT, TURN_WRAP_UP_SECONDS
from app.core.observability import provider_diagnostic
from app.services.agent_provider_limits import (
    TURN_OUTPUT_LIMIT, ModelDeclined, ModelEmptyAnswer, ModelOutputLimit, ProviderCooldowns, agent_failure,
)
from app.services.llm.agent_client import (
    ANSWER_OUTPUT_CEILING, ANSWER_REASONING_HEADROOM, REASONING_STORAGE_CHARS, ROUTING_REASONING_HEADROOM,
    AgentCompletion, AgentModel, AgentStreamIncomplete, answer_output_limit, lighter_reasoning, measured_usage,
    reasoning_active, routing_output_limit,
)
from app.services.llm.engines import _ProviderHTTPStatusError
from test_agent_comparison import THREE, Script, Straggler, make_loop
from test_agent_loop import packet, transport
from test_agent_runs import UID, store  # noqa: F401  (fixture)
from test_agent_synthesis_context import _AnswerOverHttp
from test_agent_turn_limits import chat_loop, reviewed


SONNET = AgentModel(model="anthropic/claude-sonnet-5.5", reasoning_effort="max",
                    request_config={"reasoning": {"effort": "max", "exclude": False}})


def low(model):
    return replace(model, reasoning_effort="low",
                   request_config={**model.request_config, "reasoning": {"effort": "low", "exclude": False}})


def saved(store, loop):
    return store.get_turn(UID, loop.chat_id, loop.turn_id)


# --- Headroom only where the model really reasons -------------------------

def test_routing_steps_get_reasoning_headroom_and_models_without_reasoning_get_none():
    assert routing_output_limit(SONNET) == SONNET.max_output_tokens + ROUTING_REASONING_HEADROOM
    assert answer_output_limit(SONNET) == ANSWER_OUTPUT_CEILING + ANSWER_REASONING_HEADROOM
    # Kimi K2.6 switches reasoning off in the registry; Grok 4.20 "No
    # reasoning" only reasons on request: no doubled reservation or Stop charge.
    kimi = AgentModel(model="moonshotai/kimi-k2.6", request_config={"reasoning": {"enabled": False, "exclude": False}})
    grok = AgentModel(model="x-ai/grok-4.20", selection_id="grok-4.20-non-reasoning",
                      request_config={"reasoning": {"exclude": False}})
    off = replace(SONNET, model="openai/gpt-6-luna", request_config={"reasoning": {"effort": "none"}})
    for model in (kimi, grok, off):
        assert not reasoning_active(model)
        assert answer_output_limit(model) == ANSWER_OUTPUT_CEILING
        assert routing_output_limit(model) == model.max_output_tokens
    assert reasoning_active(replace(grok, request_config={"reasoning": {"effort": "high"}}))


def test_lighter_reasoning_is_never_heavier_than_the_current_level():
    luna = replace(SONNET, model="openai/gpt-6-luna", selection_id="gpt-6-luna")
    assert lighter_reasoning(replace(luna, request_config={"reasoning": {"effort": "max"}})).reasoning_effort == "low"
    # "low" comes first on purpose, but never as a step up from "minimal".
    assert lighter_reasoning(replace(luna, request_config={"reasoning": {"effort": "low"}})).reasoning_effort == "none"
    assert lighter_reasoning(replace(luna, request_config={"reasoning": {"effort": "none"}})) is None
    assert lighter_reasoning(low(SONNET)) is None


# --- The client names an output limit as such ----------------------------

def _stream(monkeypatch, packets, *, tools=None):
    transport(monkeypatch, [packets])
    value = AgentCompletion()
    value.tool_call_limit = 4
    events = []
    source = value.stream(model=SONNET, messages=[{"role": "user", "content": "Plan"}], api_key="test",
                          tools=tools, allow_tool_calls=bool(tools))
    try:
        for event in source:
            events.append(event)
    except Exception as exc:
        return value, events, exc
    return value, events, None


TOOL = [{"type": "function", "function": {"name": "compare_models", "parameters": {"type": "object"}}}]


def test_a_tool_call_cut_at_the_token_limit_is_an_output_limit_not_a_provider_error(monkeypatch):
    value, _, error = _stream(monkeypatch, [
        packet({"reasoning": "Phrasing the comparison carefully. "}),
        packet({"tool_calls": [{"index": 0, "id": "call_1", "type": "function",
                                "function": {"name": "compare_models", "arguments": '{"question": "Which'}}]}),
        packet({}, finish="length", usage={"prompt_tokens": 50, "completion_tokens": 16384})], tools=TOOL)
    assert isinstance(error, ModelOutputLimit) and value.output_limited
    assert agent_failure(error)["code"] == "output_limit"


@pytest.mark.parametrize("finish", ["stop", None])
def test_a_model_that_thought_and_stopped_without_writing_is_an_output_limit(monkeypatch, finish):
    value, _, error = _stream(monkeypatch, [
        packet({"reasoning": "Still weighing every option. "}),
        packet({}, finish=finish, usage={"prompt_tokens": 50, "completion_tokens": 900,
                                         "completion_tokens_details": {"reasoning_tokens": 900}})])
    assert isinstance(error, ModelOutputLimit) and value.output_limited
    # A stop is not the limit: its own type, so a comparison answer can retry.
    assert isinstance(error, ModelEmptyAnswer)
    assert agent_failure(error)["code"] == "empty_answer"


def test_an_empty_stop_without_any_reasoning_stays_a_provider_error(monkeypatch):
    stop = packet({}, finish="stop", usage={"prompt_tokens": 50, "completion_tokens": 0})
    stop["choices"][0]["native_finish_reason"] = "end_turn"
    value, _, error = _stream(monkeypatch, [stop])
    assert isinstance(error, AgentStreamIncomplete) and not value.output_limited
    assert agent_failure(error)["code"] == "provider_error"
    # The log says how the stream ended, in words a log may carry.
    assert error.safe_diagnostic == "finish=stop native=end-turn text=0 tool_parts=0 output_tokens=0"
    assert provider_diagnostic(error) == error.safe_diagnostic


def _declined(native=None, finish="stop", delta=None):
    stop = packet(delta or {}, finish=finish, usage={"prompt_tokens": 0, "completion_tokens": 0})
    if native:
        stop["choices"][0]["native_finish_reason"] = native
    return [stop]


@pytest.mark.parametrize("packets", [_declined("refusal"), _declined("SAFETY"), _declined(finish="content_filter"),
                                     _declined(delta={"refusal": "I can't help with that."})])
def test_a_safety_stop_without_a_word_is_declined_and_not_retried(monkeypatch, packets):
    # 2026-10-28: Claude on Vertex stopped every attempt of one chat at once
    # with 0 tokens; "try again" met the same filter each time.
    _, _, error = _stream(monkeypatch, packets)
    assert isinstance(error, ModelDeclined)
    failure = agent_failure(error)
    assert failure["code"] == "model_declined" and "Another chat model" in failure["error"]
    assert not agent_delegation._passing_failure(error)


def test_the_client_says_once_when_a_tool_call_begins(monkeypatch):
    # The loop moves text shown so far into the timeline then (_move_preamble).
    value, events, error = _stream(monkeypatch, [
        packet({"content": "Let me look that up first."}),
        packet({"tool_calls": [{"index": 0, "id": "call_1", "type": "function",
                                "function": {"name": "compare_models", "arguments": '{"question": '}}]}),
        packet({"tool_calls": [{"index": 0, "function": {"arguments": '"Which?"}'}}]}),
        packet({}, finish="tool_calls", usage={"prompt_tokens": 50, "completion_tokens": 30})], tools=TOOL)
    assert error is None and value.tool_calls
    starts = [i for i, e in enumerate(events) if e.get("kind") == "status" and e.get("id") == "tool_call"]
    deltas = [i for i, e in enumerate(events) if e.get("type") == "delta"]
    assert len(starts) == 1 and starts[0] > deltas[-1] and events[starts[0]]["status"] == "working"
    # The call is named as it begins, not once it is written: the live line
    # says the step from here on.
    assert events[starts[0]]["tool"] == "compare_models"


def _call_statuses(events):
    return [event.get("tool") for event in events if event.get("kind") == "status" and event.get("id") == "tool_call"]


def test_the_step_is_named_once_its_arguments_begin_and_only_a_tool_of_the_request(monkeypatch):
    # OpenAI's shape: the name alone, then the arguments in pieces. The name
    # is whole once they begin.
    def call(name, *arguments):
        return [packet({"tool_calls": [{"index": 0, "id": "call_1", "type": "function",
                                        "function": {"name": name, "arguments": ""}}]}),
                *[packet({"tool_calls": [{"index": 0, "function": {"arguments": part}}]}) for part in arguments],
                packet({}, finish="tool_calls", usage={"prompt_tokens": 50, "completion_tokens": 30})]
    value, events, error = _stream(monkeypatch, call("compare_models", '{"question": ', '"Which?"}'), tools=TOOL)
    assert error is None and value.tool_calls
    # Said when the call began (the preamble moves then), named one piece later, never again.
    assert _call_statuses(events) == [None, "compare_models"]
    # One entry in the step's activity, updated: a view that joins later reads the name too.
    assert [item.get("tool") for item in value.activity if item["id"] == "tool_call"] == ["compare_models"]
    # A name the request did not offer never reaches the page.
    _, events, _ = _stream(monkeypatch, call("__proto__", '{"question": "Which?"}'), tools=TOOL)
    assert _call_statuses(events) == [None]


def test_a_file_being_written_says_its_name_and_how_far_it_is_but_never_its_text(monkeypatch):
    clock = iter(range(1000))
    monkeypatch.setattr("app.services.llm.agent_client.time.monotonic", lambda: next(clock))
    pieces = ['{"path": "/home/spr', 'ite/game.html", "con', 'tent": "<html>\\n', '<p>C:\\\\new</p>\\n', '"}']
    write = [{"type": "function", "function": {"name": "vm_write_file", "parameters": {"type": "object"}}}]
    _, events, error = _stream(monkeypatch, [
        packet({"tool_calls": [{"index": 0, "id": "call_1", "type": "function", "function": {"name": "vm_write_file", "arguments": ""}}]}),
        *[packet({"tool_calls": [{"index": 0, "function": {"arguments": piece}}]}) for piece in pieces],
        packet({}, finish="tool_calls", usage={"prompt_tokens": 50, "completion_tokens": 30})], tools=write)
    assert error is None
    said = [{key: event[key] for key in ("tool", "path", "lines") if key in event} for event in events if event.get("id") == "tool_call"]
    named = {"tool": "vm_write_file", "path": "/home/sprite/game.html"}
    assert said == [{}, {"tool": "vm_write_file"}, named, {**named, "lines": 1}, {**named, "lines": 2}]


def test_a_name_sent_in_pieces_is_named_whole(monkeypatch):
    value, events, error = _stream(monkeypatch, [
        packet({"tool_calls": [{"index": 0, "id": "call_1", "type": "function", "function": {"name": "compare"}}]}),
        packet({"tool_calls": [{"index": 0, "function": {"name": "_models"}}]}),
        packet({"tool_calls": [{"index": 0, "function": {"arguments": '{"question": "Which?"}'}}]}),
        packet({}, finish="tool_calls", usage={"prompt_tokens": 50, "completion_tokens": 30})], tools=TOOL)
    assert error is None and value.tool_calls[0]["function"]["name"] == "compare_models"
    assert _call_statuses(events) == [None, "compare_models"]


def test_a_refusal_reason_after_a_written_answer_keeps_the_answer(monkeypatch):
    stop = packet({"content": "Here is what I can say."}, finish="stop",
                  usage={"prompt_tokens": 50, "completion_tokens": 9})
    stop["choices"][0]["native_finish_reason"] = "refusal"
    value, _, error = _stream(monkeypatch, [stop])
    assert error is None and value.text == "Here is what I can say."


def test_reasoning_past_the_stored_bound_still_streams_but_is_not_stored(monkeypatch):
    chunk = "Checking the next source against the claim. " * 50
    count = REASONING_STORAGE_CHARS // len(chunk) + 10
    value, events, error = _stream(monkeypatch, [
        *[packet({"reasoning": chunk}) for _ in range(count)],
        packet({"content": "Answer."}, finish="stop", usage={"prompt_tokens": 50, "completion_tokens": 20})])
    assert error is None and value.text == "Answer."
    reasoning = [e for e in events if e.get("kind") == "reasoning"]
    # Every delta reaches live progress ...
    assert sum(len(e["text"]) for e in reasoning) == count * len(chunk)
    assert any(e.get("transient") for e in reasoning)
    # ... but storage keeps its bound.
    stored = sum(len(item.get("text", "")) for item in value.activity if item["kind"] == "reasoning")
    assert stored == value.reasoning_chars == REASONING_STORAGE_CHARS and value.reasoning_truncated


def test_answer_step_thinking_excerpts_keep_updating_past_the_stored_bound(store, monkeypatch):
    """The step after the comparison thinks before it writes the answer."""
    monkeypatch.setattr(agent_delegation, "THINKING_UPDATE_SECONDS", 0)
    chunk = "Some filler about weighing evidence and costs carefully. " * 20
    late = REASONING_STORAGE_CHARS // len(chunk) + 5
    # A highlight is the last sentence of a finished paragraph: the number
    # closes each one, and the last one (late + 2) is never finished.
    packets = [packet({"reasoning": "\n\n" + chunk + f"Thought number {i} checks one more source. "}) for i in range(late + 3)]
    transport(monkeypatch, [[*packets, packet({"content": "The first option costs 100."}, finish="stop",
                                              usage={"prompt_tokens": 50, "completion_tokens": 20, "cost": .0001})]])
    script = Script()
    loop = make_loop(store, script)
    loop.factory = _AnswerOverHttp.factory(script)
    events = list(loop.run())
    thinking = [e for e in events if e.get("kind") == "progress" and e["id"].endswith("/thinking")]
    # The line does not freeze at 32,000 characters while the model keeps thinking.
    assert any(e["text"] == f"Thought number {late + 1} checks one more source." for e in thinking)
    assert saved(store, loop)["consensus"] == "The first option costs 100."


# --- Routing steps: one lighter retry instead of a failed turn ------------

class ThoughtOutRouting(Script):
    """The first routing request(s) reason through their allowance."""

    def __init__(self, *, failures=1, partial_tool=False, finish="length", **kwargs):
        super().__init__(**kwargs)
        self.finish = finish
        self.failures, self.partial_tool = failures, partial_tool
        self.routing = []

    def factory(self):
        base = type(super().factory())
        script = self

        class Completion(base):
            def stream(self, *, model, messages, **kwargs):
                if self.step_id.startswith("completion:") and kwargs["tools"]:
                    script.routing.append((self.step_id, model.reasoning_effort, model.max_output_tokens))
                    if len(script.routing) <= script.failures:
                        script.calls.append((self.step_id, model.model))
                        self.usage = measured_usage({"prompt_tokens": 50, "completion_tokens": model.max_output_tokens,
                                                     "cost": .001}, model)
                        self.finish_reason = script.finish
                        # The client marks this as an output limit and raises.
                        self.output_limited = True
                        raise ModelOutputLimit() if script.finish == "length" else ModelEmptyAnswer()
                    # Later routing steps answer like before, from their own index.
                    self.step_id = f"completion:{len(script.routing) - 1 - script.failures}"
                    try:
                        yield from super().stream(model=model, messages=messages, **kwargs)
                    finally:
                        self.step_id = script.routing[-1][0]
                    return
                yield from super().stream(model=model, messages=messages, **kwargs)
        return Completion


def _routing_loop(store, script, monkeypatch, lighter=low):
    monkeypatch.setattr(agent_delegation, "lighter_reasoning", lambda model: lighter(model) if lighter else None)
    loop = make_loop(store, script)
    loop.factory = script.factory()
    return loop


def test_thought_out_routing_step_is_retried_once_with_lighter_reasoning(store, monkeypatch):
    script = ThoughtOutRouting()
    loop = _routing_loop(store, script, monkeypatch)
    events = list(loop.run())
    turn = saved(store, loop)
    assert turn["status"] == "completed" and reviewed(turn["agent_review"], turn["consensus"])
    first, retry = script.routing[:2]
    # Every step may write the answer: reasoning headroom and the answer
    # allowance (a bounded run reserves it whole). The retry claims its own step.
    allowance = max(routing_output_limit(loop.model), answer_output_limit(loop.model))
    assert first == ("completion:0", loop.model.reasoning_effort, allowance)
    assert allowance >= routing_output_limit(loop.model) >= loop.model.max_output_tokens
    assert retry == ("completion:1", "low",
                     max(routing_output_limit(low(loop.model)), answer_output_limit(low(loop.model))))
    assert any(e.get("kind") == "progress" and e["id"] == "completion:1/retry" for e in events)
    # The thought-out step is paid and settled. The rest of the turn, also
    # the step that writes the answer, stays at the lighter level; the
    # chosen model itself is unchanged.
    assert turn["agent_usage"]["output_tokens"] >= first[2]
    assert [effort for _, effort, _ in script.routing[1:]] == ["low", "low"]
    assert loop.routing_lighter.reasoning_effort == "low"
    assert loop.model.reasoning_effort != "low"


def test_routing_without_a_lighter_level_ends_as_output_limit_with_advice(store, monkeypatch):
    script = ThoughtOutRouting()
    loop = _routing_loop(store, script, monkeypatch, lighter=None)
    with pytest.raises(ModelOutputLimit):
        list(loop.run())
    failure = saved(store, loop)["agent_failure"]
    assert failure == {"code": "output_limit", "error": TURN_OUTPUT_LIMIT}
    assert "lower reasoning level" in failure["error"]
    assert len(script.routing) == 1


def test_a_step_that_stops_without_a_word_runs_again_at_the_lightest_level_too(store, monkeypatch):
    """Chance, no limit: at "low", what Free runs at, it ended the turn."""
    script = ThoughtOutRouting(finish="stop")
    loop = _routing_loop(store, script, monkeypatch, lighter=None)
    events = list(loop.run())
    turn = saved(store, loop)
    assert turn["status"] == "completed" and reviewed(turn["agent_review"], turn["consensus"])
    assert script.routing[1][1:] == script.routing[0][1:]
    assert [e["text"] for e in events if e.get("id") == "completion:1/retry"] == [agent_delegation.PASSING_RETRY_TEXT]


def test_routing_that_thinks_out_twice_ends_as_output_limit_not_provider_error(store, monkeypatch):
    script = ThoughtOutRouting(failures=2)
    loop = _routing_loop(store, script, monkeypatch)
    with pytest.raises(ModelOutputLimit):
        list(loop.run())
    assert saved(store, loop)["agent_failure"]["code"] == "output_limit"
    assert [step for step, *_ in script.routing] == ["completion:0", "completion:1"]


# --- A thought-only last step at a turn limit -----------------------------

@pytest.mark.parametrize("lighter, finish", [(low, "length"), (None, "length"), (None, "stop")])
def test_a_thought_only_wrap_up_answer_is_written_again_with_lighter_reasoning(store, monkeypatch, lighter, finish):
    """At a turn limit one last step with tools listed but not callable
    writes the answer (_merged_wrap_up). Thinking through its allowance
    there gets the same single retry with lighter reasoning."""
    monkeypatch.setattr(agent_delegation, "lighter_reasoning", lambda model: lighter(model) if lighter else None)
    script = Script(compares=10)
    base = type(script.factory())
    wrap_up = []

    class ThoughtOutWrapUp(base):
        def stream(self, *, model, messages, **kwargs):
            if self.step_id.startswith("completion:") and kwargs.get("allow_tool_calls") is False:
                wrap_up.append((self.step_id, model.reasoning_effort, model.max_output_tokens))
                if len(wrap_up) == 1:
                    script.calls.append((self.step_id, model.model))
                    self.usage = measured_usage({"prompt_tokens": 50, "completion_tokens": model.max_output_tokens,
                                                 "cost": .001}, model)
                    self.finish_reason, self.output_limited = finish, True
                    raise ModelOutputLimit() if finish == "length" else ModelEmptyAnswer()
            yield from super().stream(model=model, messages=messages, **kwargs)

    loop = chat_loop(store, script)
    loop.factory = ThoughtOutWrapUp
    loop.policy = replace(loop.policy, turn_steps=1, turn_comparisons=10)
    if lighter is None and finish == "length":
        with pytest.raises(ModelOutputLimit):
            list(loop.run())
        assert saved(store, loop)["agent_failure"] == {"code": "output_limit", "error": TURN_OUTPUT_LIMIT, "resumable": True}
        # No answer, so nothing to review.
        assert len(wrap_up) == 1 and loop.comparison.versions == []
        return
    events = list(loop.run())
    turn = saved(store, loop)
    assert turn["status"] == "completed" and turn["consensus"] == "The first option costs 100."
    assert reviewed(turn["agent_review"], turn["consensus"])
    # The comparison, the thought-out last step, its retry at the lighter level.
    assert [step for step, *_ in wrap_up] == ["completion:1", "completion:2"]
    assert wrap_up[0][2] == answer_output_limit(loop.model) and wrap_up[1][1] == (
        "low" if lighter else loop.model.reasoning_effort)
    retry = [e for e in events if e.get("kind") == "progress" and e["id"] == "completion:2/retry"]
    assert retry and ("Writing the answer again" if lighter else "Trying this step once more") in retry[0]["text"]
    assert turn["agent_usage"]["output_tokens"] >= wrap_up[0][2]


# --- A free 429 after paid comparisons: one short retry -------------------

def _answer_with(monkeypatch, store, *failures, retry_seconds=0):
    monkeypatch.setattr(agent_delegation, "RATE_LIMIT_RETRY_SECONDS", retry_seconds)
    answer = "The first option costs 100."
    requests, _, _ = transport(monkeypatch, [*([failure] for failure in failures), [
        packet({"content": answer}, finish="stop", usage={"prompt_tokens": 50, "completion_tokens": 20, "cost": .0001})]])
    script = Script()
    loop = make_loop(store, script)
    loop.factory = _AnswerOverHttp.factory(script)
    loop.cooldowns = ProviderCooldowns()  # never the process-wide gate in tests
    return loop, requests, answer


def test_rate_limited_answer_step_is_retried_once_and_the_429_costs_nothing(store, monkeypatch):
    """The step after the comparison is refused with a free 429 and retried."""
    loop, requests, answer = _answer_with(monkeypatch, store, _ProviderHTTPStatusError(429, retry_after=1))
    monkeypatch.setattr(agent_delegation.DelegationLoop, "_pause", lambda self, seconds: iter(()))
    events = list(loop.run())
    turn = saved(store, loop)
    assert len(requests) == 2 and turn["status"] == "completed" and turn["consensus"] == answer
    assert reviewed(turn["agent_review"], answer)
    assert any(e.get("kind") == "progress" and e["id"].endswith("/rate_limit") for e in events)
    rejected = [usage for usage in loop.costs.usages if usage and usage.get("source") == "provider_rejection"]
    assert len(rejected) == 1 and rejected[0]["estimated_cost_nano_usd"] == 0


def test_a_turn_with_work_in_hand_waits_out_a_busy_provider(store, monkeypatch):
    """A 429 without Retry-After closes the model for 30 s for every run of
    the process. A turn that already holds work waits that long for its one
    further attempt (RATE_LIMIT_WAIT_MAX_SECONDS): it ended there before,
    whatever it had done."""
    waits = []
    monkeypatch.setattr(agent_delegation.DelegationLoop, "_pause", lambda self, seconds: waits.append(seconds) or iter(()))
    loop, requests, _ = _answer_with(monkeypatch, store, _ProviderHTTPStatusError(429, retry_after=30))
    list(loop.run())
    assert len(requests) == 2 and waits == [30]
    assert saved(store, loop)["status"] == "completed"


def test_a_provider_that_stays_busy_is_asked_again_until_the_wait_is_used_up(store, monkeypatch):
    """A 429 without Retry-After says nothing about when it ends, and one
    further attempt after three seconds meets the same limit. The turn keeps
    asking at growing pauses, RATE_LIMIT_WAIT_MAX_SECONDS in all, and shows
    one line for it."""
    waits = []
    monkeypatch.setattr(agent_delegation.DelegationLoop, "_pause", lambda self, seconds: waits.append(seconds) or iter(()))
    busy = [_ProviderHTTPStatusError(429) for _ in range(3)]
    loop, requests, answer = _answer_with(monkeypatch, store, *busy, retry_seconds=3)
    events = list(loop.run())
    assert len(requests) == 4 and waits == [3, 6, 18]
    turn = saved(store, loop)
    assert turn["status"] == "completed" and turn["consensus"] == answer
    assert len({e["id"] for e in events if e.get("kind") == "progress" and e["id"].endswith("/rate_limit")}) == 1


def test_a_provider_busy_for_the_whole_wait_ends_the_turn(store, monkeypatch):
    waits = []
    monkeypatch.setattr(agent_delegation.DelegationLoop, "_pause", lambda self, seconds: waits.append(seconds) or iter(()))
    busy = [_ProviderHTTPStatusError(429) for _ in range(9)]
    loop, requests, _ = _answer_with(monkeypatch, store, *busy, retry_seconds=3)
    with pytest.raises(_ProviderHTTPStatusError):
        list(loop.run())
    assert waits == [3, 6, 18, 33] and sum(waits) == agent_delegation.RATE_LIMIT_WAIT_MAX_SECONDS
    assert len(requests) == 5
    assert saved(store, loop)["agent_failure"]["code"] == "provider_rate_limited"


def test_a_provider_that_asks_for_longer_than_the_wait_ends_the_step(store, monkeypatch):
    wait = agent_delegation.RATE_LIMIT_WAIT_MAX_SECONDS + 1
    loop, requests, _ = _answer_with(monkeypatch, store, _ProviderHTTPStatusError(429, retry_after=wait))
    with pytest.raises(_ProviderHTTPStatusError):
        list(loop.run())
    assert len(requests) == 1
    assert saved(store, loop)["agent_failure"]["code"] == "provider_rate_limited"


def test_rate_limit_retry_respects_the_turn_deadline_and_stops(store):
    loop = chat_loop(store, Script())
    now = [loop.turn_started]
    loop.clock = lambda: now[0]
    assert loop._rate_limit_delay(None) == agent_delegation.RATE_LIMIT_RETRY_SECONDS
    assert loop._rate_limit_delay(4) == 4 and loop._rate_limit_delay(11) is None
    # With work in hand the turn waits longer for its one further attempt.
    loop.claimed = True
    assert loop._rate_limit_delay(11) == 11 and loop._rate_limit_delay(30) == 30
    assert loop._rate_limit_delay(agent_delegation.RATE_LIMIT_WAIT_MAX_SECONDS + 1) is None
    loop.claimed = False
    now[0] += loop.policy.turn_seconds + TURN_WRAP_UP_SECONDS - 30
    assert loop._rate_limit_delay(1) is None
    loop.cancellation.cancel()
    with pytest.raises(Exception):
        list(loop._pause(5))


# --- Waiting for every model leaves the answer its time ------------------

def test_answer_reserve_follows_the_reasoning_level_and_moves_the_soft_limit(store):
    loop = chat_loop(store, Script())
    loop.model = SONNET
    assert loop._answer_reserve() == agent_delegation.ANSWER_RESERVE_SECONDS["max"]
    hard = loop.policy.turn_seconds + TURN_WRAP_UP_SECONDS
    loop.turn_started = 0.0  # exact arithmetic (the monotonic clock loses bits)
    now = [hard - loop._answer_reserve() - 1]
    loop.clock = lambda: now[0]
    assert loop._turn_limit() is None and loop.answer_time_left() == 1
    now[0] += 1  # exactly on the reserve
    # A "max" answer would no longer fit before the hard stop.
    assert loop._turn_limit() == TURN_TIME_LIMIT
    loop.model = low(SONNET)
    assert loop._answer_reserve() < agent_delegation.ANSWER_RESERVE_SECONDS["max"]
    assert make_loop(store, Script()).answer_time_left() is None  # bounded runs


class AnswerContext(Straggler):
    """Records what the step that writes the answer sees."""

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.answer_context = self.answer_kwargs = None

    def factory(self):
        base = type(super().factory())
        script = self

        class Completion(base):
            def stream(self, *, model, messages, **kwargs):
                if self.step_id.startswith("completion:") and int(self.step_id.split(":")[-1]) >= script.compares:
                    script.answer_context = json.dumps(messages)
                    script.answer_kwargs = kwargs
                yield from super().stream(model=model, messages=messages, **kwargs)
        return Completion()


def test_waiting_for_every_model_stops_when_only_the_answer_time_is_left(store):
    script = AnswerContext(release_on_answer=False)
    loop = chat_loop(store, script, models=THREE)
    hard = loop.policy.turn_seconds + TURN_WRAP_UP_SECONDS
    # Once two answers of the comparison are in, the turn is just past the
    # answer's reserve (before the soft limit and well before the hard stop).
    # Without a check that needs two sides the wait ends at that time with
    # whatever is in.
    late = hard - loop._answer_reserve() + 1
    assert late < loop.policy.turn_seconds

    def answered():
        comparisons = loop.comparison.comparisons
        return bool(comparisons) and len(loop.comparison._raw.get(comparisons[-1]["id"], {})) >= 2
    loop.clock = lambda: loop.turn_started + (late if answered() else 0)
    # Without the deadline the straggler would only end the wait here, and
    # then show up in the comparison result the answer is written from.
    timer = threading.Timer(5, script.release.set)
    timer.start()
    try:
        list(loop.run())
    finally:
        timer.cancel()
        script.release.set()
    turn = saved(store, loop)
    comparison = turn["agent_review"]["comparisons"][0]
    assert turn["status"] == "completed" and reviewed(turn["agent_review"], turn["consensus"])
    assert sorted(comparison["synthesis_providers"]) == ["anthropic", "openai"]
    assert "second option is cheaper" not in script.answer_context
    # Only the answer's time is left: one last step writes it without tools.
    assert script.answer_kwargs["allow_tool_calls"] is False
    assert [m["failure"]["code"] for m in comparison["failed_models"]] == ["late_cutoff"]
