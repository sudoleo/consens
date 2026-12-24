"""A message of the user's while a long call runs: the call goes on behind the
agent's next step, which reads the message, and its result still reaches the
agent before the answer ends. No provider and no VM provider is called."""
from dataclasses import replace
import json
import threading
import time

import pytest

from app.services import agent_delegation
from app.services.agent_delegation import CALL_AFTER_LEFT, CALL_GOES_ON, USER_NOTE_OPEN
from app.services.llm.agent_client import AgentCompletion, measured_usage
from app.services.llm.provider_runtime import ProviderCancelled
from test_agent_long_runs import LongAgent
from test_agent_runs import UID, store  # noqa: F401  (fixture)
from test_agent_vm import ANSWER, _FakeBackend, _admin_allowance, fake_vm, vm_loop  # noqa: F401  (fixtures)

NOTE = {"id": "n1", "text": "Make it blue."}


class Talking(LongAgent):
    """LongAgent with words of its own: ``says[index]`` before a step's calls,
    or as a step without calls. Past them it answers ANSWER."""

    def __init__(self, steps, says=None, before=None):
        super().__init__(steps)
        self.says, self.before = says or {}, before or {}

    def factory(self):
        script = self

        class Completion(AgentCompletion):
            def stream(self, *, model, messages, **kwargs):
                self.usage = measured_usage({"prompt_tokens": 50, "completion_tokens": 20, "cost": .0001}, model)
                index = int(self.step_id.split(":")[1])
                script.seen.append([dict(message) for message in messages])
                if index in script.before:
                    script.before[index]()
                calls = script.steps[index] if index < len(script.steps) else []
                words = script.says.get(index, "" if calls else ANSWER)
                for word in words.split(" ") if words else ():
                    self.text += (" " if self.text else "") + word
                    yield {"type": "delta", "text": word}
                self.tool_calls = [{"id": f"call_{index}_{n}", "type": "function",
                                    "function": {"name": name, "arguments": json.dumps(arguments)}}
                                   for n, (name, arguments) in enumerate(calls)]
                self.finish_reason = "tool_calls" if calls else "stop"
        return Completion()


@pytest.fixture
def slow(monkeypatch):
    """``sleep 60`` runs until ``release`` (or its cancellation), and the
    user writes as soon as it does."""
    monkeypatch.setattr(agent_delegation, "LEAVE_AFTER_SECONDS", .05)
    state = type("Slow", (), {"release": threading.Event(), "loop": None, "stopped": False, "now": False})()
    plain = _FakeBackend.exec

    def exec(backend, name, command, *, cwd, timeout, on_output, cancellation, agent=True):
        if command == "sleep 60":
            state.loop._receive_notes({"user_notes": [{**NOTE, "now": state.now}]})
            deadline = time.monotonic() + 10
            while not state.release.is_set() and time.monotonic() < deadline:
                if cancellation.cancelled:
                    state.stopped = True
                    raise ProviderCancelled("stopped")
                time.sleep(.01)
        return plain(backend, name, command, cwd=cwd, timeout=timeout, on_output=on_output,
                     cancellation=cancellation, agent=agent)
    monkeypatch.setattr(_FakeBackend, "exec", exec)
    return state


def play(store, slow, script):
    slow.loop = loop = vm_loop(store, script)
    return loop, list(loop.run())


def results(messages):
    return [json.loads(message["content"]) for message in messages if message["role"] == "tool"]


def exec_events(events):
    return [(event["status"], event.get("behind")) for event in events
            if event.get("kind") == "tool" and event.get("name") == "vm_exec"]


def test_the_message_is_read_while_the_command_runs_on(store, fake_vm, slow):
    """The agent answers the person, its answer waits for the command, and
    the command's result is in view for the last word."""
    script = Talking([[("vm_exec", {"command": "sleep 60"}), ("vm_exec", {"command": "make"})]],
                     says={1: "Blue it is."}, before={1: lambda: threading.Timer(.3, slow.release.set).start()})
    loop, events = play(store, slow, script)
    second, third = script.seen[1:3]
    assert results(second) == [{"status": "running", "note": CALL_GOES_ON}, {"error": CALL_AFTER_LEFT}]
    assert second[-1] == {"role": "user", "content": f"{USER_NOTE_OPEN}\n{NOTE['text']}"}
    assert third[-1]["content"].startswith(agent_delegation.PROGRESS_OPEN) and '"exit_code": 0' in third[-1]["content"]
    assert exec_events(events)[-1] == ("succeeded", False) and ("running", True) in exec_events(events)
    notes = [event["text"] for event in events if event.get("id", "").endswith("/note")]
    assert notes == ["Blue it is."]
    assert store.get_turn(UID, loop.chat_id, loop.turn_id)["consensus"] == ANSWER
    assert len(script.seen) == 3 and not loop.behind


def test_the_reply_shows_from_its_first_word(store, fake_vm, slow):
    """Not held back like the words before a call (ANSWER_HOLD_CHARS), and
    kept as a note once a call follows."""
    script = Talking([[("vm_exec", {"command": "sleep 60"})], [("vm_exec", {"command": "make"})]],
                     says={0: "I start with the build.", 1: "Blue it is."},
                     before={1: slow.release.set})
    _, events = play(store, slow, script)
    shown = [event["text"] for event in events if event.get("type") == "delta"]
    assert "".join(shown[:3]) == "Blueitis." or "".join(shown[:3]) == "Blue it is."
    assert not any("start" in text for text in shown)
    read = next(i for i, event in enumerate(events) if event.get("from_user"))
    kept = next(i for i, event in enumerate(events) if event.get("text") == "Blue it is." and event.get("kind") == "progress")
    assert read < events.index(next(event for event in events if event.get("type") == "delta")) < kept


def test_a_short_command_is_waited_for(store, fake_vm, slow, monkeypatch):
    monkeypatch.setattr(agent_delegation, "LEAVE_AFTER_SECONDS", 30)
    threading.Timer(.2, slow.release.set).start()
    script = Talking([[("vm_exec", {"command": "sleep 60"})]])
    _, events = play(store, slow, script)
    assert results(script.seen[1])[0]["exit_code"] == 0
    assert all(behind is None for _, behind in exec_events(events))


def test_a_stop_ends_a_command_that_went_on(store, fake_vm, slow):
    script = Talking([[("vm_exec", {"command": "sleep 60"})]], before={1: lambda: slow.loop.cancellation.cancel()})
    slow.loop = vm_loop(store, script)
    with pytest.raises(ProviderCancelled):
        list(slow.loop.run())
    assert slow.stopped is True


def test_a_halt_ends_it_and_a_message_sent_now_does_not(store, fake_vm, slow):
    """Send now breaks off what holds the message up. A command that went on
    holds up nothing; a reviewer's halt still ends all of them."""
    seen = []

    def look():
        slow.loop._receive_notes({"user_notes": [{"id": "n2", "text": "And bold.", "now": True}]})
        seen.append(slow.stopped)
        slow.loop.vm_tools.interrupt()
        deadline = time.monotonic() + 2
        while not slow.stopped and time.monotonic() < deadline:
            time.sleep(.01)
        seen.append(slow.stopped)
    script = Talking([[("vm_exec", {"command": "sleep 60"})]], before={1: look})
    play(store, slow, script)
    assert seen == [False, True]


def test_an_answer_at_its_limit_does_not_wait(store, fake_vm, slow):
    script = Talking([[("vm_exec", {"command": "sleep 60"})]], says={1: "Blue it is."})
    slow.loop = loop = vm_loop(store, script)
    plain = loop._turn_limit
    loop._turn_limit = lambda: agent_delegation.TURN_TIME_LIMIT if len(script.seen) > 1 else plain()
    loop.answer_time_left = lambda: 0 if len(script.seen) > 1 else 99
    list(loop.run())
    assert slow.stopped is True
    assert store.get_turn(UID, loop.chat_id, loop.turn_id)["status"] == "completed"


@pytest.mark.parametrize("now", [False, True])
def test_a_comparison_goes_on_and_its_answers_still_count(store, fake_vm, slow, now, monkeypatch):
    """It never ends by itself within the seconds a command is given, so the
    message does not wait for them. The answers of the models are paid."""
    monkeypatch.setattr(agent_delegation, "LEAVE_AFTER_SECONDS", 30)
    question = {"question": "Which colour sells best?"}
    script = Talking([[("compare_models", question)]], says={1: "Blue it is."},
                     before={1: lambda: threading.Timer(.2, slow.release.set).start()})
    slow.loop = loop = vm_loop(store, script)

    def compare(args, *, cancellation, **_):
        loop._receive_notes({"user_notes": [{**NOTE, "now": now}]})
        assert slow.release.wait(5) and not cancellation.cancelled
        return {"answers": [{"text": "Green."}]}
    tool = loop.registry.tools["compare_models"]
    loop.registry.tools["compare_models"] = replace(tool, execute=compare, reports=False, activity=None)
    list(loop.run())
    assert results(script.seen[1])[0]["status"] == "running"
    assert "Green." in script.seen[2][-1]["content"] and loop.outside_in_view


def test_a_helper_left_behind_ends_when_the_answer_no_longer_waits_for_it(store, fake_vm, slow):
    """Its report has no reader any more, and every further step would come
    off the user's day."""
    began, over, ended = threading.Event(), threading.Event(), []

    class Helped(Talking):
        def factory(self):
            completion = super().factory()
            plain = completion.stream

            def stream(*, model, messages, cancellation=None, **kwargs):
                if completion.step_id.startswith("completion:"):
                    yield from plain(model=model, messages=messages, **kwargs)
                    return
                completion.usage = measured_usage({"prompt_tokens": 50, "completion_tokens": 20, "cost": .0001}, model)
                loop._receive_notes({"user_notes": [{**NOTE, "now": False}]})
                began.set()
                deadline = time.monotonic() + 3
                while time.monotonic() < deadline:
                    if loop.workers and next(iter(loop.workers.values())).cancellation.cancelled:
                        ended.append("stopped")
                        over.set()
                        raise ProviderCancelled("stopped")
                    time.sleep(.01)
                ended.append("ran on")
                completion.text, completion.finish_reason = "Report.", "stop"
                yield {"type": "delta", "text": "Report."}
            completion.stream = stream
            return completion

    wrote = []
    script = Helped([[("delegate", {"task": "Look it up"})]], before={1: lambda: wrote.append(over.wait(1))})
    loop = vm_loop(store, script, delegates=True)
    plain = loop._turn_limit
    loop._turn_limit = lambda: agent_delegation.TURN_STEP_LIMIT if began.is_set() else plain()
    list(loop.run())
    assert store.get_turn(UID, loop.chat_id, loop.turn_id)["status"] == "completed"
    assert wrote == [True] and ended == ["stopped"]
