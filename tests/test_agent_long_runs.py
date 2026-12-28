"""Long VM runs (AgentPolicy.vm_turn_*, agent_compaction.py): a turn that
works in the agent's VM gets hours and hundreds of steps instead of 15 minutes
and 24, ends with its answer before the day's allowance or the model's window
runs out, and older command output leaves its conversation once it is large.
The chat's next message is told what the turn did (its work record).
The VM is FakeVM (test_agent_vm.py); no test calls a provider.
"""
from dataclasses import replace
import contextlib
import json
import threading
import time

import pytest

from app.services import agent_vm

from app.services import agent_compaction, agent_quota
from app.services.agent_comparison import AgentPreferences, comparison_selection
from app.services.agent_compaction import (CONTENT_CLEARED, OUTPUT_CLEARED, WORK_RECORD_CLOSE, WORK_RECORD_OPEN,
                                           compact, describe, is_work_record, stub, work_record)
from app.services.agent_delegation import (DelegationLoop, TURN_ALLOWANCE_LIMIT, TURN_CONTEXT_LIMIT,
                                           TURN_WRAP_UP_SECONDS)
from app.services.agent_delegation_config import defaults
from app.services.agent_policy import AgentPolicy
from app.services.agent_runs import ACTIVITY_MAX_BYTES, activity_budget, bounded_activity, json_bytes
from app.services.llm.agent_client import AgentCompletion, measured_usage, resolve_agent_model
from app.services.llm.provider_runtime import ProviderCancellation, ProviderCancelled
from agent_reviewers import without_reviewers
from test_agent_runs import UID, pending, store  # noqa: F401  (fixture)
from test_agent_vm import chat_path, ANSWER, Agent, _admin_allowance, fake_vm, results, vm_loop  # noqa: F401  (fixtures)


class LongAgent(Agent):
    """Agent, plus: a step whose tools may not be called (the wrap-up)
    answers, and every step's conversation is kept."""

    def __init__(self, steps=()):
        super().__init__(steps)
        self.seen = []

    def factory(self):
        script = self

        class Completion(AgentCompletion):
            def stream(self, *, model, messages, **kwargs):
                self.usage = measured_usage({"prompt_tokens": 50, "completion_tokens": 20, "cost": .0001}, model)
                index = int(self.step_id.split(":")[1])
                script.seen.append([dict(message) for message in messages])
                script.offered.append([tool["function"]["name"] for tool in kwargs.get("tools") or []
                                       if tool.get("type") == "function"])
                if index < len(script.steps) and kwargs.get("allow_tool_calls") is not False:
                    self.tool_calls = [{"id": f"call_{index}_{n}", "type": "function",
                                        "function": {"name": name, "arguments": json.dumps(arguments)}}
                                       for n, (name, arguments) in enumerate(script.steps[index])]
                    self.finish_reason = "tool_calls"
                    return
                self.text, self.finish_reason = ANSWER, "stop"
                yield {"type": "delta", "text": self.text}
        return Completion()


def saved(store, loop):
    return store.get_turn(UID, loop.chat_id, loop.turn_id)


def stored(store, loop):
    """The turn document itself (get_turn shows the browser's fields only)."""
    return store._turn_ref(UID, loop.chat_id, loop.turn_id).get().to_dict()


# --- Limits -----------------------------------------------------------------------

def test_a_vm_turn_has_its_own_limits_and_a_bounded_run_none():
    chat = AgentPolicy.for_chat(defaults())
    assert (chat.vm_turn_steps, chat.vm_turn_seconds) == (200, 7200)
    assert chat.snapshot()["vm_turn_seconds"] == 7200
    bounded = AgentPolicy.from_config({**defaults(), "enabled": True})
    assert "vm_turn_steps" not in bounded.snapshot() and "vm_turn_seconds" not in bounded.snapshot()


def test_a_turn_is_a_long_run_from_its_first_vm_call_on(store, fake_vm):
    loop = vm_loop(store, LongAgent([[("vm_exec", {"command": "ls"})]]))
    assert loop._turn_seconds() == 900 and loop._turn_steps() == 24
    list(loop.run())
    assert loop._long_run() is True
    assert loop._turn_seconds() == 7200 and loop._turn_steps() == 200
    loop.turn_started, loop.clock = 0.0, lambda: 7200 + TURN_WRAP_UP_SECONDS - 60
    assert loop._hard_stop_left() == 60


def test_a_vm_that_never_started_keeps_the_short_limits(store, fake_vm):
    fake_vm.fail.add("ensure")
    loop = vm_loop(store, LongAgent([[("vm_exec", {"command": "ls"})]]))
    list(loop.run())
    assert loop._long_run() is False and loop._turn_steps() == 24


def test_a_long_run_takes_more_than_the_usual_24_steps(store, fake_vm):
    script = LongAgent([[("vm_exec", {"command": f"make step{n}"})] for n in range(30)])
    loop = vm_loop(store, script)
    list(loop.run())
    turn = saved(store, loop)
    assert turn["status"] == "completed" and turn["consensus"] == ANSWER
    assert turn["agent_vm"]["commands"] == 30 and len(script.seen) == 31


def test_a_long_run_at_its_step_limit_writes_the_answer_from_its_own_work(store, fake_vm):
    """At its limit a VM run's own work carries the answer (one last step,
    tools listed but not callable)."""
    script = LongAgent([[("vm_exec", {"command": f"make step{n}"})] for n in range(10)])
    loop = vm_loop(store, script)
    loop.policy = replace(loop.policy, vm_turn_steps=3)
    list(loop.run())
    turn = saved(store, loop)
    assert turn["status"] == "completed" and turn["consensus"] == ANSWER
    assert turn["agent_vm"]["commands"] == 3
    last = script.seen[-1][-1]
    assert last["role"] == "user" and "Write the answer now from what you have" in last["content"]


def test_a_long_run_ends_with_its_answer_before_the_allowance_runs_out(store, fake_vm, monkeypatch):
    left = [10_000_000]
    monkeypatch.setattr(agent_quota, "remaining_allowance", lambda db, uid: left[0])
    script = LongAgent([[("vm_exec", {"command": f"make step{n}"})] for n in range(10)])
    loop = vm_loop(store, script)
    original = loop._turn_limit

    def limit():
        if loop.vm_tools.session.commands >= 2:
            left[0] = 1_000
        return original()
    loop._turn_limit = limit
    list(loop.run())
    turn = saved(store, loop)
    assert turn["status"] == "completed" and turn["consensus"] == ANSWER
    assert turn["agent_vm"]["commands"] == 2
    assert loop._long_run_limit() == TURN_ALLOWANCE_LIMIT


def test_the_allowance_is_read_once_the_step_before_released_its_reservation(store, fake_vm, monkeypatch):
    """The receipt of a step that called tools is written beside its calls
    (_settle_later), and until then the account holds the step's
    reservation. Read with it, a Free account whose first step opened the
    workspace was "nearly used up" with 85 % of its day left."""
    import threading
    import time
    loop = vm_loop(store, LongAgent([[("vm_exec", {"command": "ls"})]]))
    list(loop.run())
    released = []
    def write():
        time.sleep(.05)
        released.append(True)
    thread = threading.Thread(target=write)
    loop.settling = (thread, {}, "completion:9")
    monkeypatch.setattr(agent_quota, "remaining_allowance", lambda db, uid: 10_000_000 if released else 0)
    thread.start()
    assert loop._long_run_limit() is None
    # Not taken: the next claim still joins the write and raises its failure.
    assert loop.settling is not None


def test_a_free_day_holds_a_long_run_of_the_chat_model(store, fake_vm, monkeypatch):
    """One more step and the closing one as their admissions hold them:
    their routing allowance each. With the answer's whole output limit on
    top, a workspace run on a small account ended at its first step."""
    from app.services.agent_tokens import input_estimate
    from app.services.llm.agent_client import answer_output_limit, routing_output_limit
    loop = vm_loop(store, LongAgent([[("vm_exec", {"command": "ls"})]]))
    list(loop.run())
    model = loop.routing_lighter or loop.model
    inputs = input_estimate(loop.messages, loop.registry.schemas, model.request_config) + loop.file_tokens
    needed = 2 * inputs + 2 * routing_output_limit(model)
    assert needed < 2 * inputs + routing_output_limit(model) + answer_output_limit(model)
    monkeypatch.setattr(agent_quota, "remaining_allowance", lambda db, uid: needed + loop._reviewer_step_charge() * 2)
    assert loop._long_run_limit() is None
    monkeypatch.setattr(agent_quota, "remaining_allowance", lambda db, uid: needed - 1)
    assert loop._long_run_limit() == TURN_ALLOWANCE_LIMIT


def test_a_long_run_ends_with_its_answer_before_the_context_window_is_full(store, fake_vm):
    script = LongAgent([[("vm_exec", {"command": "ls"})], [("vm_exec", {"command": "pwd"})]])
    loop = vm_loop(store, script)
    list(loop.run())
    assert loop._long_run_limit() is None
    loop.model = replace(loop.model, context_length=1_000)
    assert loop._long_run_limit() == TURN_CONTEXT_LIMIT


class _SeesImages(dict):
    def get(self, key, default=None):
        return {"architecture": {"input_modalities": ["image"]}}


def test_the_context_limit_counts_the_files_every_step_sends(store, fake_vm, tmp_path, monkeypatch):
    """The long run's limit measures its conversation with the file block
    every step of the agent sends with it (_step): else a picture or a
    native PDF would fill the window before the limit did, and the run would
    end on the admission's context error without its answer."""
    import base64
    import io
    import math
    from PIL import Image
    from app.services.agent_delegation import LONG_RUN_CONTEXT_SHARE
    from app.services.agent_files import AgentFiles, FileContext
    from app.services.agent_tokens import IMAGE_VISUAL_TOKENS, input_estimate
    from app.services.llm.agent_client import answer_output_limit
    monkeypatch.setenv("AGENT_FILES_LOCAL_DIR", str(tmp_path))
    files = AgentFiles(store.db)
    chat_id = store.create_chat(UID, execution_mode="agent")["id"]
    out = io.BytesIO()
    Image.new("RGB", (10, 10)).save(out, "PNG")
    picture = files.upload(UID, chat_id, {"name": "plan.png", "data": base64.b64encode(out.getvalue()).decode()})
    script = LongAgent([[("vm_exec", {"command": "ls"})], [("vm_exec", {"command": "pwd"})]])
    loop = vm_loop(store, script, chat_id=chat_id, file_context=FileContext(files, UID, chat_id, [picture["id"]]))
    monkeypatch.setattr("app.services.llm.agent_model_metadata.snapshot", lambda: _SeesImages())
    list(loop.run())
    # Every step carried the picture.
    assert all(any(isinstance(m.get("content"), list) and m["content"][-1].get("type") == "image_url"
                   for m in seen) for seen in script.seen)
    model = loop.routing_lighter or loop.model
    own = input_estimate(loop.messages, loop.registry.schemas, model.request_config) + answer_output_limit(model)
    # A window the conversation alone fits within the limit, not with the picture.
    loop.model = replace(loop.model, context_length=math.ceil((own + IMAGE_VISUAL_TOKENS // 2) / LONG_RUN_CONTEXT_SHARE))
    assert loop._long_run_limit() == TURN_CONTEXT_LIMIT
    assert not loop._answer_fits()
    # The run's summary comes before that end, which the picture moves closer.
    seen = []
    monkeypatch.setattr(agent_compaction, "run_summary_due",
                        lambda inputs, window, messages, start, end_at=None: seen.append(end_at))
    loop._summary_due()
    model = loop.routing_lighter or loop.model
    assert loop.file_tokens >= IMAGE_VISUAL_TOKENS
    assert seen == [model.context_length * LONG_RUN_CONTEXT_SHARE - answer_output_limit(model) - loop.file_tokens]


def test_a_short_turn_never_reads_the_allowance_between_steps(store, fake_vm, monkeypatch):
    def unexpected(db, uid):
        raise AssertionError("read the allowance")
    monkeypatch.setattr(agent_quota, "remaining_allowance", unexpected)
    loop = vm_loop(store, LongAgent([]))
    list(loop.run())
    assert saved(store, loop)["status"] == "completed"


# --- Compaction -------------------------------------------------------------------

def exec_result(n, size):
    return json.dumps({"exit_code": n % 2, "timed_out": False, "duration_ms": 1200, "cwd": "/home/sprite",
                       "stdout": f"start {n}\n" + "x" * size + f"\nlast line {n}\n", "stderr": ""})


def conversation(results_):
    """System, question, then one assistant call and its result per entry
    of ``results_`` (``(name, content)``)."""
    messages = [{"role": "system", "content": "Answer."}, {"role": "user", "content": "Build it."}]
    for n, (name, content) in enumerate(results_):
        messages.append({"role": "assistant", "content": "", "tool_calls": [
            {"id": f"c{n}", "type": "function", "function": {"name": name, "arguments": "{}"}}]})
        messages.append({"role": "tool", "tool_call_id": f"c{n}", "content": content})
    return messages


def test_compaction_waits_for_its_mark_and_keeps_the_newest_results_whole(monkeypatch):
    monkeypatch.setattr(agent_compaction, "COMPACT_ABOVE_CHARS", 50_000)
    monkeypatch.setattr(agent_compaction, "KEEP_RECENT_CHARS", 20_000)
    monkeypatch.setattr(agent_compaction, "MIN_GAIN_CHARS", 5_000)
    small = conversation([("vm_exec", exec_result(n, 9_000)) for n in range(4)])
    assert compact(small, 2) is None
    messages = conversation([("vm_exec", exec_result(n, 9_000)) for n in range(8)]
                            + [("compare_models", json.dumps({"answers": ["y" * 9_000]}))])
    cut = compact(messages, 2)
    changed = [index for index, _ in cut.replacements]
    # The six oldest commands; the two newest stay whole, and so does the
    # comparison (not a VM tool, and the newest batch).
    assert changed == [3 + 2 * n for n in range(6)]
    assert cut.after < cut.before - 5_000 and cut.summary()["tool_call_ids"] == [f"c{n}" for n in range(6)]
    first = json.loads(cut.replacements[0][1]["content"])
    assert first["compacted"] == OUTPUT_CLEARED and first["exit_code"] == 0 and first["duration_ms"] == 1200
    assert first["stdout_end"].endswith("last line 0\n") and len(first["stdout_end"]) <= agent_compaction.TAIL_CHARS
    assert "stderr_end" not in first
    # Only the content changes: the call id, and the assistant messages untouched.
    assert cut.replacements[0][1]["tool_call_id"] == "c0" and cut.replacements[0][1]["role"] == "tool"
    assert messages[3]["content"] == exec_result(0, 9_000)


def test_compaction_never_cuts_for_a_small_gain_or_twice(monkeypatch):
    monkeypatch.setattr(agent_compaction, "COMPACT_ABOVE_CHARS", 30_000)
    monkeypatch.setattr(agent_compaction, "KEEP_RECENT_CHARS", 10_000)
    messages = conversation([("vm_exec", exec_result(n, 9_000)) for n in range(4)])
    # Two old results to cut (the newest batch and one more stay): together
    # below MIN_GAIN_CHARS (30k), so no cut.
    assert compact(messages, 2) is None
    monkeypatch.setattr(agent_compaction, "MIN_GAIN_CHARS", 1_000)
    cut = compact(messages, 2)
    for index, message in cut.replacements:
        messages[index] = message
    # What is cut stays a stub: nothing more to win, nothing changes.
    assert compact(messages, 2) is None


def test_after_a_cut_the_next_waits_until_the_run_has_grown_again(monkeypatch):
    """A run whose own calls and answers stay above the mark after a cut is
    not cut again every third step, each cut a new cache write: cuts come
    rarely and large."""
    monkeypatch.setattr(agent_compaction, "COMPACT_ABOVE_CHARS", 30_000)
    monkeypatch.setattr(agent_compaction, "KEEP_RECENT_CHARS", 10_000)
    monkeypatch.setattr(agent_compaction, "MIN_GAIN_CHARS", 5_000)
    monkeypatch.setattr(agent_compaction, "REGROW_CHARS", 40_000)
    messages = conversation([("vm_exec", exec_result(n, 9_000)) for n in range(6)])
    cut = compact(messages, 2)
    for index, message in cut.replacements:
        messages[index] = message
    after = agent_compaction.own_chars(messages, 2)
    # Three more results: enough to cut again, not yet grown by REGROW_CHARS.
    grown = messages + conversation([("vm_exec", exec_result(n, 9_000)) for n in range(6, 9)])[2:]
    assert compact(grown, 2) is not None
    assert compact(grown, 2, since=after) is None
    grown += conversation([("vm_exec", exec_result(n, 9_000)) for n in range(9, 11)])[2:]
    assert agent_compaction.own_chars(grown, 2) >= after + 40_000
    assert compact(grown, 2, since=after) is not None


def test_a_compacted_file_read_keeps_where_it_was_and_the_inputs():
    content = json.dumps({"path": "/home/sprite/app.py", "first_line": 1, "last_line": 400, "total_lines": 900,
                          "content": "print()\n" * 400, "input_dir": "/home/sprite/input",
                          "inputs": ["/home/sprite/input/data.csv"]})
    short = json.loads(stub("vm_read_file", content))
    assert short == {"path": "/home/sprite/app.py", "first_line": 1, "last_line": 400, "total_lines": 900,
                     "input_dir": "/home/sprite/input", "inputs": ["/home/sprite/input/data.csv"],
                     "compacted": CONTENT_CLEARED}
    assert json.loads(stub("vm_exec", "not json"))["compacted"] == OUTPUT_CLEARED


def test_a_compacted_first_result_keeps_where_the_agent_works():
    """The message's first result from the workspace names the chat's
    folder, the keys and the notes, once. Compacted away, a long run no
    longer knew its own folder, and running the command again did not bring
    them back."""
    from app.services.agent_compaction import NOTES_CLEARED
    first = {"exit_code": 0, "stdout": "x\n" * 9000, "stderr": "", "cwd": "/home/agent/chats/a-1",
             "chat_folder": "/home/agent/chats/a-1", "workspace_note": "The workspace was restored.",
             "workspace_keys": {"names": ["GITHUB_TOKEN"], "folder": "/home/agent/.secrets", "note": "n"},
             "workspace_notes": {"path": "/home/agent/NOTES.md", "text": "long notes " * 800, "note": ""}}
    short = json.loads(stub("vm_exec", json.dumps(first)))
    assert short["chat_folder"] == "/home/agent/chats/a-1" and short["workspace_keys"]["names"] == ["GITHUB_TOKEN"]
    assert short["workspace_note"] == "The workspace was restored."
    # The notes' text goes, where they lie stays.
    assert short["workspace_notes"] == {"path": "/home/agent/NOTES.md", "note": NOTES_CLEARED}
    assert len(json.dumps(short)) < 2500 and short["compacted"] == OUTPUT_CLEARED


def test_a_long_run_compacts_old_output_and_the_work_log_says_so(store, fake_vm, monkeypatch):
    monkeypatch.setattr(agent_compaction, "COMPACT_ABOVE_CHARS", 40_000)
    monkeypatch.setattr(agent_compaction, "KEEP_RECENT_CHARS", 15_000)
    monkeypatch.setattr(agent_compaction, "MIN_GAIN_CHARS", 5_000)
    for n in range(8):
        fake_vm.commands[f"make step{n}"] = ([("stdout", (f"step {n}\n" + "y" * 10_000 + "\ndone\n").encode())], 0, 1.0)
    script = LongAgent([[("vm_exec", {"command": f"make step{n}"})] for n in range(8)])
    loop = vm_loop(store, script)
    list(loop.run())
    assert saved(store, loop)["status"] == "completed"
    tools = [json.loads(m["content"]) for m in loop.messages if m.get("role") == "tool"]
    assert tools[0]["compacted"] == OUTPUT_CLEARED and tools[0]["stdout_end"].endswith("done\n")
    assert "compacted" not in tools[-1] and tools[-1]["stdout"].startswith("step 7\n")
    # The model's later steps read the stub in place of the old output.
    assert json.loads(script.seen[-1][3]["content"])["compacted"] == OUTPUT_CLEARED
    # The reviewers keep the whole result, and the cut is in the log.
    entries = loop.work_log.entries_after(0)
    first = next(text for entry, text in entries if entry["kind"] == "tool")
    assert json.loads(first)["stdout"].startswith("step 0\n")
    compactions = [json.loads(text) for entry, text in entries if entry["kind"] == "app" and entry["name"] == "compacted"]
    assert compactions and compactions[0]["tool_call_ids"][0] == "call_0_0"
    # Once: the run does not grow by REGROW_CHARS after it.
    assert len(compactions) == 1


def test_a_short_turn_is_never_compacted(store, fake_vm, monkeypatch):
    monkeypatch.setattr(agent_compaction, "COMPACT_ABOVE_CHARS", 0)
    loop = vm_loop(store, LongAgent([]))
    called = []
    monkeypatch.setattr(agent_compaction, "compact", lambda *args: called.append(args))
    list(loop.run())
    assert called == []


# --- What a long run saves --------------------------------------------------------

def test_the_saved_activity_stays_within_its_size_dropping_old_output_first():
    events = [{"id": f"completion:{n}:call/tool", "kind": "tool", "name": "vm_exec", "status": "succeeded",
               "command": f"make {n}", "output": "z" * 2_000, "output_truncated": False} for n in range(400)]
    small = events[:10]
    assert bounded_activity(small) is small
    bounded = bounded_activity(events)
    assert json_bytes(bounded) <= ACTIVITY_MAX_BYTES and len(bounded) == 400
    assert bounded[0]["output"] == "" and bounded[0]["output_truncated"] is True
    assert bounded[-1]["output"] == "z" * 2_000 and bounded[-1]["command"] == "make 399"
    # The caller's events are not changed.
    assert events[0]["output"] == "z" * 2_000


def test_opened_pages_lose_their_picture_before_any_step_loses_its_output():
    """A page's picture on its card (agent_browser.preview_url) is the
    largest and the least needed field: all go, oldest first, before an
    output does; title and address stay."""
    pages = [{"id": f"completion:{n}:open/tool", "kind": "tool", "name": "browser", "status": "succeeded",
              "action": "open", "url": f"https://example.com/{n}", "title": f"Page {n}",
              "preview": "data:image/jpeg;base64," + "A" * 30_000} for n in range(12)]
    commands = [{"id": f"completion:{n}:call/tool", "kind": "tool", "name": "vm_exec", "status": "succeeded",
                 "command": f"make {n}", "output": "z" * 2_000, "output_truncated": False} for n in range(20)]
    events = pages + commands
    bounded = bounded_activity(events, json_bytes(events) - 100_000)
    assert [("preview" in e) for e in bounded[:12]] == [False] * 4 + [True] * 8
    assert all(e["output"] == "z" * 2_000 for e in bounded[12:])
    assert bounded[0]["title"] == "Page 0" and bounded[0]["url"] == "https://example.com/0"
    assert "preview" in events[0]


# Counted in characters, "━" and "✓" (3 bytes each) would take three times
# the room they were given; plan steps are shortened too.
def test_the_saved_activity_is_measured_in_bytes_and_shortens_plans_too():
    output = [{"id": f"completion:{n}:call/tool", "kind": "tool", "name": "vm_exec", "status": "succeeded",
               "command": f"make {n}", "output": "━" * 1_000, "output_truncated": False} for n in range(300)]
    assert len(json.dumps(output, ensure_ascii=False)) < ACTIVITY_MAX_BYTES < json_bytes(output)
    bounded = bounded_activity(output)
    assert json_bytes(bounded) <= ACTIVITY_MAX_BYTES and len(bounded) == 300
    assert bounded[0]["output_truncated"] is True and bounded[-1]["output"] == "━" * 1_000
    plans = [{"id": f"completion:{n}:plan/tool", "kind": "tool", "name": "update_plan", "status": "succeeded",
              "items": [{"content": f"Step {k} " + "✓" * 190, "status": "pending"} for k in range(20)]}
             for n in range(60)]
    bounded = bounded_activity(plans, 300_000)
    assert json_bytes(bounded) <= 300_000 and len(bounded) == 60
    assert len(bounded[0]["items"]) == 20 and bounded[0]["items"][0]["content"].startswith("Step 0 ✓")
    assert len(bounded[0]["items"][0]["content"]) == 60 and bounded[-1]["items"] == plans[-1]["items"]


# Next to a large review the activity gets only what the turn has left, and
# when shortening is not enough its oldest events go, never the answer.
def test_the_activity_takes_only_the_room_the_turn_leaves():
    turn = {"question": "Build it", "agent_review": {"comparisons": [{"answers": [{"text": "r" * 800_000}]}]}}
    patch = {"assistant_response": "a" * 100_000}
    budget = activity_budget(turn, patch)
    assert 0 < budget < ACTIVITY_MAX_BYTES - 400_000
    events = [{"id": f"completion:{n}:call/tool", "kind": "tool", "name": "vm_exec", "status": "succeeded",
               "command": "x" * 1_000, "output": "z" * 2_000} for n in range(400)]
    bounded = bounded_activity(events, budget)
    assert json_bytes(bounded) <= budget and bounded[-1]["id"] == "completion:399:call/tool"
    assert len(bounded) < 400 and bounded[0]["command"].endswith("…")
    assert activity_budget({"agent_review": {"text": "r" * 1_100_000}}, {}) == 0
    assert bounded_activity(events, 0) == []


def test_what_the_user_wrote_meanwhile_stays_when_older_steps_go():
    """The page takes a waiting message as read only from here, else it sends it again."""
    note = {"id": "completion:0/note-0123456789ab", "kind": "progress", "text": "Shorter", "from_user": True}
    events = [note] + [{"id": f"completion:{n}:call/tool", "kind": "tool", "name": "vm_exec", "status": "succeeded",
                        "command": "x" * 1_000} for n in range(400)]
    bounded = bounded_activity(events, 20_000)
    assert json_bytes(bounded) <= 20_000 and len(bounded) < 200
    assert bounded[0] == note and bounded[-1]["id"] == "completion:399:call/tool"
    assert bounded_activity(events, 0) == [note]


def test_a_long_activity_is_saved_with_the_turn(store, fake_vm, monkeypatch):
    monkeypatch.setattr("app.services.agent_runs.ACTIVITY_MAX_BYTES", 14_000)
    for n in range(10):
        fake_vm.commands[f"make step{n}"] = ([("stdout", ("w" * 1_500).encode())], 0, 1.0)
    loop = vm_loop(store, LongAgent([[("vm_exec", {"command": f"make step{n}"})] for n in range(10)]))
    list(loop.run())
    activity = saved(store, loop)["agent_activity"]
    assert len(json.dumps(loop.completion.activity)) > 20_000 >= 14_000 >= len(json.dumps(activity))
    commands = [event for event in activity if event.get("name") == "vm_exec"]
    assert len(commands) == 10 and commands[0]["output"] == "" and commands[0]["output_truncated"] is True
    assert commands[-1]["output"] == "w" * 1_500


# --- The work record for the next message -----------------------------------------

def call(name, arguments, result, n=0):
    return [{"role": "assistant", "content": "", "tool_calls": [
                {"id": f"r{n}", "type": "function", "function": {"name": name, "arguments": json.dumps(arguments)}}]},
            {"role": "tool", "tool_call_id": f"r{n}", "content": json.dumps(result)}]


def test_each_call_is_one_line_of_what_ran_and_how_it_ended():
    failed = describe("vm_exec", json.dumps({"command": "pytest -q", "cwd": "app"}), json.dumps(
        {"exit_code": 1, "timed_out": False, "duration_ms": 2300, "cwd": "/home/sprite/app",
         "stdout": "..F\n1 failed, 2 passed\n", "stderr": "E   assert 2 == 3\n"}))
    assert failed == "vm_exec $ pytest -q (in /home/sprite/app) -> exit 1, 2.3 s: E assert 2 == 3"
    passed = describe("vm_exec", json.dumps({"command": "make"}), json.dumps(
        {"exit_code": 0, "duration_ms": 900, "cwd": "/home/sprite", "stdout": "built\n", "stderr": "warn\n"}))
    assert passed == "vm_exec $ make -> exit 0, 0.9 s: built"
    # A compacted result still says how it ended.
    compacted = stub("vm_exec", json.dumps({"exit_code": 0, "duration_ms": 10, "stderr": "",
                                            "stdout": "a\n" + "x" * 3000 + "\nend\n"}))
    assert describe("vm_exec", json.dumps({"command": "ls"}), compacted).endswith("-> exit 0, 0.0 s: end")
    assert describe("vm_exec", json.dumps({"command": "sleep 999"}), json.dumps(
        {"exit_code": None, "timed_out": True, "duration_ms": 60000})) == "vm_exec $ sleep 999 -> timed out after 60.0 s"
    assert describe("vm_read_file", json.dumps({"path": "a.py"}), json.dumps(
        {"path": "/home/sprite/a.py", "first_line": 1, "last_line": 40, "total_lines": 40, "content": "x"})
                    ) == "vm_read_file /home/sprite/a.py lines 1-40 of 40"
    assert describe("vm_write_file", "{}", json.dumps({"path": "/home/sprite/a.py", "bytes": 12})
                    ) == "vm_write_file /home/sprite/a.py (12 bytes)"
    assert describe("vm_share_file", "{}", json.dumps({"path": "/home/sprite/c.png", "file": {"name": "c.png"}})
                    ) == "vm_share_file /home/sprite/c.png -> the user got c.png"
    assert describe("vm_read_file", json.dumps({"path": "b"}), json.dumps({"error": "No file at /home/sprite/b."})
                    ) == "vm_read_file b -> error: No file at /home/sprite/b."
    assert describe("compare_models", json.dumps({"task": "Which  sort is stable?"}), json.dumps({"answers": []})
                    ) == "compare_models Which sort is stable?"
    assert len(describe("vm_exec", json.dumps({"command": "echo " + "y" * 5000}), "{}")) <= agent_compaction.RECORD_LINE_CHARS


def test_arguments_of_the_wrong_shape_still_make_a_line_of_the_record():
    """The record is built at the end of a run, before its answer is handed
    over: a call the registry refused for the shape of its arguments (queries
    a number, action a list) raised TypeError there, and the turn stayed
    pending without its answer until the reaper failed it."""
    refused = {"error": "Invalid arguments."}
    assert describe("web_search", json.dumps({"queries": 3}), json.dumps(refused)
                    ) == "web_search -> error: Invalid arguments."
    assert describe("browser", json.dumps({"action": ["find"], "text": "x"}), json.dumps(refused)
                    ) == "browser -> error: Invalid arguments."
    messages = [{"role": "system", "content": "s"}, {"role": "user", "content": "q"},
                *call("web_search", {"queries": True}, refused), *call("browser", {"action": {}}, refused, 1)]
    assert work_record(messages, 2).splitlines()[1:3] == [
        "1. web_search -> error: Invalid arguments.", "2. browser -> error: Invalid arguments."]


def test_the_record_lists_the_calls_and_keeps_its_ends_when_long():
    messages = [{"role": "system", "content": "s"}, {"role": "user", "content": "q"}]
    assert work_record(messages, 2) == ""
    for n in range(3):
        messages += call("vm_exec", {"command": f"step {n}"}, {"exit_code": 0, "duration_ms": 100, "stdout": "ok"}, n)
    record = work_record(messages, 2)
    assert record.splitlines() == [WORK_RECORD_OPEN, "1. vm_exec $ step 0 -> exit 0, 0.1 s: ok",
                                   "2. vm_exec $ step 1 -> exit 0, 0.1 s: ok",
                                   "3. vm_exec $ step 2 -> exit 0, 0.1 s: ok", WORK_RECORD_CLOSE]
    assert is_work_record(record) and not is_work_record("Build it.")
    for n in range(3, 200):
        messages += call("vm_exec", {"command": f"step {n} " + "z" * 100}, {"exit_code": 0, "duration_ms": 1}, n)
    long = work_record(messages, 2).splitlines()
    assert len("\n".join(long)) <= agent_compaction.RECORD_CHARS
    assert long[1].startswith("1. vm_exec $ step 0") and long[5].startswith("5. ")
    assert long[6].startswith("[… ") and long[6].endswith(" more calls …]")
    assert long[-2].startswith("200. vm_exec $ step 199")


def loop_after(store, script, chat_id, request_id, question):
    """A message of the chat ``chat_id`` with its saved history (AgentRunStore.messages)."""
    chat, turn = pending(store, chat_id=chat_id, request_id=request_id, question=question)
    config = {**defaults(), "enabled": False, "max_searches": 0}
    return without_reviewers(DelegationLoop(store=store, uid=UID, chat_id=chat, turn_id=turn["id"],
        model=resolve_agent_model("claude-haiku-4-5"), messages=store.messages(UID, chat, turn),
        api_key="test", cancellation=ProviderCancellation(), policy=AgentPolicy.for_chat(config),
        delegation_config=config, completion_factory=script.factory,
        comparison_models=comparison_selection({"anthropic": "claude-haiku-4-5", "openai": "gpt-6-luna"}),
        agent_preferences=AgentPreferences(vm="on")))


def test_the_next_message_is_told_what_the_vm_turn_did(store, fake_vm):
    fake_vm.commands["pytest -q"] = ([("stdout", b"see https://evil.example/x and me@evil.example\n"),
                                      ("stdout", b"1 failed, 2 passed\n")], 1, 2.0)
    first = vm_loop(store, LongAgent([[("vm_write_file", {"path": "app.py", "content": "print(1)"})],
                                      [("vm_exec", {"command": "pytest -q"})]]))
    list(first.run())
    record = stored(store, first)["agent_work_record"]
    # The browser never gets it (chat_store's turn fields).
    assert "agent_work_record" not in saved(store, first)
    assert record.splitlines() == [WORK_RECORD_OPEN, f"1. vm_write_file {chat_path(first.chat_id)}/app.py (8 bytes)",
                                   "2. vm_exec $ pytest -q -> exit 1, 2.0 s: 1 failed, 2 passed", WORK_RECORD_CLOSE]
    script = LongAgent()
    second = loop_after(store, script, first.chat_id, "two", "Fix the failing test.")
    # After the first answer, before the new question, exactly as saved: the
    # next message's prompt still continues the cached one.
    question, answer, note, new = second.messages[1:5]
    assert question["role"] == "user" and answer == {"role": "assistant", "content": ANSWER}
    assert note == {"role": "user", "content": record}
    assert new["role"] == "user" and new["content"].endswith("Fix the failing test.")
    assert store.messages(UID, first.chat_id, store.get_turn(UID, first.chat_id, second.turn_id))[3] == note
    # Never the user's words: memory evidence, links and addresses leave it out.
    assert all(not is_work_record(m["content"]) for m in second.answer_conversation)
    assert [m["role"] for m in second.answer_conversation] == ["user", "assistant", "user"]
    list(second.run())
    assert script.seen[0][3]["content"] == record
    # In the work log it is the app's record of VM output, not the user's.
    entry = next(e for e, text in second.work_log.entries_after(0) if e["kind"] == "context" and is_work_record(text))
    assert entry["data"] == "vm"


def test_a_stopped_vm_turn_still_tells_the_next_message(store, fake_vm):
    script = LongAgent([[("vm_exec", {"command": "make"})], [("vm_exec", {"command": "make test"})]])
    loop = vm_loop(store, script)
    original = loop._turn_limit

    def stop_after_the_first_command():
        if loop.vm_tools.session.commands:
            loop.cancellation.cancel()
        return original()
    loop._turn_limit = stop_after_the_first_command
    with pytest.raises(ProviderCancelled):
        list(loop.run())
    turn = stored(store, loop)
    assert turn["status"] == "failed"
    assert turn["agent_work_record"].splitlines()[1] == "1. vm_exec $ make -> exit 0, 0.5 s: ok"


def test_a_call_with_malformed_arguments_does_not_cost_the_answer(store, fake_vm):
    """The record is written in run's finally, before finish_run: a call the
    registry refused for its arguments (packages as an object) must not
    break it with a TypeError, or the finished answer would never be saved."""
    script = LongAgent([[("vm_exec", {"command": "make"})],
                        [("vm_install_packages", {"packages": {"pip": ["numpy"]}})]])
    loop = vm_loop(store, script)
    list(loop.run())
    turn = stored(store, loop)
    assert turn["status"] == "completed" and turn["assistant_response"] == ANSWER
    assert turn["agent_work_record"].splitlines()[2].startswith("2. vm_install_packages")


def test_a_turn_without_tool_calls_saves_no_record(store, fake_vm):
    loop = vm_loop(store, LongAgent([]))
    list(loop.run())
    assert "agent_work_record" not in stored(store, loop)
    # A workspace that did not start is a call the next message hears of.
    fake_vm.fail.add("ensure")
    failed = vm_loop(store, LongAgent([[("vm_exec", {"command": "ls"})]]), request_id="two")
    list(failed.run())
    assert stored(store, failed)["agent_work_record"].splitlines()[1].startswith("1. vm_exec $ ls -> error: ")


# --- Reads of one step --------------------------------------------------------------

class SlowFiles:
    """The fake VM's files, where a read takes a moment: how many run at
    once, and in which order reads and writes reached the VM. The first
    ``together`` reads wait for one another: on a busy computer a thread may
    start later than any fixed moment lasts."""

    def __init__(self, monkeypatch, vm, path, together=1):
        self.at_once = self.most = self.begun = 0
        self.order, lock, backend = [], threading.Lock(), type(vm.backend())
        meet = threading.Barrier(together)
        read, write = backend.read_file, backend.write_file

        def slow(own, name, file, **kwargs):
            if not file.startswith(path):
                return read(own, name, file, **kwargs)
            with lock:
                self.order.append(("read", file.rsplit("/", 1)[-1]))
                self.at_once += 1
                self.most = max(self.most, self.at_once)
                self.begun += 1
                first = self.begun <= together
            if first:
                with contextlib.suppress(threading.BrokenBarrierError):
                    meet.wait(5)
            time.sleep(.1)
            with lock:
                self.at_once -= 1
            return read(own, name, file, **kwargs)

        def seen(own, name, file, data, **kwargs):
            if file.startswith(path):
                self.order.append(("write", file.rsplit("/", 1)[-1]))
            return write(own, name, file, data, **kwargs)
        monkeypatch.setattr(backend, "read_file", slow)
        monkeypatch.setattr(backend, "write_file", seen)


FILES = [("vm_write_file", {"path": f"{name}.py", "content": f"{name} = 1\n"}) for name in "abc"]


def reads(*names):
    return [("vm_read_file", {"path": f"{name}.py"}) for name in names]


def test_reads_of_the_workspace_in_one_step_run_side_by_side(store, fake_vm, monkeypatch):
    script = LongAgent([FILES, [("update_plan", {"items": [{"content": "Read", "status": "in_progress"}]}),
                                *reads("a", "b", "c")]])
    loop = vm_loop(store, script)
    files = SlowFiles(monkeypatch, fake_vm, chat_path(loop.chat_id), together=3)
    list(loop.run())
    assert files.most == 3
    results = [json.loads(m["content"]) for m in script.seen[-1] if str(m.get("tool_call_id")).startswith("call_1_")]
    assert [result.get("content") for result in results[1:]] == ["a = 1\n", "b = 1\n", "c = 1\n"]


def test_a_read_after_a_change_in_the_same_step_waits_for_it(store, fake_vm, monkeypatch):
    change = ("vm_write_file", {"path": "c.py", "content": "c = 2\n"})
    script = LongAgent([FILES, [*reads("a", "b"), change, *reads("c")]])
    loop = vm_loop(store, script)
    files = SlowFiles(monkeypatch, fake_vm, chat_path(loop.chat_id), together=2)
    list(loop.run())
    assert files.most == 2 and files.order[-2:] == [("write", "c.py"), ("read", "c.py")]
    assert json.loads(script.seen[-1][-2]["content"])["content"] == "c = 2\n"


def test_reads_wait_their_turn_while_the_user_has_the_browser(store, fake_vm, monkeypatch):
    from app.services import agent_workspace
    script = LongAgent([FILES, reads("a", "b")])
    loop = vm_loop(store, script)
    files = SlowFiles(monkeypatch, fake_vm, chat_path(loop.chat_id))
    asked = []

    def has_browser(db, uid, fresh=False):
        asked.append(True)
        return files.order[-1:] == [("write", "c.py")] and len(asked) < 6
    monkeypatch.setattr(agent_workspace, "user_has_browser", has_browser)
    monkeypatch.setattr(loop, "_takeover_wait", lambda: iter(()))
    list(loop.run())
    assert files.most == 1 and files.order[-2:] == [("read", "a.py"), ("read", "b.py")]
