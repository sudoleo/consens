"""The suggestion for the empty field (next_message.py), and
that the program on the user's computer predicts it by the same rules.

`tests/fixtures/connect_next.json` holds the words and what becomes of the
same replies; tests/connect/next.test.mjs holds `connect/next.mjs` to it.
After a wanted change here: CONNECT_NEXT_WRITE=1 pytest
tests/test_next_message.py, then bring connect/next.mjs along.
"""
import json
import os
import threading
from pathlib import Path

import pytest

from app.services import agent_quota, next_message
from app.services.llm import usage_meter
from app.services.llm.provider_runtime import ProviderCancelled
from test_agent_runs import UID, store  # noqa: F401  (fixture)
from test_agent_web_fetch import Plan, chat_loop

FIXTURE = Path(__file__).parent / "fixtures" / "connect_next.json"
QUESTION = "kannst du die liste noch nach preis sortieren?"
BEFORE = "mach mir ne liste mit laufschuhen,   mein key ist sk-ant-api03-abcdefghijklmnopqrstuvwx"
EARLIER = ["ganz alt", "hallo", "", BEFORE]
ANSWER = "Erledigt.\n\n" + "Zeile. " * 400 + "\n\nSoll ich auch die Damenmodelle ergänzen?"
MESSAGES = [
    "ja, ergänze die auch", '  "ja, ergänze die auch"  ', "„und jetzt fürs Handy?“", "Line\nbreaks\tand  spaces",
    "Zero\u200bwidth \u0007bell", "Cafe\u0301 dazu bitte", "ok 👍", "warum?", "", " ", "?", "…", "a", "**ja, mach das**",
    "x" * 160, "x" * 161, QUESTION, QUESTION.upper(), "/clear", "@Image mal das", "!ls", "- ja", "#1 bitte",
    "öffne https://example.org/x", "schau auf www.example.org", "schick es an max@example.org", "nimm `rm -rf`", "<b>ja</b>",
    "mein passwort ist hunter22", "sk-ant-api03-abcdefghijklmnopqrstuvwx", "nimm [removed]", "Preis < 100?",
]
KEYS = {"OpenRouter": "key"}


def reply(message):
    return lambda *_args, **_kwargs: json.dumps({"message": message})


def test_the_fixture_still_shows_how_the_server_predicts():
    current = {
        "system": next_message.SYSTEM, "question": QUESTION, "before": EARLIER, "answer": ANSWER,
        "prompt": next_message.PROMPT.format(conversation=next_message.conversation(QUESTION, ANSWER, EARLIER)),
        "alone": next_message.PROMPT.format(conversation=next_message.conversation(QUESTION, "Ja.")),
        "cases": [{"message": message, "shown": next_message.predict(QUESTION, ANSWER, query_fn=reply(message), api_keys=KEYS)}
                  for message in MESSAGES],
    }
    if os.environ.get("CONNECT_NEXT_WRITE"):
        FIXTURE.write_text(json.dumps(current, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    assert json.loads(FIXTURE.read_text(encoding="utf-8")) == current


def test_the_request_is_small_and_holds_no_key():
    asked = next_message.conversation(QUESTION * 100, ANSWER * 2, ["ganz alt", *[BEFORE * 100] * 3])
    assert "abcdefghijkl" not in asked and "[removed]" in asked and "ganz alt" not in asked
    # What a long answer found and what it offers, without its middle.
    assert "<LAST_ANSWER>\nErledigt." in asked and asked.endswith("Damenmodelle ergänzen?\n</LAST_ANSWER>")
    assert asked.count("Damenmodelle") == 1
    assert len(asked) < next_message.QUESTION_CHARS + 3 * next_message.EARLIER_CHARS + next_message.ANSWER_CHARS + 400


@pytest.mark.parametrize("message", ["/clear", "öffne https://example.org", "x" * 200, QUESTION, "mein passwort ist hunter22"])
def test_a_message_the_field_may_not_show_is_none(message):
    assert next_message.predict(QUESTION, ANSWER, query_fn=reply(message), api_keys=KEYS) == ""


def test_whatever_fails_is_no_message():
    def broken(*_args, **_kwargs):
        raise RuntimeError("down")
    for query in (broken, lambda *_a, **_k: "no json", lambda *_a, **_k: "[]", lambda *_a, **_k: '{"message": 7}'):
        assert next_message.predict(QUESTION, ANSWER, query_fn=query, api_keys=KEYS) == ""
    assert next_message.predict(QUESTION, "", query_fn=reply("ja"), api_keys=KEYS) == ""
    assert next_message.predict(QUESTION, ANSWER, query_fn=reply("ja"), api_keys={}) == ""


def suggesting(monkeypatch, message="ja, ergänze die auch", cost=250_000):
    """predict() with a paid call behind it; returns what it was asked with."""
    asked = []

    def predict(question, answer, before=(), **_kwargs):
        asked.append((question, answer, before))
        usage_meter.current_meter().record({"prompt_tokens": 500, "completion_tokens": 12, "cost": cost / 1e9})
        return message
    monkeypatch.setattr(next_message.NextMessage.__init__, "__kwdefaults__",
                        {**next_message.NextMessage.__init__.__kwdefaults__, "predict": predict})
    return asked


CONVERSATION = [{"role": "user", "content": "eins"}, {"role": "assistant", "content": "zwei"}, {"role": "user", "content": "drei"}]


def finished(store, *, before=lambda loop: None, answer="Fertig. Soll ich weitermachen?", **kwargs):
    loop = chat_loop(store, Plan(steps=[], answer=answer), conversation=CONVERSATION, **kwargs)
    loop.suggest_next = True
    before(loop)
    events = list(loop.run())
    return loop, events, store.get_turn(UID, loop.chat_id, loop.turn_id)


def test_a_run_shows_it_after_the_answer_keeps_it_with_the_turn_and_books_it(store, monkeypatch):
    asked = suggesting(monkeypatch)
    booked = []
    monkeypatch.setattr(type(store), "book_service", lambda self, *args, **kwargs: booked.append(kwargs))
    loop, events, saved = finished(store)
    kinds = [event["type"] for event in events if event]
    assert asked == [("drei", "Fertig. Soll ich weitermachen?", ["eins"])]
    [shown] = [event for event in events if event and event["type"] == "suggestion"]
    assert shown == {"type": "suggestion", "chat_id": loop.chat_id, "turn_id": loop.turn_id, "text": "ja, ergänze die auch"}
    assert kinds.index("suggestion") > kinds.index("handover")
    assert saved["status"] == "completed" and saved["suggested_next"] == "ja, ergänze die auch"
    assert [(item["service"], item["usage"]["estimated_cost_nano_usd"]) for item in booked] == [("next_message", 250_000)]


def test_nobody_is_asked_where_nobody_would_see_it(store, monkeypatch):
    asked = suggesting(monkeypatch)
    for switch in ({"suggest_next": False}, {"side": True}, {"watch_proposal": {"id": "w"}}, {"settings_proposal": {"id": "s"}}):
        _, events, saved = finished(store, before=lambda loop, switch=switch: vars(loop).update(switch))
        assert saved["status"] == "completed" and "suggested_next" not in saved
        assert not [event for event in events if event and event["type"] == "suggestion"]
    assert asked == []


def test_not_with_google_data_nor_with_an_empty_allowance(store, monkeypatch):
    asked = suggesting(monkeypatch)
    loop = chat_loop(store, Plan(), google_data=True)
    loop.suggest_next = loop.handed_over = True
    assert loop._predict_next("Fertig.") is None
    monkeypatch.setattr(agent_quota, "anything_left", lambda db, uid: False)
    _, _, saved = finished(store)
    assert saved["status"] == "completed" and "suggested_next" not in saved and asked == []


def test_a_slow_one_never_holds_the_end_for_long(store, monkeypatch):
    monkeypatch.setattr(next_message, "SECONDS", 0.05)
    release = threading.Event()

    def slow(*_args, **_kwargs):
        release.wait(5)
        return "zu spät"
    monkeypatch.setattr(next_message.NextMessage.__init__, "__kwdefaults__",
                        {**next_message.NextMessage.__init__.__kwdefaults__, "predict": slow})
    _, events, saved = finished(store)
    release.set()
    assert saved["status"] == "completed" and "suggested_next" not in saved


def test_the_call_ends_when_nobody_waits_any_more():
    seen, begun = [], threading.Event()

    def predict(*_args):
        from app.services.llm.provider_runtime import current_provider_cancellation
        begun.set()
        cancellation = current_provider_cancellation()
        while not cancellation.cancelled:
            threading.Event().wait(0.01)
        seen.append("ended")
        raise ProviderCancelled()
    following = next_message.NextMessage("q", "a", found=seen.append, predict=predict).start()
    assert begun.wait(2) and following.result(0.02) == ""
    assert following._done.wait(2) and seen == ["ended"]
