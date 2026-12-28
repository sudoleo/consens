"""A Watch whose chat is full goes on in a new one (agent_watches.go_on): once,
at the run's own time, with its task, its schedule, its models, its project,
its files and the last result."""
from __future__ import annotations

import time
from datetime import timedelta

import pytest
from fastapi import HTTPException

from app.api.routers import agent
from app.services import agent_watches, chat_store
from test_agent_runs import AUTH, UID, api, store  # noqa: F401  (fixtures)
from test_agent_watch_once import ONCE, slots
from test_agent_watches import (BOOKMARK, NOW, TASK, outbox_items, proposed_chat, record, start,  # noqa: F401
                                watch_api)
from test_chat_branches import answered

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")

PROJECT = "p_abcdefghijkl"


@pytest.fixture(autouse=True)
def quiet_surroundings(monkeypatch, store):  # noqa: F811
    from app.services import watch_scheduler
    monkeypatch.setattr(agent, "db_firestore", store.db)
    monkeypatch.setattr(agent_watches, "db_firestore", store.db)
    monkeypatch.setattr(watch_scheduler, "wake_watch_scheduler", lambda: None)
    monkeypatch.setattr(agent_watches, "_tier_of", lambda uid: "free")
    # Its text index writes on a thread of its own.
    monkeypatch.setattr(agent, "_index_text", lambda *args: None)
    agent_watches._running.clear()
    yield
    agent_watches._running.clear()


def entry(store, bookmark_id):
    return store.db.collection("users").document(UID).collection("bookmarks").document(bookmark_id).get().to_dict()


def full_chat(store, monkeypatch, **changes):
    """A Watch in a chat without room for another message, its run claimed:
    (watch id, the chat, the run)."""
    chat_id, turn_id = proposed_chat(store, **({"proposal": changes.pop("proposal")} if "proposal" in changes else {}))
    watch = start(store, chat_id, turn_id)
    store.db.collection("users").document(UID).collection("bookmarks").document(BOOKMARK).set(
        {"chat_id": chat_id, "title": "Marathon", "project_id": PROJECT})
    store.db.collection("users").document(UID).collection("chat_state").document("projects").set(
        {"projects": [{"id": PROJECT, "name": "Sport", "created_at": "2026-11-01"}]})
    run_of = {"agent_settings": {"watch_run": {"watch_id": watch["id"]}}}
    turns = {
        "own": answered(store, chat_id, "Leave out the half marathon.", "I will."),
        "told": answered(store, chat_id, f"{TASK} ", "It opens on Monday.", **run_of,
                         agent_watch_run={"finding": {"summary": "It opens on Monday."}}),
        "old": answered(store, chat_id, f"{TASK}  ", "Nothing new on Tuesday.", **run_of),
        "last": answered(store, chat_id, f"{TASK}   ", "Nothing new on Wednesday.", **run_of),
        "broken": answered(store, chat_id, f"{TASK}    ", "", status="failed", **run_of),
    }
    monkeypatch.setattr(chat_store, "MAX_TURNS_PER_CHAT", store.get_chat(UID, chat_id)["turn_count"])
    store._chat_ref(UID, chat_id).update({"agent_selection": {"model_id": "gpt-6-luna", "reasoning_effort": "default",
                                                              "comparison_models": {}}, **changes})
    at = record(store, watch["id"])["next_run_at"]
    run, reason = agent_watches.claim(watch["id"], now=at, db=store.db, tier="free")
    assert reason == "", reason
    return watch["id"], chat_id, run, turns


@pytest.fixture
def starts(monkeypatch):
    """agent.start_agent_turn: a full chat refuses, as the store does; any other
    takes the run. ``starts.refuse`` stands for what else may go wrong."""
    from starlette.responses import StreamingResponse

    class Starts(list):
        refuse = None
        full = ()

        def __call__(self, uid, payload, *, watch_run):
            self.append((payload, watch_run))
            if payload.chat_id in self.full:
                raise HTTPException(403, {"error": "full", "error_code": "turn_limit_reached"})
            if self.refuse:
                raise self.refuse
            return StreamingResponse(iter(()))
    fake = Starts()
    monkeypatch.setattr(agent, "start_agent_turn", fake)
    return fake


def chats(store):
    return {path[-1] for path in store.db.documents if len(path) == 4 and path[2] == "chats"
            and store.db.documents[path].get("status") == "active"}


def test_the_run_that_finds_its_chat_full_runs_in_a_new_one(watch_api, monkeypatch):
    """Through the Agent's own route: its refusal is what moves the Watch."""
    client, store, calls = watch_api
    watch_id, old, run, turns = full_chat(store, monkeypatch)
    before = record(store, watch_id)
    answers, real = [], agent.start_agent_turn
    monkeypatch.setattr(agent, "start_agent_turn", lambda *args, **kwargs: answers.append(real(*args, **kwargs)) or answers[-1])

    @client.app.post("/test-run")
    def one_run():
        assert agent_watches.start_run(run, db=store.db, now=before["running"]["started_at"]) is True
        return answers[-1]
    assert client.post("/test-run", headers=AUTH).status_code == 200

    # The run's last step comes after its last frame (agent.py).
    deadline = time.monotonic() + 5
    while record(store, watch_id)["running"] and time.monotonic() < deadline:
        time.sleep(0.01)
    watch = record(store, watch_id)
    new = watch["chat_id"]
    assert new != old and watch["earlier_chats"] == [{"chat_id": old, "bookmark_id": BOOKMARK}]
    # The same Watch: nothing the user chose has changed, and its next time stands.
    for field in ("task", "goal", "status", "interval", "run_time", "timezone", "email_enabled", "telegram_enabled",
                  "created_at", "next_run_at"):
        assert watch[field] == before[field], field
    assert slots(store)["active"] == {watch_id: new}
    # The new chat has what the user said (first the wish for the Watch), the
    # last finding, the last result, then the run.
    page = store.list_turn_details(UID, new, status=None)["turns"]
    assert [turn["consensus"] for turn in page[:4]] == ["", "I will.", "It opens on Monday.", "Nothing new on Wednesday."]
    assert page[0]["id"] == watch["turn_id"]
    assert len(page) == 5 and page[4]["question"] == TASK and page[4]["status"] == "completed"
    told = [message["content"] for message in calls[-1]["messages"]]
    assert "Nothing new on Wednesday." in told and not any("Nothing new on Tuesday." in str(text) for text in told)
    assert watch["running"] is None and watch["runs"] == before["runs"] == 1 and watch["last_run"]["turn_id"] == page[4]["id"]
    # Listed in the same project under the chat's name, and nothing was written into the full one.
    listed = entry(store, watch["bookmark_id"])
    assert (listed["chat_id"], listed["title"], listed["project_id"]) == (new, "Marathon (2)", PROJECT)
    assert store._chat_ref(UID, new).get().to_dict()["agent_selection"]["model_id"] == "gpt-6-luna"
    assert store.get_chat(UID, old)["turn_count"] == 6 == len(turns) + 1

    # Both chats show the Watch, each with its way to the other.
    for chat_id in (old, new):
        found = client.get(f"/agent/watches?chat_id={chat_id}", headers=AUTH).json()["watches"]
        assert [(one["id"], one["chat_id"], one["earlier_chats"]) for one in found] == [
            (watch_id, new, [{"chat_id": old, "bookmark_id": BOOKMARK}])]


def test_it_moves_once_whatever_comes_of_the_run(store, monkeypatch, starts):
    watch_id, old, run, _ = full_chat(store, monkeypatch)
    starts.full, starts.refuse = (old,), HTTPException(503, "busy")
    at = run["scheduled_at"]
    assert agent_watches.start_run(run, db=store.db, now=at) is False
    data = record(store, watch_id)
    new = data["chat_id"]
    # The new chat was busy: the same run comes again there, soon, and is no second one.
    assert new != old and (data["retry_of"], data["runs"]) == (at, 0)
    known = chats(store)
    starts.refuse = None
    again, reason = agent_watches.claim(watch_id, now=data["next_run_at"], db=store.db, tier="free")
    assert reason == "" and agent_watches.start_run(again, db=store.db, now=data["next_run_at"]) is True
    assert starts[-1][0].chat_id == new and chats(store) == known
    assert record(store, watch_id)["earlier_chats"] == [{"chat_id": old, "bookmark_id": BOOKMARK}]


def test_a_run_started_twice_makes_one_new_chat(store, monkeypatch, starts):
    watch_id, old, run, _ = full_chat(store, monkeypatch)
    starts.full = (old,)
    assert agent_watches.start_run(dict(run), db=store.db, now=run["scheduled_at"]) is True
    after = record(store, watch_id)
    known = chats(store)
    assert agent_watches.start_run(dict(run), db=store.db, now=run["scheduled_at"]) is False
    assert chats(store) == known and record(store, watch_id)["chat_id"] == after["chat_id"]
    assert len(record(store, watch_id)["earlier_chats"]) == 1
    assert [payload.chat_id for payload, _ in starts] == [old, after["chat_id"], old]


@pytest.mark.parametrize("act", [agent_watches.pause, agent_watches.stop])
def test_paused_or_ended_meanwhile_it_stays_where_it_is(store, monkeypatch, starts, act):
    from app.services import chat_branches
    watch_id, old, run, _ = full_chat(store, monkeypatch)
    starts.full = (old,)
    known, real = chats(store), chat_branches.go_on

    def then_act(*args, **kwargs):
        made = real(*args, **kwargs)
        act(UID, watch_id, db=store.db, now=NOW)
        return made
    monkeypatch.setattr(chat_branches, "go_on", then_act)
    assert agent_watches.start_run(run, db=store.db, now=run["scheduled_at"]) is False
    data = record(store, watch_id)
    assert (data["chat_id"], data["running"], data.get("earlier_chats")) == (old, None, None)
    assert chats(store) == known and len(starts) == 1 and agent_watches._busy_accounts() == set()


def test_without_room_for_a_new_chat_the_watch_stays_and_its_next_run_tries_again(store, monkeypatch, starts):
    watch_id, old, run, _ = full_chat(store, monkeypatch)
    starts.full = (old,)
    room = chat_store.MAX_CHATS_PER_OWNER
    monkeypatch.setattr(chat_store, "MAX_CHATS_PER_OWNER", 1)
    assert agent_watches.start_run(run, db=store.db, now=run["scheduled_at"]) is False
    data = record(store, watch_id)
    # Failed at its time and not made up later: the next run is tomorrow's.
    assert (data["status"], data["chat_id"], data["last_run"]["outcome"]) == ("active", old, "not_started")
    assert data["next_run_at"] == run["scheduled_at"] + timedelta(days=1) and not data["retry_of"]
    monkeypatch.setattr(chat_store, "MAX_CHATS_PER_OWNER", room)
    tomorrow, _ = agent_watches.claim(watch_id, now=data["next_run_at"], db=store.db, tier="free")
    assert agent_watches.start_run(tomorrow, db=store.db, now=data["next_run_at"]) is True
    assert record(store, watch_id)["chat_id"] != old


def test_a_one_time_task_goes_on_too_and_leaves_the_chats_watch_alone(store, monkeypatch, starts):
    chat_id, turn_id = proposed_chat(store)
    watch = start(store, chat_id, turn_id)
    once = agent_watches.create(UID, tier="free", chat_id=chat_id, task=ONCE["task"], interval="once",
                                date=ONCE["run_date"], run_time=ONCE["run_time"], timezone_name="Europe/Berlin",
                                db=store.db, now=NOW)
    starts.full = (chat_id,)
    at = record(store, once["id"])["next_run_at"]
    run, _ = agent_watches.claim(once["id"], now=at, db=store.db, tier="free")
    assert agent_watches.start_run(run, db=store.db, now=at) is True
    new = record(store, once["id"])["chat_id"]
    assert new != chat_id and starts[-1][1]["once"] is True
    assert slots(store)["once"] == {once["id"]: new} and slots(store)["active"] == {watch["id"]: chat_id}
    # It never answered there: the chat's newest message goes along.
    assert [turn["id"] for turn in store.list_turns(UID, new)["turns"]] == [turn_id]


def test_the_files_the_user_added_the_newest_document_and_the_folder_go_along(store, monkeypatch, starts):
    watch_id, old, run, _ = full_chat(store, monkeypatch, agent_vm={"name": "w", "folder": "marathon-abc123"})
    starts.full = (old,)
    ref = store._chat_ref(UID, old)
    for name, fields in {"sent": {"kind": "upload"}, "picture": {"kind": "made_image", "turn_id": "x"},
                         "v1": {"kind": "document", "document_id": "d", "version": 1},
                         "v2.docx": {"kind": "document", "document_id": "d", "version": 2},
                         "v2.pdf": {"kind": "document", "document_id": "d", "version": 2}}.items():
        ref.collection("files").document(name).set({"status": "ready", "name": name, **fields})
    ref.collection("documents").document("d").set({"id": "d", "title": "Dates", "version": 2})
    for number in (1, 2):
        ref.collection("documents").document("d").collection("versions").document(str(number)).set({"version": number})
    assert agent_watches.start_run(run, db=store.db, now=run["scheduled_at"]) is True
    new = store._chat_ref(UID, record(store, watch_id)["chat_id"])
    assert {row.id for row in new.collection("files").stream()} == {"sent", "v2.docx", "v2.pdf"}
    assert all(row.to_dict()["linked"] for row in new.collection("files").stream())
    document = new.collection("documents").document("d")
    assert document.get().to_dict()["version"] == 2
    assert [row.id for row in document.collection("versions").stream()] == ["2"]
    # Its workspace folder is the old chat's: the run is told where that is.
    context = agent_watches.run_context(starts[-1][1])
    assert "marathon-abc123 in the workspace" in context


def test_deleting_the_old_chat_keeps_the_watch_and_the_new_one_takes_it_along(store, monkeypatch, starts):
    watch_id, old, run, _ = full_chat(store, monkeypatch)
    starts.full = (old,)
    agent_watches.start_run(run, db=store.db, now=run["scheduled_at"])
    new = record(store, watch_id)["chat_id"]
    store.delete_chat(UID, old)
    assert record(store, watch_id)["earlier_chats"] == [] and record(store, watch_id)["status"] == "active"
    store.delete_chat(UID, new)
    assert record(store, watch_id) is None and slots(store)["active"] == {}
