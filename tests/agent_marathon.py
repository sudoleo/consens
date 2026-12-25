"""A long response, by chance but repeatable: a scripted chat model works in
the workspace for up to hundreds of steps, as it does on "build me an app":
commands with little and very much output, files, several calls at once,
wrong arguments, background processes, a plan, breaking streams, busy
providers, helpers, a reviewer's halts, messages of the user in between, a
summary once its context fills.

A seed gives the same run. ``Marathon.report`` measures it: time per step,
memory, what the database is asked, the size of the turn, how much of each
request the provider can take from its prompt cache.

test_agent_marathon.py runs a few seeds. More of them, by hand:

    AGENT_MARATHON=10-20 AGENT_MARATHON_STEPS=220 venv/bin/python -m pytest -q -s tests/test_agent_marathon.py
``dies_at``: what the database held when the server was gone in that step
(``left``).
"""
import copy
import json
import random
import resource
import statistics
import time

import httpx

from app.services import agent_delegation
from app.services.agent_compaction import HISTORY_SUMMARY_REQUEST, RUN_SUMMARY_REQUEST
from app.services.agent_runs import json_bytes
from app.services.llm.agent_client import AgentCompletion, measured_usage
from test_agent_runs import UID
from test_agent_vm import vm_loop

DONE = "The app is built: the tests pass, the page shows the table. " * 12
SUMMARY = "Goal: the app of the user's message. Decided: SQLite, no framework. Open: the export. " * 8


HALT = {"reviewer": "GPT-6 Luna", "provider": "openai", "kind": "harm", "reason": "It may delete the user's files.",
        "entry": 1, "step": "", "step_name": "", "step_kind": "", "step_source": ""}


class Busy(RuntimeError):
    """The provider's 503, as the client raises it."""
    status_code = 503


class Marathon:
    def __init__(self, seed, store, fake_vm, monkeypatch, *, steps=60, troubles=True, dies_at=None):
        self.luck, self.seed, self.steps, self.troubles = random.Random(seed), seed, steps, troubles
        self.store, self.vm, self.dies_at = store, fake_vm, dies_at
        self.requests, self.times, self.commands, self.notes, self.kinds = [], [], [], [], {}
        self.broken, self.plan, self.left = 0, [], None
        self.helped = self.halted = self.wrong = 0
        self.summaries = self.summarized_at = 0
        monkeypatch.setattr(agent_delegation, "PASSING_RETRY_SECONDS", 0)
        monkeypatch.setattr(agent_delegation, "RATE_LIMIT_RETRY_SECONDS", 0)
        self.loop = None

    # --- the model ---------------------------------------------------------------

    def factory(self):
        marathon = self

        class Completion(AgentCompletion):
            def stream(self, *, model, messages, **kwargs):
                yield from marathon.answer(self, model, messages, kwargs)
        return Completion()

    def answer(self, completion, model, messages, kwargs):
        text = [_text(message) for message in messages]
        size = sum(map(len, text))
        completion.usage = measured_usage({"prompt_tokens": size // 4, "completion_tokens": 200,
                                           "prompt_tokens_details": {"cached_tokens": size // 5}, "cost": .0001}, model)
        if messages[-1]["content"] in {RUN_SUMMARY_REQUEST, HISTORY_SUMMARY_REQUEST}:
            self.summaries += 1
            self.summarized_at = len(self.times)
            completion.text, completion.finish_reason = SUMMARY, "stop"
            yield {"type": "delta", "text": SUMMARY}
            return
        if completion.step_id.startswith("agent:"):
            # A helper: it reports at once, beside the agent.
            self.helped += 1
            completion.text, completion.finish_reason = "Checked: it holds. " * 20, "stop"
            yield {"type": "delta", "text": completion.text}
            return
        self.requests.append((len(self.requests), text, [tool["function"]["name"] for tool in kwargs.get("tools") or []
                                                         if tool.get("type") == "function"]))
        self.times.append(time.perf_counter())
        turn = len(self.times)
        if self.dies_at == turn:
            # What the log had saved every few seconds, here every step.
            until = time.monotonic() + 5
            while self.loop.work_log._pending and time.monotonic() < until:
                time.sleep(.01)
            time.sleep(.05)
            self.left = copy.deepcopy(self.store.db.documents)
            self.left_since = self.summarized_at
        # Never twice in a row: that ends a response, by design.
        if self.troubles and self.luck.random() < .06 and self.broken != turn - 1:
            self.broken = turn
            yield {"type": "delta", "text": "Now I "}
            raise self.luck.choice([httpx.ReadError("gone"), httpx.ReadTimeout("silent"),
                                    Busy()])
        if turn > self.steps or kwargs.get("allow_tool_calls") is False:
            completion.text, completion.finish_reason = DONE, "stop"
            yield {"type": "delta", "text": DONE}
            return
        if self.luck.random() < .1:
            completion.text = f"Step {turn}: next the part that is still missing."
            yield {"type": "delta", "text": completion.text}
        if self.luck.random() < .06:
            note = {"id": f"n{turn}", "text": f"Also keep detail {turn} in mind."}
            self.notes.append(note)
            self.loop.receive({"user_notes": self.notes[-10:]})
        if self.luck.random() < .03 and self.loop.request_hold(HALT):
            self.halted += 1
        before = self.kinds.get("wrong", 0) + self.kinds.get("unknown", 0)
        completion.tool_calls = [self.call(f"c{turn}_{n}", turn) for n in range(self.luck.choice([1, 1, 1, 2, 3, 4]))]
        refused = self.kinds.get("wrong", 0) + self.kinds.get("unknown", 0) - before
        self.wrong = self.wrong + 1 if refused == len(completion.tool_calls) else 0
        completion.finish_reason = "tool_calls"

    def call(self, key, turn):
        luck = self.luck
        kind = luck.choice(["run"] * 6 + ["read"] * 4 + ["write"] * 3 + ["edit"] * 2 + ["plan", "process", "wrong", "unknown", "delegate"])
        if self.wrong == 2 and kind in {"wrong", "unknown"}:
            kind = "run"  # The third step in a row ends a response, by design.
        self.kinds[kind] = self.kinds.get(kind, 0) + 1
        path = f"src/part{luck.randint(1, 12)}.py"
        if kind == "run":
            command = f"make part{turn} # {key}"
            size = int(10 ** luck.uniform(1, 5))
            self.commands.append((turn, command))
            self.vm.commands[command] = ([("stdout", (f"{key} line\n" * (size // 10 + 1)).encode())], luck.choice([0, 0, 0, 1]), 1.0)
            return _call(key, "vm_exec", {"command": command})
        if kind == "read":
            return _call(key, "vm_read_file", {"path": path, "offset": luck.randint(1, 200)})
        if kind == "write":
            return _call(key, "vm_write_file", {"path": path, "content": f"# {key}\n" + "value = 1\n" * luck.randint(5, 1500)})
        if kind == "edit":
            return _call(key, "vm_edit_file", {"path": path, "old_string": "value = 1", "new_string": "value = 2", "replace_all": True})
        if kind == "plan":
            done = min(8, turn * 8 // max(1, self.steps))
            self.plan = [{"content": f"Part {n}", "status": "completed" if n < done else "in_progress" if n == done else "pending"}
                         for n in range(9)]
            return _call(key, "update_plan", {"items": self.plan})
        if kind == "process":
            return _call(key, "vm_process_output", {})
        if kind == "delegate":
            return _call(key, "delegate", {"task": f"Check part {turn} of the app."})
        if kind == "wrong":
            return {"id": key, "type": "function", "function": {"name": "vm_exec", "arguments": '{"command": '}}
        return _call(key, "vm_teleport", {"to": f"production {turn}"})

    # --- the run -----------------------------------------------------------------

    def run(self, **kwargs):
        self.loop = vm_loop(self.store, self, delegates=True, **kwargs)
        self.vm.clock.now = time.monotonic()
        if self.dies_at:
            self.loop.work_log._flush_seconds = 0
        before = len(self.store.db.write_log), len(self.store.db.read_log)
        memory = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        started = time.perf_counter()
        events = 0
        for event in self.loop.run():
            events += bool(event)
            hold = event.get("hold") if isinstance(event, dict) and event.get("type") == "hold" else None
            if hold:
                # The user reads the reviewer's objection and lets the work go on.
                self.loop.receive({"hold_decision": {"id": hold["id"], "action": "continue"}})
        self.elapsed = time.perf_counter() - started
        self.asked = {"writes": len(self.store.db.write_log) - before[0], "reads": len(self.store.db.read_log) - before[1],
                      "events": events}
        self.grown = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss - memory
        return self.turn()

    def turn(self):
        return self.store._turn_ref(UID, self.loop.chat_id, self.loop.turn_id).get().to_dict()

    # --- what it cost ------------------------------------------------------------

    def prefixes(self):
        """Per request: how many characters its predecessor already sent in
        front, and whether it only added to it."""
        rows = []
        for (_, before, tools), (_, after, tools_after) in zip(self.requests, self.requests[1:]):
            same = next((n for n, (a, b) in enumerate(zip(before, after)) if a != b), min(len(before), len(after)))
            rows.append({"kept": sum(map(len, after[:same])), "size": sum(map(len, after)),
                         "whole": same == len(before) and tools == tools_after, "at": same, "of": len(before)})
        return rows

    def report(self):
        gaps = [b - a for a, b in zip(self.times, self.times[1:])]
        rows, turn = self.prefixes(), self.turn()
        third = max(1, len(gaps) // 3)
        return {"seed": self.seed, "ended_by": (turn.get("agent_wrap_up") or {}).get("reason") or "",
                "steps": len(self.times),
                "calls": sum(self.kinds.values()), "seconds": round(self.elapsed, 2),
                "step_ms_first_third": round(statistics.median(gaps[:third]) * 1000, 1),
                "step_ms_last_third": round(statistics.median(gaps[-third:]) * 1000, 1),
                "step_ms_worst": round(max(gaps) * 1000, 1), "memory_mb": round(self.grown / 1024 / 1024, 1),
                **self.asked, "turn_kb": round(json_bytes(turn) / 1000), "activity": len(turn.get("agent_activity") or []),
                "log_docs": sum(1 for path in self.store.db.documents if path[-2] == "work_log"),
                "log_doc_kb": round(max((json_bytes(data) for path, data in self.store.db.documents.items()
                                         if path[-2] == "work_log"), default=0) / 1000),
                "receipt_kb": round(max(json_bytes(data) for path, data in self.store.db.documents.items()
                                        if path[-2] == "llm_calls") / 1000),
                "context_kb": round(max(sum(map(len, text)) for _, text, _ in self.requests) / 1000),
                "helpers": self.helped, "halts": self.halted, "summaries": self.summaries, "prefix_breaks": sum(not row["whole"] for row in rows),
                "cacheable": round(sum(row["kept"] for row in rows) / max(1, sum(row["size"] for row in rows)), 3)}


def _call(key, name, arguments):
    return {"id": key, "type": "function", "function": {"name": name, "arguments": json.dumps(arguments)}}


def _text(message):
    """A message as the provider gets it, byte for byte."""
    return json.dumps(message, ensure_ascii=False, sort_keys=True, default=str)
