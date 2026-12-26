"""Half a character (a lone surrogate) has no UTF-8, so Firestore refuses it.
One in a model's text or in what it wrote as JSON once cost the whole answer."""
import json

import pytest

from app.services.llm import agent_client, streaming
from test_agent_runs import AUTH, UID, api, store  # noqa: F401  (fixtures)
from test_agent_vm import Agent, fake_vm, vm_loop  # noqa: F401  (fixture)

HIGH, LOW = "\ud83d", "\ude00"
STREAM = agent_client.AgentCompletion.stream


def encodable(value):
    if isinstance(value, dict):
        for item in value.values():
            encodable(item)
    elif isinstance(value, (list, tuple)):
        for item in value:
            encodable(item)
    elif isinstance(value, str):
        value.encode("utf-8")


@pytest.fixture
def strict(store):  # noqa: F811
    """The store refuses what Firestore refuses."""
    for name in ("apply_set", "apply_update"):
        def write(ref, data, *args, real=getattr(store.db, name), **kwargs):
            encodable(data)
            return real(ref, data, *args, **kwargs)
        setattr(store.db, name, write)
    return store


def lines(deltas):
    for event in [*({"choices": [{"delta": delta}]} for delta in deltas),
                  {"choices": [{"delta": {}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 9, "completion_tokens": 3}}]:
        yield "data: " + json.dumps(event)
        yield ""
    yield "data: [DONE]"
    yield ""


@pytest.mark.parametrize("deltas, answer", [
    ([{"content": "Nice " + HIGH}, {"content": LOW + " day."}], "Nice \U0001f600 day."),
    ([{"content": f"Half {HIGH} a sign."}], "Half \ufffd a sign."),
    ([{"reasoning_details": [{"type": "reasoning.text", "text": "Hm " + HIGH, "index": 0}]},
      {"reasoning_details": [{"type": "reasoning.text", "text": LOW + " yes", "index": 0}]}, {"content": "Fine."}], "Fine.")])
def test_an_answer_cut_inside_an_emoji_is_whole_and_saved(strict, api, monkeypatch, caplog, deltas, answer):  # noqa: F811
    client, store_, _ = api
    monkeypatch.setattr(agent_client.AgentCompletion, "stream", STREAM)
    monkeypatch.setattr(agent_client, "cancellable_sse_lines", lambda url, **kwargs: lines(deltas))
    chat = client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]
    sent = client.post("/agent", headers=AUTH, json={"chat_id": chat, "question": "Q", "client_request_id": "one",
                                                     "bookmark_id": "b_half"})
    [turn] = store_.db.turns(UID, chat).values()
    assert (turn["status"], turn["assistant_response"]) == ("completed", answer) and "event: final" in sent.text
    assert "UnicodeEncodeError" not in caplog.text


def test_half_a_character_in_a_calls_arguments_costs_no_answer(strict, fake_vm):  # noqa: F811
    loop = vm_loop(strict, Agent([[("vm_exec", {"command": "echo caf" + HIGH})]]))
    list(loop.run())
    assert strict.get_turn(UID, loop.chat_id, loop.turn_id)["status"] == "completed"


def test_half_a_character_in_a_review_costs_no_answer(strict, fake_vm):  # noqa: F811
    loop = vm_loop(strict, Agent())
    root = strict.receipt_ref(UID, loop.chat_id, loop.turn_id)
    root.set({"run_token": "t", "run_status": "running"})
    strict.save_review(UID, loop.chat_id, loop.turn_id, "t", {"status": "partial", "audit": {"claims": [{"note": HIGH}]}}, "Text",
                       chat_fields={"agent_open_findings": {"findings": [{"note": "a" + HIGH}]}})
    [turn] = strict.db.turns(UID, loop.chat_id).values()
    assert turn["agent_review"]["audit"]["claims"][0]["note"] == "\ufffd"


def test_pieces_of_two_calls_are_never_mixed():
    whole = streaming.WholeText()

    def of(*calls):
        event = {"choices": [{"delta": {"tool_calls": [{"index": index, "function": {"arguments": text}} for index, text in calls]}}]}
        return [call["function"]["arguments"] for call in whole.of(json.dumps(event), event)["choices"][0]["delta"]["tool_calls"]]
    assert of((0, "a" + HIGH)) == ["a"]
    assert of((1, "b")) == ["b"]
    assert of((0, LOW + "c"), (1, "d")) == ["\U0001f600c", "d"]
    plain = {"choices": [{"delta": {"content": "x"}}]}
    assert whole.of(json.dumps(plain), plain) is plain
