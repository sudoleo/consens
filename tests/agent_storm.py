"""What goes wrong around the server's own runs, by chance but repeatable.

A seed gives the same row of messages, second tabs, notes, stops, provider
failures, database outages, hard deaths and restarts. Then everything calms
down, the leases run out, the page asks once more, and ``check`` holds what
is left against what must always be true.

test_agent_storm.py runs a few seeds. More of them, by hand:

    AGENT_STORM=100-160 AGENT_STORM_STEPS=40 venv/bin/python -m pytest -q tests/test_agent_storm.py
"""
from datetime import datetime, timedelta, timezone
import json
import random
import sys
import threading
import time
import traceback

from google.api_core.exceptions import ServiceUnavailable
import httpx

from app.api.routers import agent, chat_history
from app.services import agent_background as background_module, agent_live as live_module, agent_quota
from app.services.agent_runtime import AgentCapacity
from app.services.llm.agent_client import AgentCompletion, measured_usage
from app.services.llm.provider_runtime import raise_if_provider_cancelled
from test_agent_runs import AUTH, UID
from test_chat_history import FakeDocumentRef

ANSWER = "Here is the whole answer, one word after the other. " * 8


class Killed(BaseException):
    """The process is gone: nothing of it reaches the database any more."""


class Weather:
    """Stands between the app and its database."""

    def __init__(self, database, monkeypatch):
        self.real = database.run_transaction
        self.until = 0.0
        self.left = None
        self.dead = False
        database.run_transaction = self.run
        read, weather = FakeDocumentRef.get, self

        def get(self, *args, **kwargs):
            # Inside a transaction its own look at the weather counts.
            if kwargs.get("transaction") is None and not args:
                weather.look()
            return read(self, *args, **kwargs)
        monkeypatch.setattr(FakeDocumentRef, "get", get)

    def run(self, operation):
        self.look()
        result = self.real(operation)
        if self.left is not None:
            self.left -= 1
            if self.left <= 0:
                self.dead = True
        # A process that dies here has written and tells nobody.
        if self.dead:
            raise Killed()
        return result

    def look(self):
        if self.dead:
            raise Killed()
        if time.monotonic() < self.until:
            raise ServiceUnavailable("away")


class Storm:
    def __init__(self, seed, api, monkeypatch, *, steps=25):
        self.luck = random.Random(seed)
        self.seed, self.steps, self.patch = seed, steps, monkeypatch
        self.client, self.store, _ = api
        self.weather = Weather(self.store.db, monkeypatch)
        self.chats, self.messages, self.threads, self.row, self.errors = [], [], [], [], []
        self.asked = []
        self.lock = threading.Lock()
        monkeypatch.setattr(agent.limiter, "enabled", False)
        monkeypatch.setattr(agent.api_uid_limiter, "check", lambda *args, **kwargs: None)
        monkeypatch.setattr(AgentCompletion, "stream", self._provider())
        self.boot()

    # --- the process -----------------------------------------------------------------

    def boot(self):
        """A new process: its memory is empty, the database is as it was left."""
        self.weather.dead, self.weather.left = False, None
        self.background, self.live = background_module.AgentBackgroundRuns(), live_module.AgentLiveBuffers()
        self.capacity = AgentCapacity(16)
        self.patch.setattr(background_module, "agent_background", self.background)
        self.patch.setattr(agent, "agent_background", self.background)
        self.patch.setattr(agent, "agent_live", self.live)
        self.patch.setattr(agent, "agent_capacity", self.capacity)

    def restart(self, hard):
        if hard:
            self.weather.dead = True
        else:
            self.background.drain(grace=self.luck.choice([0, .2]), settle=8)
        self.quiet(self.background)
        self.boot()

    def quiet(self, background, seconds=30):
        until = time.monotonic() + seconds
        while background.active():
            if self.weather.dead:
                background.interrupt_all()
            assert time.monotonic() < until, f"a run does not end:\n{_stacks()}"
            time.sleep(.01)

    # --- the provider ----------------------------------------------------------------

    def _provider(storm):  # noqa: N805 - the completion is ``self`` below
        def stream(self, *, model, messages, **kwargs):
            def beat(seconds):
                until = time.monotonic() + seconds
                while time.monotonic() < until:
                    raise_if_provider_cancelled()
                    time.sleep(.005)
            self.usage = measured_usage({"prompt_tokens": 40, "completion_tokens": 20}, model)
            if not self.step_id.startswith("completion:"):
                self.text, self.finish_reason = json.dumps({"marks": []}), "stop"
                yield {"type": "delta", "text": self.text}
                return
            asked = str(next(m["content"] for m in reversed(messages) if m["role"] == "user" and "@" in str(m["content"])))
            word = asked[asked.index("@"):].split()[0]
            with storm.lock:
                storm.asked.append((word, self.step_id))
            if "hangs" in asked:
                beat(60)
            if "breaks" in asked:
                yield {"type": "delta", "text": "Only a "}
                raise httpx.ReadTimeout("gone")
            if "refuses" in asked:
                raise httpx.ConnectError("gone")
            for part in [ANSWER[i:i + 60] for i in range(0, len(ANSWER), 60)]:
                self.text += part
                yield {"type": "delta", "text": part}
                beat(.04 if "slow" in asked else 0)
            self.finish_reason = "stop"
        return stream

    # --- the page --------------------------------------------------------------------

    def ask(self, method, url, **kwargs):
        """The answer, or None when the process went away under it."""
        try:
            return self.client.request(method, url, headers=AUTH, **kwargs)
        except BaseException as exc:  # noqa: BLE001 - the pool may wrap a dead process in a group
            if self.weather.dead or isinstance(exc, (Killed, BaseExceptionGroup)):
                return None
            raise

    def later(self, work, *args):
        def run():
            try:
                work(*args)
            except BaseException as exc:  # noqa: BLE001 - raised again by calm()
                self.errors.append(exc)
        thread = threading.Thread(target=run, daemon=True)
        self.threads.append(thread)
        thread.start()

    def new_chat(self):
        answer = self.ask("POST", "/chats", json={"execution_mode": "agent"})
        if answer is not None and answer.status_code == 201:
            self.chats.append({"id": answer.json()["chat"]["id"], "deleted": False})

    def message(self, chat, words):
        message = {"chat": chat, "id": f"r-{self.seed}-{len(self.messages)}", "text": f"{words} @{len(self.messages)}x",
                   "word": f"@{len(self.messages)}x", "tabs": [], "notes": []}
        self.messages.append(message)
        return message

    def send(self, message, **more):
        body = {"chat_id": message["chat"]["id"], "question": message["text"], "client_request_id": message["id"],
                "bookmark_id": f"b_{message['chat']['id'][:12]}", **more}
        answer = self.ask("POST", "/agent", json=body)
        if answer is None:
            return None
        tab = {"status": answer.status_code, "frames": _frames(answer.text)}
        if not tab["frames"]:
            tab["body"] = answer.json()
        message["tabs"].append(tab)
        return tab

    def note(self, message, note):
        for _ in range(3):
            answer = self.ask("POST", f"/agent/chats/{message['chat']['id']}/requests/{message['id']}/notes",
                              json={"text": note["text"], "note_id": note["id"]})
            if answer is not None and answer.status_code < 500:
                note["taken"] = answer.status_code == 200
                return
            time.sleep(.05)

    # --- the row ---------------------------------------------------------------------

    def step(self):
        luck, chats = self.luck, [chat for chat in self.chats if not chat["deleted"]]
        kind = luck.choice(["chat"] + ["send"] * 7 + ["double"] * 2 + ["note"] * 3 + ["stop"] * 2 + ["recover"] * 2
                           + ["delete", "outage", "outage", "outage", "kill", "kill_at", "kill_at", "restart"])
        self.row.append(kind)
        running = [message for message in self.messages[-4:]]
        if kind == "chat":
            self.new_chat()
        elif kind in {"send", "double"} and chats:
            message = self.message(luck.choice(chats), luck.choice(["quick", "slow", "slow", "slow", "breaks", "refuses", "hangs"]))
            for _ in range(2 if kind == "double" else 1):
                self.later(self.send, message)
        elif kind == "note" and running:
            message = luck.choice(running)
            note = {"id": f"{luck.getrandbits(48):012x}", "text": f"note{luck.getrandbits(40)}", "taken": None}
            message["notes"].append(note)
            self.later(self.note, message, note)
        elif kind == "stop" and running:
            message = luck.choice(running)
            self.later(self.ask, "POST", f"/agent/chats/{message['chat']['id']}/requests/{message['id']}/stop")
        elif kind == "recover" and running:
            self.later(lambda message: self.send(message, recover_only=True), luck.choice(running))
        elif kind == "delete" and len(chats) > 1:
            chat = luck.choice(chats)
            chat["deleted"] = True
            self.later(self.ask, "DELETE", f"/chats/{chat['id']}")
        elif kind == "outage":
            self.weather.until = time.monotonic() + luck.choice([.05, .3, 1, 2])
        elif kind == "kill":
            self.restart(hard=True)
        elif kind == "kill_at":
            self.weather.left = luck.randint(1, 12)
        elif kind == "restart":
            self.restart(hard=False)

    def run(self):
        for _ in range(2):
            self.new_chat()
        for _ in range(self.steps):
            if self.weather.dead:
                self.restart(hard=True)
            self.step()
            time.sleep(self.luck.choice([0, .01, .05, .15]))
        self.calm()
        self.check()

    def calm(self):
        """The weather clears; hanging answers are stopped as a person would."""
        if self.weather.dead:
            self.restart(hard=True)
        self.weather.left, self.weather.until = None, 0.0
        for message in self.messages:
            if "hangs" in message["text"]:
                self.ask("POST", f"/agent/chats/{message['chat']['id']}/requests/{message['id']}/stop")
        for thread in self.threads:
            thread.join(40)
            assert not thread.is_alive(), f"a request never ends:\n{_stacks()}"
        self.quiet(self.background)
        self.expire()
        for error in self.errors:
            raise error

    def expire(self):
        """Six minutes later."""
        for data in list(self.store.db.documents.values()):
            for name in ("lease_until", "agent_lock_until"):
                if isinstance(data.get(name), datetime):
                    data[name] -= timedelta(minutes=6)
            if isinstance(data.get("leases"), dict):
                data["leases"] = {key: until - timedelta(minutes=6) for key, until in data["leases"].items()}

    # --- what must be true --------------------------------------------------------------

    def check(self):
        for message in self.messages:
            chat = message["chat"]
            turns = [turn for turn in self.store.db.turns(UID, chat["id"]).values()
                     if turn.get("client_request_id") == message["id"]]
            label = f"{message['text']} {[(tab['status'], tab['frames'][-1][0] if tab['frames'] else tab['body'].get('code')) for tab in message['tabs']]}"
            if chat["deleted"]:
                continue
            assert len(turns) <= 1, f"{label} is there {len(turns)} times"
            steps = [step for word, step in self.asked if word == message["word"]]
            assert len(steps) == len(set(steps)), f"{label}: a step went out twice"
            assert not steps or turns, f"{label} went out and is not there"
            if not turns:
                assert not any(tab["frames"] for tab in message["tabs"]), f"{label}: accepted and lost"
                continue
            tab = self.send(message, recover_only=True)
            assert tab["status"] == 200, f"{label}: after everything {tab.get('body')}"
            turn = tab["body"]["turn"]
            assert turn["status"] in {"completed", "failed"}, label
            assert (turn.get("agent_review") or {}).get("status") not in {"required", "running"}, f"{label}: a review runs for ever"
            for seen in message["tabs"][:-1]:
                kind, data = seen["frames"][-1] if seen["frames"] else ("", {})
                shown = data.get("turn") or (data.get("saved_answer") or {}).get("turn")
                if kind in {"final", "error"} and shown:
                    assert (shown["status"], shown.get("consensus")) == (turn["status"], turn.get("consensus")), f"{label}: the page saw another end"
                if kind == "final":
                    assert turn["consensus"] == ANSWER.strip() or turn["consensus"] == ANSWER, label
        for chat in self.chats:
            if chat["deleted"]:
                continue
            last = self.message(chat, "quick")
            tab = self.send(last)
            assert tab["frames"] and tab["frames"][-1][0] == "final", f"the chat is stuck: {tab}"
        budget = agent_quota.snapshot(self.store.db, UID)
        assert budget["reserved"] == 0, f"{budget['reserved']} stay reserved"
        active = self.store.active_ref(UID).get().to_dict() or {}
        assert not active.get("leases"), "a lease is left over"
        self.quiet(self.background)
        with self.capacity._slots._cond:
            assert self.capacity._slots._value == 16, "a place is not given back"


def _frames(text):
    frames = []
    for block in text.split("\n\n"):
        lines = dict(line.split(": ", 1) for line in block.splitlines() if ": " in line and not line.startswith(":"))
        if "event" in lines and "data" in lines:
            frames.append((lines["event"], json.loads(lines["data"])))
    return frames


def _stacks():
    """Where every thread of this process stands."""
    names = {thread.ident: thread.name for thread in threading.enumerate()}
    return "\n".join(f"{names.get(ident)}: " + " > ".join(f"{part.name}:{part.lineno}" for part in traceback.extract_stack(frame)[-7:])
                     for ident, frame in sys._current_frames().items() if frame.f_code.co_name != "_worker" and names.get(ident) != "MainThread")
