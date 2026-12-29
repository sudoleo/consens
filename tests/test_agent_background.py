"""Agent turns run independently of their connection (app.services.agent_background)."""
from __future__ import annotations

import asyncio
import json
import threading
import time

import anyio
import pytest
from starlette.requests import Request

from app.api.routers import agent
from app.services.agent_live import AgentLiveBuffers
from app.services.agent_runtime import AgentCapacity, AgentStreamingResponse
from app.services.llm.agent_client import AgentCompletion
from app.services.llm.provider_runtime import ProviderCancellation, ProviderCancelled
from test_agent_runs import AUTH, UID, api, receipt, store  # noqa: F401 (fixtures)

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")


@pytest.fixture
def runs(_fresh_agent_background):
    return _fresh_agent_background


@pytest.fixture
def live(monkeypatch):
    buffers = AgentLiveBuffers()
    monkeypatch.setattr(agent, "agent_live", buffers)
    return buffers


class Gate:
    """A provider call that streams one chunk, then waits for the test.

    It ends like a real provider call when the run is cancelled (Stop,
    shutdown), so the producer can settle and save.
    """

    def __init__(self, monkeypatch):
        self.open = threading.Event()
        self.entered = threading.Event()
        self.cancellations = []
        self.calls = 0
        created = self.cancellations

        class Recorded(ProviderCancellation):
            def __init__(self):
                super().__init__()
                created.append(self)

        monkeypatch.setattr(agent, "ProviderCancellation", Recorded)
        gate = self

        def stream(completion, **kwargs):
            gate.calls += 1
            value = receipt()
            completion.__dict__.update(value.__dict__)
            yield {"type": "delta", "text": completion.text}
            gate.entered.set()
            while not gate.open.wait(0.01):
                if gate.cancellations and gate.cancellations[-1].cancelled:
                    raise ProviderCancelled("Provider request cancelled")

        monkeypatch.setattr(AgentCompletion, "stream", stream)


def _request():
    return Request({"type": "http", "headers": [(b"authorization", b"Bearer verified")], "client": ("test", 123)})


def _chat(client):
    return client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]


def _start(client, request_id, bookmark="bm1"):
    chat_id = _chat(client)
    payload = agent.AgentRequest(chat_id=chat_id, question="Hi", client_request_id=request_id, bookmark_id=bookmark)
    return chat_id, agent.run_agent.__wrapped__(_request(), payload)


def _idle(runs, timeout=10):
    deadline = time.monotonic() + timeout
    while runs.active():
        assert time.monotonic() < deadline, "the background run did not end"
        time.sleep(0.01)


def _turn(store, chat_id):
    return store.list_turns(UID, chat_id)["turns"][0]


def _terminal(live, chat_id, request_id):
    events = live.read(UID, chat_id, request_id)["events"]
    return [event for event in events if event["type"] in {"final", "error"}]


def test_a_response_nobody_reads_still_finishes_and_saves(api, runs, live, monkeypatch):
    client, store, calls = api
    capacity = AgentCapacity(1)
    monkeypatch.setattr(agent, "agent_capacity", capacity)
    chat_id, response = _start(client, "unread")
    assert isinstance(response, AgentStreamingResponse)
    _idle(runs)
    assert len(calls) == 1
    assert _turn(store, chat_id)["status"] == "completed"
    assert store.db.collection("users").document(UID).collection("bookmarks").document("bm1").get().exists
    assert [event["type"] for event in _terminal(live, chat_id, "unread")] == ["final"]
    capacity.acquire().release()


def test_closing_the_response_mid_run_does_not_stop_it(api, runs, live, monkeypatch):
    client, store, _ = api
    gate = Gate(monkeypatch)
    chat_id, response = _start(client, "leaves")
    assert gate.entered.wait(5)

    async def read_then_leave():
        chunks = []
        iterator = response.body_iterator
        with anyio.fail_after(5):
            async for chunk in iterator:
                chunks.append(chunk)
                if "event: accepted" in chunk:
                    break
        await iterator.aclose()
        return chunks

    chunks = anyio.run(read_then_leave)
    assert chunks[0].startswith(":") and any("event: accepted" in chunk for chunk in chunks)
    assert runs.active() == 1  # The reader left; the run did not.
    gate.open.set()
    _idle(runs)
    assert _turn(store, chat_id)["status"] == "completed"
    # A browser that reconnects reads the rest, including the answer.
    data = client.get(f"/agent/chats/{chat_id}/live", params={"request_id": "leaves", "after": 2}, headers=AUTH).json()
    assert data["known"] is True and data["done"] is True and data["events"][-1]["type"] == "final"


def test_rejoin_during_a_tool_step_then_beyond_the_window_and_after_expiry(api, runs, monkeypatch):
    from app.services.agent_answer_mode import ANSWER_HOLD_CHARS
    from app.services.agent_live import ENDED_TTL_SECONDS

    client, store, calls = api
    now = 1000
    buffers = AgentLiveBuffers(max_events=3, clock=lambda: now)
    monkeypatch.setattr(agent, "agent_live", buffers)
    # An asynchronous quota update between the final three deltas would
    # move the reset boundary off the last tool card.
    quota_frames = agent.quota_frames
    monkeypatch.setattr(agent, "quota_frames", lambda allowances, **_: quota_frames(allowances, wait=True))
    provider = AgentCompletion.stream
    prefix = "Start " + "x" * ANSWER_HOLD_CHARS
    checkpoints = [(threading.Event(), threading.Event()) for _ in range(3)]

    def pause(index):
        ready, proceed = checkpoints[index]
        ready.set()
        assert proceed.wait(10)

    def stream(completion, **kwargs):
        if not completion.step_id.startswith("completion:"):
            yield from provider(completion, **kwargs)
            return
        calls.append(kwargs)
        value = receipt()
        completion.usage, completion.finish_reason = value.usage, value.finish_reason
        completion.text = prefix
        yield {"type": "delta", "text": prefix}
        pause(0)
        yield completion.event("tool", "search", name="web_search", status="running", query="first")
        pause(1)
        yield completion.event("tool", "search", name="web_search", status="succeeded", count=1)
        completion.text += " middle"
        yield {"type": "delta", "text": " middle"}
        yield completion.event("tool", "read", name="read_source", status="succeeded")
        for piece in (" and", " the", " end"):
            completion.text += piece
            yield {"type": "delta", "text": piece}
        pause(2)

    monkeypatch.setattr(AgentCompletion, "stream", stream)
    chat, _response = _start(client, "rejoin")

    def page(after):
        return client.get(f"/agent/chats/{chat}/live", params={"request_id": "rejoin", "after": after}, headers=AUTH).json()

    def checkpoint(index, after):
        ready, proceed = checkpoints[index]
        assert ready.wait(10)
        result = page(after)
        assert not result["done"] and runs.active() == 1
        proceed.set()
        return result

    try:
        first = checkpoint(0, 0)
        assert [e["data"]["text"] for e in first["events"] if e["type"] == "delta"] == [prefix]
        short = checkpoint(1, first["last_seq"])
        assert "reset" not in short
        assert [e["data"]["status"] for e in short["events"] if e["type"] == "activity"] == ["running"]
        long = checkpoint(2, short["last_seq"])
    finally:
        for _, proceed in checkpoints:
            proceed.set()
        _idle(runs)

    reset = long["reset"]
    assert reset["text"] == prefix + " middle"
    cards = [f for f in reset["frames"] if f["type"] == "activity"]
    assert [(f["data"]["name"], f["data"]["status"]) for f in cards] == [
        ("web_search", "succeeded"), ("read_source", "succeeded")]
    assert cards[-1]["seq"] == reset["seq"]
    assert cards[0]["data"]["query"] == "first"
    answer = reset["text"] + "".join(e["data"]["text"] for e in long["events"] if e["type"] == "delta")
    assert answer == prefix + " middle and the end"
    finished = page(long["last_seq"])
    assert finished["done"]
    [final] = [e for e in finished["events"] if e["type"] in ("final", "error")]
    assert final["type"] == "final" and final["data"]["response"] == answer
    now += ENDED_TTL_SECONDS + 1
    assert not page(long["last_seq"])["known"]
    recovered = client.post("/agent", json={"chat_id": chat, "question": "Hi", "client_request_id": "rejoin",
                                            "bookmark_id": "bm1", "recover_only": True}, headers=AUTH).json()
    assert recovered["response"] == answer
    assert [item["name"] for item in recovered["turn"]["agent_activity"] if item["kind"] == "tool"] == [
        "web_search", "read_source", "audit_answer"]
    assert len(calls) == 1 and len(store.list_turns(UID, chat)["turns"]) == 1


def test_stop_by_request_cancels_the_run_and_tells_every_follower(api, runs, live, monkeypatch):
    client, store, _ = api
    gate = Gate(monkeypatch)
    chat_id, _response = _start(client, "stop-me")
    assert gate.entered.wait(5)
    stopped = client.post(f"/agent/chats/{chat_id}/requests/stop-me/stop", headers=AUTH)
    assert stopped.status_code == 200 and stopped.json() == {"status": "stopping"}
    _idle(runs, timeout=3)  # In-process: no wait for the saved-state watcher.
    [terminal] = _terminal(live, chat_id, "stop-me")
    assert terminal["type"] == "error" and terminal["data"]["code"] == "cancelled"
    assert terminal["data"]["recoverable"] is True
    assert _turn(store, chat_id)["status"] == "failed"
    root = store.receipt_ref(UID, chat_id, _turn(store, chat_id)["id"]).get().to_dict()
    assert root["run_status"] == "cancelled" and "running" not in root["step_states"].values()
    assert gate.calls == 1
    # The turn says which control stopped it (daily_chat_review.py reads it).
    stored = _stored_turn(store, chat_id)
    assert stored["stop_source"] == "stop_button" and stored["stop_requested_at"]
    # Stopping again is harmless.
    again = client.post(f"/agent/chats/{chat_id}/requests/stop-me/stop", headers=AUTH)
    assert again.status_code == 200 and again.json() == {"status": "not_running"}


def _message(client, chat_id, request_id, question="And now?", bookmark="bm1"):
    return client.post("/agent", json={"chat_id": chat_id, "question": question, "client_request_id": request_id,
                                       "bookmark_id": bookmark}, headers=AUTH)


@pytest.fixture
def slow_end(monkeypatch):
    """A stopped run is held back before it saves its end, until the test lets it."""
    saved = threading.Event()
    original = agent.AgentRunStore.finish_run

    def finish_run(self, *args, **kwargs):
        saved.wait(5)
        return original(self, *args, **kwargs)
    monkeypatch.setattr(agent.AgentRunStore, "finish_run", finish_run)
    return saved


def test_a_message_right_after_a_stop_waits_for_the_stopped_answer(api, runs, live, monkeypatch, slow_end):
    client, store, _ = api
    gate = Gate(monkeypatch)
    chat_id, _response = _start(client, "stop-me")
    assert gate.entered.wait(5)
    # Still answering: refused at once, as nobody stopped it.
    began = time.monotonic()
    assert _message(client, chat_id, "next").status_code == 409
    assert time.monotonic() - began < 2
    client.post(f"/agent/chats/{chat_id}/requests/stop-me/stop", headers=AUTH)
    threading.Timer(0.4, slow_end.set).start()
    gate.open.set()
    answer = _message(client, chat_id, "next")
    assert answer.status_code == 200 and "event: final" in answer.text
    _idle(runs)
    turns = store.list_turns(UID, chat_id)["turns"]
    assert [(turn["question"], turn["status"]) for turn in turns] == [("Hi", "failed"), ("And now?", "completed")]
    root = store.receipt_ref(UID, chat_id, turns[0]["id"]).get().to_dict()
    assert root["run_status"] == "cancelled" and "running" not in root["step_states"].values()


def test_a_stopped_answer_that_takes_longer_refuses_the_next_message_with_a_code(api, runs, live, monkeypatch, slow_end):
    client, store, _ = api
    gate = Gate(monkeypatch)
    monkeypatch.setattr(agent, "CLOSING_SECONDS", 0.05)
    chat_id, _response = _start(client, "stop-me")
    assert gate.entered.wait(5)
    client.post(f"/agent/chats/{chat_id}/requests/stop-me/stop", headers=AUTH)
    refused = _message(client, chat_id, "next")
    assert refused.status_code == 409 and refused.json()["code"] == "closing" and refused.json()["recoverable"] is False
    # Asked for alone it starts nothing and waits for nobody; nothing of it is there.
    asked = client.post("/agent", json={"chat_id": chat_id, "question": "And now?", "client_request_id": "next",
                                        "bookmark_id": "bm1", "recover_only": True}, headers=AUTH)
    assert asked.status_code == 404
    assert len(store.list_turns(UID, chat_id)["turns"]) == 1 and gate.calls == 1
    slow_end.set()
    _idle(runs)
    gate.open.set()
    assert _message(client, chat_id, "next").status_code == 200


def test_only_a_stopped_run_of_the_same_chat_is_waited_for(runs):
    free = threading.Event()
    for chat, request in (("c", "one"), ("d", "two")):
        runs.start(uid="u", chat_id=chat, request_id=request, turn_id=request, target=lambda: free.wait(5),
                   cancel=lambda: None, interrupt=lambda _: None)
    assert runs.closed("u", "c", "next", 5)
    runs.stop("u", "c", request_id="one")
    assert not runs.closed("u", "c", "next", 0.01)
    assert runs.closed("u", "c", "one", 5) and runs.closed("u", "d", "next", 5) and runs.closed("v", "c", "next", 5)
    free.set()
    assert runs.closed("u", "c", "next", 5)


def test_few_requests_wait_at_once_and_one_of_each_account(runs, monkeypatch):
    """The others hear at once that the answer still ends, so no thread is held."""
    from app.services import agent_background as background
    monkeypatch.setattr(background, "MAX_WAITING", 2)
    free = threading.Event()
    for uid, chat in (("u", "c"), ("u", "d"), ("v", "c"), ("w", "c")):
        runs.start(uid=uid, chat_id=chat, request_id=chat, turn_id=chat, target=lambda: free.wait(5),
                   cancel=lambda: None, interrupt=lambda _: None)
        runs.stop(uid, chat, request_id=chat)
    ends = {}

    def wait(uid):
        ends[uid] = runs.closed(uid, "c", "next", 5)
    waiting = []
    for uid in ("u", "v"):
        waiting.append(threading.Thread(target=wait, args=(uid,)))
        waiting[-1].start()
        if uid == "u":
            until = time.monotonic() + 2
            while not runs._waiting and time.monotonic() < until:
                time.sleep(.005)
            began = time.monotonic()
            # The account's second one, while there is room for another account.
            assert not runs.closed("u", "d", "next", 5) and time.monotonic() - began < 1
    until = time.monotonic() + 2
    while len(runs._waiting) < 2 and time.monotonic() < until:
        time.sleep(.005)
    began = time.monotonic()
    assert not runs.closed("w", "c", "next", 5) and time.monotonic() - began < 1
    # Who has nothing to wait for needs no place.
    assert runs.closed("x", "c", "next", 5)
    free.set()
    for thread in waiting:
        thread.join(5)
    assert ends == {"u": True, "v": True} and not runs._waiting and runs.closed("w", "c", "next", 5)


def _stored_turn(store, chat_id):
    return store._turn_ref(UID, chat_id, _turn(store, chat_id)["id"]).get().to_dict()


def test_a_stop_after_the_answer_leaves_no_stop_mark(api, runs, live):
    client, store, _ = api
    chat_id, _response = _start(client, "done")
    _idle(runs)
    assert client.post(f"/agent/chats/{chat_id}/requests/done/stop", headers=AUTH).json() == {"status": "not_running"}
    # The answer had finished before the Stop came: no Stop of the turn.
    store.note_stop(UID, chat_id, _turn(store, chat_id)["id"], "stop_button")
    assert "stop_source" not in _stored_turn(store, chat_id)
    with pytest.raises(ValueError):
        store.note_stop(UID, chat_id, _turn(store, chat_id)["id"], "reload")


def test_deleting_the_chat_ends_its_running_response_at_once(api, runs, live, monkeypatch):
    """A temporary chat left mid-answer, a chat deleted: the run in this
    process ends now, not at its watcher's next look, which comes every
    WATCH_SECONDS = 10."""
    from app.api.routers import chat_history
    monkeypatch.setattr(chat_history, "_chat_uid", lambda request, *args: UID)
    monkeypatch.setattr(chat_history, "_store", lambda: store)
    client, store, _ = api
    gate = Gate(monkeypatch)
    chat_id, _response = _start(client, "delete-me")
    assert gate.entered.wait(5)
    # Another chat's deletion leaves it alone.
    assert runs.stop_chat(UID, "f" * 32) == 0 and runs.running(UID, chat_id, "delete-me")
    started = time.monotonic()
    assert client.delete(f"/chats/{chat_id}", headers=AUTH).status_code == 200
    deadline = time.monotonic() + 3
    while runs.running(UID, chat_id, "delete-me"):
        assert time.monotonic() < deadline, "the deleted chat's run did not end"
        time.sleep(0.01)
    assert time.monotonic() - started < 3


def test_deleting_a_chat_from_the_sidebar_ends_its_running_response_at_once(api, runs, live, monkeypatch):
    """The sidebar deletes through DELETE /bookmark, which
    tombstones the chat itself (request_chat_deletion, then the cascade);
    the stop sits there, before the cascade removes files and folders."""
    client, store, _ = api
    gate = Gate(monkeypatch)
    chat_id, _response = _start(client, "sidebar")
    assert gate.entered.wait(5)
    store.request_chat_deletion(UID, chat_id)
    deadline = time.monotonic() + 3
    while runs.running(UID, chat_id, "sidebar"):
        assert time.monotonic() < deadline, "the deleted chat's run did not end"
        time.sleep(0.01)


@pytest.mark.parametrize("outage", [None, "before", "after"])
def test_a_stop_that_overtakes_its_request_keeps_it_from_starting(api, runs, live, monkeypatch, outage):
    from google.api_core.exceptions import ServiceUnavailable
    from app.services import agent_delegation

    client, store, calls = api
    commit, attempts = store.db.run_transaction, []

    def interrupted(operation):
        if "release_unclaimed" in operation.__qualname__:
            attempts.append(True)
            if outage and len(attempts) == 1:
                if outage == "after":
                    commit(operation)
                raise ServiceUnavailable("away")
        return commit(operation)

    monkeypatch.setattr(agent_delegation, "RECEIPT_RETRY_SECONDS", .001)
    monkeypatch.setattr(store.db, "run_transaction", interrupted)
    chat_id = _chat(client)
    early = client.post(f"/agent/chats/{chat_id}/requests/early/stop", headers=AUTH)
    assert early.status_code == 200 and early.json() == {"status": "not_running"}
    payload = {"chat_id": chat_id, "question": "Hi", "client_request_id": "early", "bookmark_id": "bm1"}
    response = client.post("/agent", json=payload, headers=AUTH)
    assert response.status_code == 409 and response.json()["code"] == "cancelled"
    assert not calls and runs.active() == 0
    assert _turn(store, chat_id)["status"] == "failed"
    assert len(attempts) == (2 if outage else 1)
    assert next(iter(store.db.turns(UID, chat_id).values()))["agent_failure"]["code"] == "cancelled"
    # The marker is used up: a new request identity runs normally.
    retry = client.post("/agent", json={**payload, "client_request_id": "early-2"}, headers=AUTH)
    assert "event: final" in retry.text and len(calls) == 1


def test_stop_validates_its_path_and_owner(api, runs):
    client, _store, _ = api
    chat_id = _chat(client)
    assert client.post("/agent/chats/not-a-chat/requests/x/stop", headers=AUTH).status_code == 404
    assert client.post(f"/agent/chats/{chat_id}/requests/bad%20id!/stop", headers=AUTH).status_code == 404
    assert client.post(f"/agent/chats/{chat_id}/requests/x/stop").status_code == 401


def test_another_account_cannot_stop_a_run(api, runs, live, monkeypatch):
    client, store, _ = api
    gate = Gate(monkeypatch)
    chat_id, _response = _start(client, "mine")
    assert gate.entered.wait(5)
    other = client.post(f"/agent/chats/{chat_id}/requests/mine/stop", headers={"Authorization": "Bearer other"})
    assert other.status_code == 200 and other.json()["status"] == "not_running"
    assert runs.active() == 1 and not gate.cancellations[-1].cancelled
    gate.open.set()
    _idle(runs)
    assert _turn(store, chat_id)["status"] == "completed"


def test_turn_stop_cancels_a_run_of_this_process_at_once(api, runs, live, monkeypatch):
    client, store, _ = api
    gate = Gate(monkeypatch)
    chat_id, _response = _start(client, "sidebar")
    assert gate.entered.wait(5)
    turn_id = _turn(store, chat_id)["id"]
    assert client.post(f"/agent/chats/{chat_id}/turns/{turn_id}/stop", headers=AUTH).status_code == 200
    _idle(runs, timeout=2)
    assert _turn(store, chat_id)["status"] == "failed"
    # The sidebar also stops the request right after: its own Stop counts.
    client.post(f"/agent/chats/{chat_id}/requests/sidebar/stop", headers=AUTH)
    assert _stored_turn(store, chat_id)["stop_source"] == "agents_sidebar"


def test_shutdown_refuses_new_turns_and_saves_interrupted_ones(api, runs, live, monkeypatch):
    client, store, calls = api
    gate = Gate(monkeypatch)
    chat_id, _response = _start(client, "restart")
    assert gate.entered.wait(5)
    runs.begin_shutdown(grace=0.05)
    payload = {"chat_id": _chat(client), "question": "Hi", "client_request_id": "late", "bookmark_id": "bm2"}
    refused = client.post("/agent", json=payload, headers=AUTH)
    assert refused.status_code == 503 and refused.headers["retry-after"] == "5"
    assert runs.drain(grace=0.05, settle=5) == 0
    [terminal] = _terminal(live, chat_id, "restart")
    assert terminal["type"] == "error" and terminal["data"]["code"] == "run_interrupted"
    assert "server restarted" in terminal["data"]["error"]
    turn = store.get_turn(UID, chat_id, _turn(store, chat_id)["id"])
    # The saved turn says why it is incomplete, and its usage is settled.
    assert turn["status"] == "failed" and turn["agent_failure"]["code"] == "run_interrupted"
    root = store.receipt_ref(UID, chat_id, turn["id"]).get().to_dict()
    assert "running" not in root["step_states"].values()
    assert store.db.collection("users").document(UID).collection("bookmarks").document("bm1").get().exists
    assert gate.calls == 1


def test_drain_lets_a_running_turn_finish_within_the_grace(api, runs, live, monkeypatch):
    client, store, _ = api
    gate = Gate(monkeypatch)
    chat_id, _response = _start(client, "finishes")
    assert gate.entered.wait(5)
    threading.Timer(0.2, gate.open.set).start()
    assert runs.drain(grace=5, settle=1) == 0
    assert _turn(store, chat_id)["status"] == "completed"
    assert [event["type"] for event in _terminal(live, chat_id, "finishes")] == ["final"]


def test_drain_without_runs_returns_at_once(runs):
    started = time.monotonic()
    assert runs.drain(grace=30, settle=30) == 0
    assert time.monotonic() - started < 1
    assert runs.shutting_down


def test_registry_refuses_duplicates_and_forgets_finished_runs(runs):
    from app.services.agent_background import AgentRunDuplicate, AgentRunStopped
    release = threading.Event()
    common = dict(uid="u", chat_id="c" * 32, request_id="r", turn_id="t", cancel=release.set, interrupt=lambda _: release.set())
    first = runs.start(target=lambda: release.wait(5), **common)
    with pytest.raises(AgentRunDuplicate):
        runs.start(target=lambda: None, **common)
    assert runs.running("u", "c" * 32, "r")
    assert runs.stop("u", "c" * 32, request_id="r") is True
    assert first.finished.wait(5) and runs.active() == 0
    # A stop for something that is not running blocks exactly that request once.
    assert runs.stop("u", "c" * 32, request_id="r") is False
    with pytest.raises(AgentRunStopped):
        runs.start(target=lambda: None, **common)
    done = runs.start(target=lambda: None, **common)
    assert done.finished.wait(5)


def test_stop_markers_expire_and_are_bounded():
    from app.services.agent_background import AgentBackgroundRuns

    class Clock:
        now = 0.0

        def __call__(self):
            return self.now

    clock = Clock()
    runs = AgentBackgroundRuns(clock=clock, stop_ttl=10, max_stops=2)
    for request in ("a", "b", "c"):
        runs.stop("u", "c", request_id=request)
    assert list(runs._stops) == [("u", "c", "b"), ("u", "c", "c")]
    clock.now = 11
    finished = runs.start(uid="u", chat_id="c", request_id="b", turn_id="t", target=lambda: None,
                          cancel=lambda: None, interrupt=lambda _: None)
    assert finished.finished.wait(5)


def test_a_crashing_target_is_logged_and_forgotten(runs, caplog):
    def boom():
        raise RuntimeError("synthetic")
    run = runs.start(uid="u", chat_id="c", request_id="r", turn_id="t", target=boom,
                     cancel=lambda: None, interrupt=lambda _: None)
    assert run.finished.wait(5)
    assert runs.active() == 0 and "Agent background run crashed" in caplog.text


def test_sigterm_starts_the_drain_and_keeps_uvicorns_handler(monkeypatch):
    import main
    installed, previous_calls = {}, []
    monkeypatch.setattr(main.signal, "getsignal", lambda sig: lambda signum, frame: previous_calls.append(signum))
    monkeypatch.setattr(main.signal, "signal", lambda sig, handler: installed.setdefault(sig, handler))
    began = []
    monkeypatch.setattr(main.agent_background, "begin_shutdown", lambda: began.append(True))

    async def scenario():
        main._drain_agent_runs_on_sigterm()
        installed[main.signal.SIGTERM](main.signal.SIGTERM, None)
        await asyncio.sleep(0)
        await asyncio.sleep(0)

    asyncio.run(scenario())
    assert previous_calls == [main.signal.SIGTERM] and began == [True]


def test_tail_streams_frames_until_the_end_and_resets_a_late_reader():
    buffers = AgentLiveBuffers(max_events=3)
    run = buffers.open("u", "c", "r")
    buffers.record(run, "accepted", {"turn_id": "t"})
    for text in ("one ", "two ", "three ", "four"):
        buffers.record(run, "delta", {"text": text})
    buffers.finish(run)

    async def collect(after):
        return [chunk async for chunk in buffers.tail_sse(run, after, lead=": pad\n\n", interval=0.001)]

    chunks = anyio.run(collect, 0)
    assert chunks[0] == ": pad\n\n"
    # seq 1 (accepted) and 2 ("one ") were dropped: the reader gets the
    # lasting frame (accepted), the text they produced, then every retained frame.
    assert chunks[1] == 'id: 1\nevent: accepted\ndata: {"turn_id": "t"}\n\n'
    assert chunks[2] == 'id: 2\nevent: reset\ndata: {"text": "one "}\n\n'
    assert [chunk.split("\n")[0] for chunk in chunks[3:]] == ["id: 3", "id: 4", "id: 5"]
    # A reader inside the window gets no reset.
    assert [chunk.split("\n")[0] for chunk in anyio.run(collect, 3)[1:]] == ["id: 4", "id: 5"]
    data = buffers.read("u", "c", "r", after=0)
    assert data["reset"] == {"seq": 2, "text": "one ", "frames": [{"seq": 1, "type": "accepted", "data": {"turn_id": "t"}}]}
    assert [event["seq"] for event in data["events"]] == [3, 4, 5] and data["done"] is True


def test_a_reader_wakes_with_a_frame_from_another_thread():
    # A frame recorded on the run's thread reaches the waiting reader at once,
    # not at its next look (TAIL_INTERVAL_SECONDS, 1 s).
    import threading
    import time as clock
    buffers = AgentLiveBuffers()
    run = buffers.open("u", "c", "r")
    sent = {}

    def producer():
        clock.sleep(.2)
        sent["at"] = clock.monotonic()
        buffers.record(run, "delta", {"text": "x"})
        buffers.finish(run)

    async def follow():
        arrived = []
        async for chunk in buffers.tail_sse(run, interval=5, keepalive=30):
            arrived.append((chunk, clock.monotonic()))
        return arrived

    thread = threading.Thread(target=producer)
    thread.start()
    arrived = anyio.run(follow)
    thread.join()
    assert [chunk.split("\n")[0] for chunk, _ in arrived] == ["id: 1"]
    assert arrived[0][1] - sent["at"] < .5
    assert not run.waiters


def test_a_reader_of_an_evicted_run_ends_at_once():
    # Eviction wakes the reader too: it ends and
    # falls back to the saved turn now, not at its next look.
    import threading
    import time as clock
    buffers = AgentLiveBuffers(max_runs=1)
    run = buffers.open("u", "c", "r")

    def evict():
        clock.sleep(.2)
        buffers.open("u", "c", "other")

    async def follow():
        started = clock.monotonic()
        chunks = [chunk async for chunk in buffers.tail_sse(run, interval=5, keepalive=30)]
        return chunks, clock.monotonic() - started

    thread = threading.Thread(target=evict)
    thread.start()
    chunks, took = anyio.run(follow)
    thread.join()
    assert chunks == [] and took < 1.5


def test_reset_text_follows_cleared_answers():
    buffers = AgentLiveBuffers(max_events=1)
    run = buffers.open("u", "c", "r")
    buffers.record(run, "delta", {"text": "draft"})
    buffers.record(run, "activity", {"kind": "status", "clear_response": True})
    buffers.record(run, "delta", {"text": "final "})
    buffers.record(run, "delta", {"text": "answer"})
    assert buffers.read("u", "c", "r")["reset"] == {"seq": 3, "text": "final ", "frames": []}


def test_tail_sends_keepalives_and_ends_for_an_evicted_run():
    buffers = AgentLiveBuffers(max_runs=1)
    run = buffers.open("u", "c", "r")

    async def first_two():
        chunks = []
        async for chunk in buffers.tail_sse(run, interval=0.001, keepalive=0.01):
            chunks.append(chunk)
            if len(chunks) == 2:
                return chunks

    assert anyio.run(first_two) == [": keepalive\n\n", ": keepalive\n\n"]
    buffers.record(run, "delta", {"text": "x"})
    buffers.open("u", "c", "other")  # Evicts the running buffer.
    buffers.finish(run)

    async def rest():
        return [chunk async for chunk in buffers.tail_sse(run, interval=0.001)]

    assert anyio.run(rest) == []


def test_a_running_buffer_is_shared_not_replaced():
    buffers = AgentLiveBuffers()
    run = buffers.open("u", "c", "r")
    assert buffers.open("u", "c", "r") is run
    buffers.finish(run)
    fresh = buffers.open("u", "c", "r")
    assert fresh is not run and run.evicted and fresh.seq == 0


def test_post_response_is_the_tail_with_the_stream_headers(api, runs):
    client, _store, _ = api
    chat_id = _chat(client)
    response = client.post("/agent", json={"chat_id": chat_id, "question": "Hi", "client_request_id": "headers",
                                           "bookmark_id": "bm1"}, headers=AUTH)
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "private, no-store, no-transform"
    frames = [block for block in response.text.split("\n\n") if block.startswith("id: ")]
    assert frames[0].split("\n")[1] == "event: accepted" and frames[-1].split("\n")[1] == "event: final"
    assert json.loads(frames[-1].split("data: ", 1)[1])["turn"]["status"] == "completed"


@pytest.mark.parametrize("restart", [False, True])
def test_a_stop_before_the_first_model_call_is_saved_as_stopped(api, runs, live, monkeypatch, restart):
    client, store, calls = api
    entered, release = threading.Event(), threading.Event()
    original = agent.DelegationLoop._admit_chat_step

    def slow_admission(self, *args, **kwargs):
        entered.set()
        release.wait(5)
        self._check()
        return (yield from original(self, *args, **kwargs))

    monkeypatch.setattr(agent.DelegationLoop, "_admit_chat_step", slow_admission)
    chat_id, _response = _start(client, "early-stop")
    assert entered.wait(5)
    assert client.post(f"/agent/chats/{chat_id}/requests/early-stop/stop", headers=AUTH).json() == {"status": "stopping"}
    if restart:
        runs.interrupt_all()
    release.set()
    _idle(runs)
    turn = store.get_turn(UID, chat_id, _turn(store, chat_id)["id"])
    assert turn["status"] == "failed" and turn["agent_failure"]["code"] == "cancelled"
    assert not calls
    [terminal] = _terminal(live, chat_id, "early-stop")
    assert terminal["data"]["code"] == "cancelled"


def test_shutdown_during_preparation_saves_an_interrupted_turn(api, runs, live, monkeypatch):
    client, store, calls = api
    from fastapi import HTTPException
    from main import handle_http_exception
    client.app.add_exception_handler(HTTPException, handle_http_exception)
    original = runs.start

    def shutting_down_meanwhile(**kwargs):
        runs.begin_shutdown(grace=30)
        return original(**kwargs)

    monkeypatch.setattr(runs, "start", shutting_down_meanwhile)
    chat_id = _chat(client)
    response = client.post("/agent", json={"chat_id": chat_id, "question": "Hi", "client_request_id": "late",
                                           "bookmark_id": "bm1"}, headers=AUTH)
    assert response.status_code == 503 and response.headers["retry-after"] == "5"
    turn = store.get_turn(UID, chat_id, _turn(store, chat_id)["id"])
    assert turn["agent_failure"]["code"] == "run_interrupted" and not calls
    assert response.json().get("recovery_state") == "saved"
    assert response.json()["saved_answer"]["turn_id"] == turn["id"]
    assert live.stats()["runs"] == 1 and live.read(UID, chat_id, "late")["done"] is True


def test_a_question_from_another_tab_hears_that_this_chat_is_still_answering(api, runs, live, monkeypatch):
    client, store, _ = api
    gate = Gate(monkeypatch)
    chat_id, _response = _start(client, "first")
    assert gate.entered.wait(5)
    other = client.post("/agent", json={"chat_id": chat_id, "question": "And now?", "client_request_id": "second",
                                        "bookmark_id": "bm1"}, headers=AUTH)
    assert other.status_code == 409 and other.json()["detail"] == "An answer is already running in this chat."
    assert store.get_turn(UID, chat_id, _turn(store, chat_id)["id"])["question"] == "Hi"
    gate.open.set()
    _idle(runs)


def test_a_duplicate_never_ends_the_running_turn_or_its_buffer(api, runs, live, monkeypatch):
    client, store, _ = api
    gate = Gate(monkeypatch)
    chat_id, _response = _start(client, "twice")
    assert gate.entered.wait(5)
    # The same identity again while it runs: refused before anything is touched.
    payload = {"chat_id": chat_id, "question": "Hi", "client_request_id": "twice", "bookmark_id": "bm1"}
    again = client.post("/agent", json=payload, headers=AUTH)
    assert again.status_code == 409 and again.json()["code"] == "request_running"
    # Even when the race slips past that check, shutdown or not: the running
    # producer keeps its buffer and turn.
    runs.begin_shutdown(grace=30)
    request = agent.AgentRequest(**payload)
    monkeypatch.setattr(runs, "running", lambda *args: False)
    duplicate = agent.run_agent.__wrapped__(_request(), request)
    assert duplicate.status_code == 409 and json.loads(duplicate.body)["code"] == "request_running"
    assert live.read(UID, chat_id, "twice")["done"] is False
    assert _turn(store, chat_id)["status"] == "pending"
    gate.open.set()
    _idle(runs)
    assert _turn(store, chat_id)["status"] == "completed"


def test_following_a_turn_never_uses_up_the_send_limit(api, runs, monkeypatch):
    client, store, calls = api
    chat_id = _chat(client)
    payload = {"chat_id": chat_id, "question": "Hi", "client_request_id": "once", "bookmark_id": "bm1"}
    assert "event: final" in client.post("/agent", json=payload, headers=AUTH).text
    for _ in range(25):
        assert client.post("/agent", json={**payload, "recover_only": True}, headers=AUTH).status_code == 200
    second = client.post("/agent", json={**payload, "client_request_id": "next"}, headers=AUTH)
    assert second.status_code == 200 and "event: final" in second.text and len(calls) == 2



def test_a_request_that_did_not_make_the_buffer_never_starts_the_run(api, runs, live, monkeypatch):
    """Two identical requests at once: were the one that did not make the
    live buffer to start first, the maker's start would find a duplicate and
    discard the buffer the run fed (both tails without an end), and with a
    Stop the second one would use up the stop mark without releasing the
    turn. Only the buffer's maker starts the run."""
    client, store, calls = api
    chat_id = _chat(client)
    # The maker of the buffer, about to start its run.
    owned, created = live.acquire(UID, chat_id, "race")
    assert created
    response = client.post("/agent", json={"chat_id": chat_id, "question": "Hi", "client_request_id": "race",
                                           "bookmark_id": "bm1"}, headers=AUTH)
    assert response.status_code == 409 and response.json()["code"] == "request_running"
    assert runs.active() == 0 and not calls
    assert live.read(UID, chat_id, "race")["done"] is False
    assert _turn(store, chat_id)["status"] == "pending"


# --- a new chat while its first answer is written ------------------------------

def _entry(store, bookmark):
    return store.db.collection("users").document(UID).collection("bookmarks").document(bookmark).get()


def _listed(store, bookmark, timeout=5):
    """The chat's sidebar entry, written beside the run."""
    deadline = time.monotonic() + timeout
    while not _entry(store, bookmark).exists:
        assert time.monotonic() < deadline, "the chat never got its entry"
        time.sleep(0.01)
    return _entry(store, bookmark).to_dict()


def test_a_new_chat_is_listed_while_its_first_answer_runs(api, runs, live, monkeypatch):
    """Another device finds the chat and what it needs to follow the run;
    the finished answer lands in the same entry."""
    from app.api.routers import bookmarks
    client, store, _ = api
    gate = Gate(monkeypatch)
    chat_id, _ = _start(client, "new-chat", bookmark="bm_new")
    assert gate.entered.wait(5)
    entry = _listed(store, "bm_new")
    assert runs.active() == 1
    assert entry["chat_id"] == chat_id and entry["query"] == "Hi" and entry["execution_mode"] == "agent"
    assert entry["responses"]["consensus"] == ""
    monkeypatch.setattr(bookmarks, "db_firestore", store.db)
    monkeypatch.setattr(bookmarks, "verify_user_token", lambda token: UID)
    turn = store._turn_ref(UID, chat_id, entry["turn_id"])
    turn.update({"agent_settings": {**turn.get().to_dict()["agent_settings"], "dictated": True}})
    page = bookmarks.load_bookmark_conversation.__wrapped__(_request(), "bm_new", cursor="", limit=50)
    assert page["turns"] == [] and page["running"]["client_request_id"] == "new-chat"
    # Sent again from there, it is still the message that was dictated.
    assert page["running"]["agent_settings"]["dictated"] is True
    gate.open.set()
    _idle(runs)
    done = _entry(store, "bm_new").to_dict()
    assert done["responses"]["consensus"] and done["turn_id"] == entry["turn_id"]


def test_an_entry_from_the_start_never_replaces_the_answers(api, runs, live, monkeypatch):
    client, store, _ = api
    gate = Gate(monkeypatch)
    gate.open.set()
    chat_id, _ = _start(client, "fast", bookmark="bm_fast")
    _idle(runs)
    _listed(store, "bm_fast")
    saved = _entry(store, "bm_fast").to_dict()
    assert saved["responses"]["consensus"]
    # The write beside the run comes last.
    payload = agent.AgentRequest(chat_id=chat_id, question="Hi", client_request_id="fast", bookmark_id="bm_fast")
    turn = {**store.get_turn(UID, chat_id, _turn(store, chat_id)["id"]), "status": "pending", "consensus": ""}
    agent._list_started_chat(UID, payload, store, turn)
    assert _entry(store, "bm_fast").to_dict() == saved
    # Also when it saw no entry yet and the answer's came in between.
    original = agent.persistence_guard.write_bookmark
    writes = []

    def behind(**kwargs):
        writes.append(kwargs["current_guard"]({"chat_id": chat_id, "agent_turn_position": 1}))
        return original(**kwargs)

    monkeypatch.setattr(agent.persistence_guard, "write_bookmark", behind)
    other = agent.AgentRequest(chat_id=chat_id, question="Hi", client_request_id="fast", bookmark_id="bm_other")
    agent._list_started_chat(UID, other, store, turn)
    assert writes == [False]


def test_a_temporary_chat_gets_no_entry_at_the_start(api, runs, live, monkeypatch):
    client, store, _ = api
    listed = []
    monkeypatch.setattr(agent, "_list_started_chat", lambda *args: listed.append(args[1].bookmark_id))
    gate = Gate(monkeypatch)
    gate.open.set()
    chat_id, _ = _start(client, "kept", bookmark="bm_kept")
    _idle(runs)
    store._chat_ref(UID, chat_id).update({"temporary": True})
    payload = agent.AgentRequest(chat_id=chat_id, question="And?", client_request_id="temporary", bookmark_id="bm_temp")
    agent.run_agent.__wrapped__(_request(), payload)
    _idle(runs)
    deadline = time.monotonic() + 5
    while not listed and time.monotonic() < deadline:
        time.sleep(0.01)
    assert listed == ["bm_kept"]


def test_a_run_that_nobody_watches_tells_the_devices_once_and_a_temporary_chat_never(api, runs, live, monkeypatch):
    client, store, _ = api
    told = []
    monkeypatch.setattr(agent.push, "SHORT_RUN_SECONDS", 0)
    monkeypatch.setattr(agent.push, "tell", lambda *news: told.append(news))
    gate = Gate(monkeypatch)
    gate.open.set()
    chat_id, _ = _start(client, "kept", bookmark="bm_kept")
    _idle(runs)
    assert told == [(UID, "bm_kept", "done")]
    # Fetching the same answer again is no second end.
    client.post("/agent", json={"chat_id": chat_id, "question": "Hi", "client_request_id": "kept", "bookmark_id": "bm_kept",
                                "recover_only": True}, headers=AUTH)
    store._chat_ref(UID, chat_id).update({"temporary": True})
    payload = agent.AgentRequest(chat_id=chat_id, question="And?", client_request_id="temporary", bookmark_id="bm_temp")
    agent.run_agent.__wrapped__(_request(), payload)
    _idle(runs)
    assert len(told) == 1
