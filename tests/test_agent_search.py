"""Model-independent search accounting and upstream backpressure regressions."""
from dataclasses import replace
from types import SimpleNamespace

import pytest

from app.api.routers import agent
from app.services import agent_loop
from app.services.agent_costs import RunCosts, provider_cost_nanos, search_cost_nanos, token_cost_nanos
from app.services.agent_policy import AgentPolicy
from app.services.agent_provider_limits import ProviderCooldowns, AgentProviderCooldown
from app.services.llm.agent_client import AgentCompletion, agent_models, measured_usage, resolve_agent_model
from app.services.llm.engines import _ProviderHTTPStatusError, _raise_provider_http_status
from test_agent_runs import api, store, AUTH, UID, receipt, totals, priced
from test_agent_loop import loop_for, packet, transport, usage


@pytest.mark.parametrize("model_id", [m.selection_id for m, _ in agent_models()])
def test_provider_total_wins_over_catalog_including_search_cache_and_reasoning(model_id):
    model = resolve_agent_model(model_id)
    raw = {"prompt_tokens": 1000, "completion_tokens": 100,
           "prompt_tokens_details": {"cached_tokens": 200, "cache_write_tokens": 300},
           "completion_tokens_details": {"reasoning_tokens": 80},
           "server_tool_use": {"web_search_requests": 2}, "cost": "0.012345678"}
    measured = measured_usage(raw, model, searches_enabled=True)
    assert measured["estimated_cost_nano_usd"] == 12_345_678
    assert measured["cost_source"] == "provider" and measured["complete"]
    assert measured["cache_write_tokens"] == 300
    # The provider total is independent of our catalog snapshot, even with
    # different providers, context tiers, tool charges and discounted tokens.
    expensive = replace(model, input_usd_per_million="100", output_usd_per_million="200")
    assert measured_usage(raw, expensive, searches_enabled=True) == measured


@pytest.mark.parametrize("raw,expected", [
    # OpenRouter's current shape (live 2026-10-10) and the earlier one.
    ({"server_tool_use_details": {"web_search_requests": 3, "tool_calls_requested": 3, "tool_calls_executed": 3}}, 3),
    ({"server_tool_use": {"web_search_requests": 2}}, 2),
    ({"server_tool_use_details": {"web_search_requests": 1}, "server_tool_use": {"web_search_requests": 4}}, 1),
    # Server tool calls also count web_fetch and failed attempts: not searches.
    ({"server_tool_use_details": {"tool_calls_requested": 3, "tool_calls_executed": 3}}, None),
    ({"server_tool_use_details": {"web_search_requests": "3"}}, None),
    ({}, None),
])
def test_search_count_is_read_from_both_usage_shapes(raw, expected):
    model = resolve_agent_model("claude-haiku-4-5")
    measured = measured_usage({"prompt_tokens": 100, "completion_tokens": 20, **raw}, model, searches_enabled=True)
    assert measured["web_search_requests"] == expected
    # Without a provider total, the catalog books every reported search.
    assert measured["cost_complete"] is (expected is not None)
    searches = (expected or 0) * search_cost_nanos(model)
    assert measured["estimated_cost_nano_usd"] == token_cost_nanos(model, 100, 20, 0) + searches


def test_comparison_answer_that_overruns_its_search_limit_completes(monkeypatch):
    """A paid, valid answer never breaks the run because the provider
    searched more often than asked (2026-10-10: Haiku 4.5 3x at limit 1)."""
    from app.services.agent_tools import search_tools
    from app.services.llm import agent_client
    model = resolve_agent_model("claude-haiku-4-5")
    metrics = []
    monkeypatch.setattr(agent_client, "record_metric", lambda *args, **kwargs: metrics.append((*args, kwargs)))
    requests, _, _ = transport(monkeypatch, [[
        packet({"content": "Answer with sources."}, finish="stop"),
        packet(usage={"prompt_tokens": 900, "completion_tokens": 50, "cost": .031,
                      "server_tool_use_details": {"web_search_requests": 3, "tool_calls_requested": 3,
                                                  "tool_calls_executed": 3}}),
    ]])
    completion = AgentCompletion()
    list(completion.stream(model=model, messages=[{"role": "user", "content": "Q"}], api_key="key",
                           tools=search_tools(model, 1), native_searches=1))
    assert requests[0]["max_tool_calls"] == 1
    assert completion.text == "Answer with sources." and completion.finish_reason == "stop"
    assert completion.usage["web_search_requests"] == 3
    assert completion.usage["estimated_cost_nano_usd"] == 31_000_000 and completion.usage["cost_source"] == "provider"
    # Counted once per answer and model: two searches beyond the limit.
    assert [metric for metric in metrics if metric[0] == "search_overrun"] == [
        ("search_overrun", "anthropic/claude-haiku-4.5", {"processed": 2})]


def test_a_search_without_citations_is_logged_with_the_chunk_shapes(monkeypatch, caplog):
    """GPT-6 Luna searched in every logged step since at least 2026-10-23 and
    kept no hit (2026-10-27): the log names the fields its chunks carried,
    never their values, so the hits can be found without a paid probe."""
    from app.services.agent_tools import search_tools
    from app.services.llm import agent_client
    model = resolve_agent_model("claude-haiku-4-5")
    metrics = []
    monkeypatch.setattr(agent_client, "record_metric", lambda *args, **kwargs: metrics.append((*args, kwargs)))
    chunk = packet({"content": "Answer.", "annotations": [{"type": "url_citation", "url": "https://a.example/x"}]},
                   finish="stop")
    chunk["citations"] = ["https://a.example/x"]
    transport(monkeypatch, [[chunk, packet(usage={"prompt_tokens": 900, "completion_tokens": 50, "cost": .01,
                                                  "server_tool_use_details": {"web_search_requests": 2}})]])
    completion = AgentCompletion()
    with caplog.at_level("WARNING"):
        list(completion.stream(model=model, messages=[{"role": "user", "content": "Q"}], api_key="key",
                               tools=search_tools(model, 2), native_searches=2))
    assert completion.text == "Answer." and completion.sources == []
    assert ("search_without_citations", "anthropic/claude-haiku-4.5", {"processed": 2}) in metrics
    [line] = [record.getMessage() for record in caplog.records if "without citations" in record.getMessage()]
    assert "searches=2" in line and "chunk.citations" in line and "delta.annotation:url_citation:type,url" in line
    assert "a.example" not in line

    # A publisher's own search hands its hits to the model only: a step that
    # cites nothing (it called a tool, or wrote a reviewer's JSON) and whose
    # chunks held nothing unread is counted, but no warning.
    metrics.clear()
    caplog.clear()
    transport(monkeypatch, [[packet({"content": "Answer."}, finish="stop"),
                             packet(usage={"prompt_tokens": 900, "completion_tokens": 50, "cost": .01,
                                           "server_tool_use_details": {"web_search_requests": 2}})]])
    completion = AgentCompletion()
    with caplog.at_level("INFO"):
        list(completion.stream(model=model, messages=[{"role": "user", "content": "Q"}], api_key="key",
                               tools=search_tools(model, 2), native_searches=2))
    assert ("search_without_citations", "anthropic/claude-haiku-4.5", {"processed": 2}) in metrics
    [quiet] = [record for record in caplog.records if "without citations" in record.getMessage()]
    assert quiet.levelname == "INFO" and quiet.getMessage().endswith("shapes=") and completion.search_hits == 0

    # A step whose hits arrived as URL citations says nothing.
    metrics.clear()
    transport(monkeypatch, [[packet({"content": "Answer.", "annotations": [
        {"type": "url_citation", "url_citation": {"url": "https://a.example/x", "title": "A"}}]}, finish="stop"),
        packet(usage={"prompt_tokens": 900, "completion_tokens": 50, "cost": .01,
                      "server_tool_use_details": {"web_search_requests": 1}})]])
    completion = AgentCompletion()
    list(completion.stream(model=model, messages=[{"role": "user", "content": "Q"}], api_key="key",
                           tools=search_tools(model, 2), native_searches=2))
    assert completion.sources and not [metric for metric in metrics if metric[0] == "search_without_citations"]


def test_every_searching_step_is_counted_with_the_pages_it_kept(monkeypatch, store):
    """A-M9: the share of searching steps without hits per model needs every
    searching step, not only those without: a metric for each and the number
    of pages it kept on its receipt."""
    from app.services.agent_tools import search_tools
    from app.services.llm import agent_client
    from test_agent_delegation import make_loop
    model = resolve_agent_model("claude-haiku-4-5")
    metrics = []
    monkeypatch.setattr(agent_client, "record_metric", lambda *args, **kwargs: metrics.append((*args, kwargs)))
    hits = []
    for annotations, searches in (([], 2), ([{"type": "url_citation", "url_citation": {"url": "https://a.example/x"}},
                                             {"type": "url_citation", "url_citation": {"url": "https://b.example/y"}}], 1)):
        transport(monkeypatch, [[packet({"content": "Answer.", "annotations": annotations}, finish="stop"),
                                 packet(usage={"prompt_tokens": 900, "completion_tokens": 50, "cost": .01,
                                               "server_tool_use_details": {"web_search_requests": searches}})]])
        completion = AgentCompletion()
        list(completion.stream(model=model, messages=[{"role": "user", "content": "Q"}], api_key="key",
                               tools=search_tools(model, 2), native_searches=2))
        hits.append(completion.search_hits)
    assert hits == [0, 2]
    assert [metric for metric in metrics if metric[0] == "search_step"] == [
        ("search_step", "anthropic/claude-haiku-4.5", {"processed": 2}),
        ("search_step", "anthropic/claude-haiku-4.5", {"processed": 1})]
    # A step without a search keeps nothing.
    transport(monkeypatch, [[packet({"content": "Answer."}, finish="stop"),
                             packet(usage={"prompt_tokens": 900, "completion_tokens": 50, "cost": .01})]])
    completion = AgentCompletion()
    list(completion.stream(model=model, messages=[{"role": "user", "content": "Q"}], api_key="key"))
    assert completion.search_hits is None
    # The receipt keeps it.
    loop = make_loop(store)
    args = (UID, loop.chat_id, loop.turn_id)
    store.claim(*args, loop.model, run_token=loop.run_token, policy=loop.policy.snapshot(), reservation=(500, priced(500)))
    value = receipt()
    value.search_hits = 0
    store.settle(*args, completion=value, status="succeeded", final=False)
    assert store.receipt_ref(*args).get().to_dict()["search_hits"] == 0


@pytest.mark.parametrize("value", [True, False, -1, "NaN", "Infinity", 1e100, "no", {}, None])
def test_invalid_provider_cost_never_becomes_a_known_zero(value):
    assert provider_cost_nanos(value) is None


def test_provider_zero_is_valid_and_cost_without_tokens_remains_partial():
    model = resolve_agent_model()
    assert measured_usage({"cost": 0}, model)["estimated_cost_nano_usd"] == 0
    result = measured_usage({"cost": .01}, model)
    assert result["input_tokens"] is None and not result["complete"]
    assert result["estimated_cost_nano_usd"] == 10_000_000
    assert measured_usage({"prompt_tokens": 12}, model) is None


@pytest.mark.real_prices
def test_catalog_fallback_accounts_for_cache_writes_once_and_is_labeled():
    result = measured_usage({"prompt_tokens": 1000, "completion_tokens": 100,
        "prompt_tokens_details": {"cached_tokens": 200, "cache_write_tokens": 300}}, resolve_agent_model("claude-haiku-4-5"))
    assert result["estimated_cost_nano_usd"] == 1_395_000  # 500 + 20 + 375 + 500 microdollars
    assert result["cost_source"] == "catalog"


@pytest.mark.real_prices
def test_default_prices_match_catalog_instead_of_stale_dataclass_defaults():
    from decimal import Decimal
    from app.services.llm import agent_client
    model = resolve_agent_model()
    pricing = agent_client._CATALOG["models"][model.model]["pricing"]
    assert Decimal(model.input_usd_per_million) == Decimal(pricing["prompt"]) * 1_000_000
    assert Decimal(model.output_usd_per_million) == Decimal(pricing["completion"]) * 1_000_000


def test_stream_merges_split_usage_and_records_actual_cost_idempotently(store, monkeypatch):
    transport(monkeypatch, [[
        packet({"content": "Answer"}, finish="stop", usage={"cost": .0123}),
        packet(usage={"prompt_tokens": 100, "completion_tokens": 20, "prompt_tokens_details": {"cached_tokens": 30}}),
        packet(usage={"prompt_tokens_details": {"cache_write_tokens": 40}}),
    ]])
    loop = loop_for(store)
    list(loop.run())
    result = loop.completion.usage
    assert result["complete"] and result["cost_source"] == "provider"
    assert result["cached_input_tokens"] == 30 and result["cache_write_tokens"] == 40
    assert result["web_search_requests"] is None
    assert totals(store)["provider_cost_nano_usd"] == 12_300_000
    assert totals(store)["estimated_cost_nano_usd"] == 12_300_000
    assert not store.settle(UID, loop.chat_id, loop.turn_id, completion=receipt(), status="succeeded")
    assert totals(store)["provider_cost_nano_usd"] == 12_300_000


def test_unknown_usage_does_not_release_a_reservation_with_known_cost_only():
    model = resolve_agent_model()
    costs = RunCosts(AgentPolicy())
    reserved = costs.reserve(model, [])
    costs.reconcile(reserved, measured_usage({"cost": .01}, model))
    assert costs.tokens == reserved[0]  # Unknown tokens keep their reservation.
    assert costs.cost == 10_000_000  # Known provider cost must not be underestimated.
    assert costs.total()["cost_complete"] is True
    assert costs.total()["input_tokens"] is None
    assert not costs.total()["complete"]


@pytest.mark.parametrize("header,expected", [("60", 60), ("0", 1), ("NaN", None), ("invalid", None), ("-5", None)])
def test_http_errors_preserve_only_retry_timing(header, expected):
    with pytest.raises(_ProviderHTTPStatusError) as caught:
        _raise_provider_http_status(SimpleNamespace(status_code=429, headers={"Retry-After": header}, text="private provider body"))
    assert caught.value.retry_after == expected
    assert "private" not in str(caught.value)


def test_cooldown_is_bounded_and_isolated_by_key_and_model():
    time = [100]
    gate = ProviderCooldowns(clock=lambda: time[0])
    model = resolve_agent_model()
    gate.record(model, "one", _ProviderHTTPStatusError(429, retry_after=60))
    with pytest.raises(AgentProviderCooldown) as caught:
        gate.check(model, "one")
    assert caught.value.retry_after == 60
    gate.check(model, "two")
    gate.check(resolve_agent_model("claude-haiku-4-5"), "one")
    time[0] += 60
    gate.check(model, "one")
    for i in range(300):
        gate.record(model, str(i), _ProviderHTTPStatusError(429))
    assert len(gate.entries) == 256


def test_a_google_chats_rate_limit_does_not_block_the_fastest_route():
    """A chat with Google data runs the model only on zero-retention
    endpoints; a 429 there must not lock every other
    chat out of the same model on its own, faster route."""
    from app.services.google_connections import restricted_model
    gate = ProviderCooldowns(clock=lambda: 100)
    model = resolve_agent_model()
    google = restricted_model(model)
    gate.record(google, "key", _ProviderHTTPStatusError(429, retry_after=60))
    gate.check(model, "key")
    with pytest.raises(AgentProviderCooldown):
        gate.check(google, "key")


def _busy_provider(monkeypatch, calls, *, refusals=99, status=429, retry_after=60):
    """The model's provider refuses the first ``refusals`` steps, then answers."""
    gate = ProviderCooldowns()
    monkeypatch.setattr(agent, "provider_cooldowns", gate)
    monkeypatch.setattr(agent_loop, "provider_cooldowns", gate)
    answers = AgentCompletion.stream

    def stream(self, **kwargs):
        if self.step_id.startswith("completion:") and len(calls) < refusals:
            calls.append(kwargs)
            raise _ProviderHTTPStatusError(status, **({"retry_after": retry_after} if status == 429 else {}))
        yield from answers(self, **kwargs)
    monkeypatch.setattr(AgentCompletion, "stream", stream)


def _turns(store, chat):
    return store.list_turn_details(UID, chat)["turns"]


@pytest.mark.parametrize("status,code", [(429, "provider_rate_limited"), (404, "provider_unavailable")])
def test_asking_again_after_a_failed_provider_leaves_one_question_in_the_chat(api, monkeypatch, status, code):
    """The question failed before anything came of it: asked again, it stands
    once in the chat, and the model does not read the failed one either."""
    client, store, calls = api
    _busy_provider(monkeypatch, calls, refusals=1, status=status, retry_after=1)
    chat = store.create_chat(UID, execution_mode="agent")["id"]
    payload = {"chat_id": chat, "question": "Hi", "client_request_id": "first", "bookmark_id": "entry"}
    first = client.post("/agent", headers=AUTH, json=payload)
    assert code in first.text
    [failed] = _turns(store, chat)
    assert failed["status"] == "failed" and failed["replaceable"] is True
    second = client.post("/agent", headers=AUTH, json={**payload, "client_request_id": "second",
        "model_id": "claude-haiku-4-5", "replaces": failed["id"]})
    assert "event: final" in second.text
    [answered] = _turns(store, chat)
    assert answered["status"] == "completed" and answered["id"] != failed["id"]
    asked = [message["content"] for message in calls[-1]["messages"] if message["role"] == "user"]
    assert len(asked) == 1 and asked[0].endswith("Hi")
    # The failed one is kept for the accounting, and its place in the count.
    assert store.get_turn(UID, chat, failed["id"])["status"] == "failed"
    assert store.get_chat(UID, chat)["turn_count"] == 2
    # The next message reads the chat as it stands, from the page read ahead.
    monkeypatch.setattr(store.__class__, "history_page", _counted_reads(store.__class__.history_page, reads := []))
    client.post("/agent", headers=AUTH, json={**payload, "question": "And now?", "client_request_id": "third"})
    assert len(reads) == 1 and len(_turns(store, chat)) == 2
    assert not any("did not finish" in str(message["content"]) for message in calls[-1]["messages"])


def _counted_reads(read, reads):
    def page(*args, **kwargs):
        reads.append(1)
        return read(*args, **kwargs)
    return page


def test_only_the_newest_message_that_came_to_nothing_gives_up_its_place(api):
    client, store, calls = api
    chat = store.create_chat(UID, execution_mode="agent")["id"]

    def ask(request, **fields):
        return client.post("/agent", headers=AUTH, json={"chat_id": chat, "question": "Hi", "client_request_id": request,
                                                         "bookmark_id": "entry", **fields})
    ask("one")
    [answered] = _turns(store, chat)
    ask("two", replaces=answered["id"])
    assert len(_turns(store, chat)) == 2
    # Failed, but with work or a part of its answer to go on from.
    # Or with something the user wrote into it while it waited for its provider.
    for kept in ({"agent_work_record": "[work]"}, {"assistant_response": "Half of it"}, {"agent_user_notes": ["In German."]}):
        newest = _turns(store, chat)[-1]
        store._turn_ref(UID, chat, newest["id"]).update({"status": "failed", "assistant_response": "", "consensus": "", **kept})
        before = len(_turns(store, chat))
        assert "replaceable" not in _turns(store, chat)[-1]
        ask(f"after-{before}", replaces=newest["id"])
        assert len(_turns(store, chat)) == before + 1
    # Empty by now, but the chat went on: another tab's click changes nothing.
    store._turn_ref(UID, chat, answered["id"]).update({"status": "failed", "assistant_response": "", "consensus": ""})
    before = len(_turns(store, chat))
    ask("late", replaces=answered["id"])
    assert len(_turns(store, chat)) == before + 1


def test_a_message_asked_again_waits_for_its_busy_provider(api, monkeypatch):
    """"Retry" within the provider's pause met the closed gate and failed at
    once, with the message back in the box. The user chose to ask this model
    again: the run waits the pause out."""
    client, store, calls = api
    _busy_provider(monkeypatch, calls, refusals=1, retry_after=20)
    waits = []
    monkeypatch.setattr(agent_loop_delegation().DelegationLoop, "_pause", lambda self, seconds: waits.append(seconds) or iter(()))
    chat = store.create_chat(UID, execution_mode="agent")["id"]
    payload = {"chat_id": chat, "question": "Hi", "client_request_id": "first", "bookmark_id": "entry"}
    client.post("/agent", headers=AUTH, json=payload)
    assert waits == []
    [failed] = _turns(store, chat)
    again = client.post("/agent", headers=AUTH, json={**payload, "client_request_id": "second", "replaces": failed["id"]})
    assert "event: final" in again.text and "Trying again in a moment" in again.text
    assert len(waits) == 1 and 0 < waits[0] <= 20


def test_going_on_waits_for_its_busy_provider_too(api, monkeypatch):
    """"Continue" is the same choice as "Retry": this model again."""
    client, store, calls = api
    _busy_provider(monkeypatch, calls, refusals=1, retry_after=20)
    waits = []
    monkeypatch.setattr(agent_loop_delegation().DelegationLoop, "_pause", lambda self, seconds: waits.append(seconds) or iter(()))
    chat = store.create_chat(UID, execution_mode="agent")["id"]
    payload = {"chat_id": chat, "question": "Hi", "client_request_id": "first", "bookmark_id": "entry"}
    client.post("/agent", headers=AUTH, json=payload)
    [failed] = _turns(store, chat)
    store._turn_ref(UID, chat, failed["id"]).update({"agent_work_record": "[work]"})
    again = client.post("/agent", headers=AUTH, json={**payload, "question": "Continue.", "client_request_id": "second",
                                                      "resume_turn_id": failed["id"]})
    assert "event: final" in again.text and len(waits) == 1
    # What the work was asked for stays above it.
    assert [turn["question"] for turn in _turns(store, chat)] == ["Hi", "Continue."]


def agent_loop_delegation():
    from app.services import agent_delegation
    return agent_delegation


@pytest.mark.parametrize("streamed", [False, True])
def test_rate_limit_blocks_immediate_resubmission_without_another_paid_claim(api, monkeypatch, streamed):
    client, store, calls = api
    gate = ProviderCooldowns()
    monkeypatch.setattr(agent, "provider_cooldowns", gate)
    monkeypatch.setattr(agent_loop, "provider_cooldowns", gate)
    from app.services.llm.engines import _ProviderResponseError
    def fail(self, **kwargs):
        calls.append(kwargs)
        if streamed:
            raise _ProviderResponseError({"code": 429, "message": "private content"})
        raise _ProviderHTTPStatusError(429, retry_after=60)
        yield  # generator contract
    monkeypatch.setattr(AgentCompletion, "stream", fail)
    chat = store.create_chat(UID, execution_mode="agent")["id"]
    payload = {"chat_id": chat, "question": "Hi", "client_request_id": "limited", "bookmark_id": "limited"}
    first = client.post("/agent", headers=AUTH, json=payload)
    assert "provider_rate_limited" in first.text and "private content" not in first.text
    second = client.post("/agent", headers=AUTH, json={**payload, "client_request_id": "new"})
    # Its question stands in the chat like the first one, with the same ways on.
    assert second.status_code == 200 and "provider_rate_limited" in second.text and "event: final" not in second.text
    assert len(calls) == totals(store)["calls"] == 1
    assert [turn["agent_failure"]["code"] for turn in _turns(store, chat)] == ["provider_rate_limited"] * 2
    assert not store.active_ref(UID).get().to_dict()["leases"]


def test_a_google_chat_waits_for_its_own_route_not_for_the_one_other_chats_take(api, monkeypatch):
    client, store, calls = api
    gate = ProviderCooldowns()
    monkeypatch.setattr(agent, "provider_cooldowns", gate)
    monkeypatch.setattr(agent_loop, "provider_cooldowns", gate)
    def fail(self, **kwargs):
        calls.append(kwargs)
        raise _ProviderHTTPStatusError(429, retry_after=60)
        yield  # generator contract
    monkeypatch.setattr(AgentCompletion, "stream", fail)
    plain = store.create_chat(UID, execution_mode="agent")["id"]
    client.post("/agent", headers=AUTH, json={"chat_id": plain, "question": "Hi", "client_request_id": "plain",
                                              "bookmark_id": "plain"})
    google = store.create_chat(UID, execution_mode="agent")["id"]
    store._chat_ref(UID, google).update({"google_data": True})
    payload = {"chat_id": google, "question": "Hi", "client_request_id": "google", "bookmark_id": "google",
               "google_data_consent": True}
    # The 429 of the plain chat's route says nothing about the zero-retention one.
    first = client.post("/agent", headers=AUTH, json=payload)
    assert first.status_code != 429 and "provider_rate_limited" in first.text
    # Its own 429 holds the next message back before a model call.
    second = client.post("/agent", headers=AUTH, json={**payload, "client_request_id": "again"})
    assert "provider_rate_limited" in second.text
    assert len(calls) == 2


def test_provider_404_has_an_actionable_message_and_releases_the_chat(api, monkeypatch):
    client, store, calls = api
    def fail(self, **kwargs):
        raise _ProviderHTTPStatusError(404)
        yield
    monkeypatch.setattr(AgentCompletion, "stream", fail)
    chat = store.create_chat(UID, execution_mode="agent")["id"]
    response = client.post("/agent", headers=AUTH, json={"chat_id": chat, "question": "Hi",
        "client_request_id": "missing", "bookmark_id": "missing", "model_id": "claude-haiku-4-5"})
    assert "provider_unavailable" in response.text and "Choose another model" in response.text
    assert not store.active_ref(UID).get().to_dict()["leases"]
