"""A conversation from the user's own computer goes on at consens: what was
said, once, and only where nothing has happened meanwhile."""
import base64

import pytest
from fastapi import HTTPException

from app.api.routers import agent_files as file_routes, chat_branches as routes
from app.services import agent_files, chat_branches, chat_projects, share_snapshots
from test_agent_work_log import Objects
from test_agent_runs import AUTH, UID, api, pending, store  # noqa: F401  (fixtures)
from test_chat_branches import answered, chat, read, said

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")
PLAN = "pc_" + "1" * 16 + "_" + "2" * 32


@pytest.fixture
def client(api, monkeypatch):  # noqa: F811
    http, saved, _ = api
    http.app.include_router(routes.router)
    http.app.include_router(file_routes.router)
    objects = Objects()
    monkeypatch.setattr(agent_files, "shared_objects", lambda: objects)
    monkeypatch.setattr(file_routes, "require_uploads", lambda uid: agent_files.UPLOAD_QUOTAS["free"])
    for module in (routes, file_routes):
        monkeypatch.setattr(module, "db_firestore", saved.db)
        monkeypatch.setattr(module, "require_agent_access", lambda uid: None)
    return http, saved


def turn(letter, **fields):
    return {"id": letter * 32, "question": f"question {letter}", "answer": f"answer {letter}", "status": "completed",
            "label": "Claude Opus", "model_id": "plan:claude:opus", "created_at": "2026-12-20T10:00:00.000Z", **fields}


def body(*turns, **fields):
    return {"request": "carry-1", "title": "Trip", "from": {"chat": PLAN, "entry": PLAN}, "turns": list(turns), **fields}


def carry(http, given):
    return http.post("/agent/chats/carried", headers=AUTH, json=given)


def test_the_new_chat_starts_with_what_was_said_and_the_model_reads_it(client):
    http, store = client
    given = body(turn("a", sources=[{"id": "S1", "url": "https://example.org/a", "title": "A"}]), turn("b", status="failed", answer=""), bookmark_id="b_agent_new")
    made = carry(http, given)
    assert made.status_code == 201, made.text
    chat_id, entry = made.json()["chat_id"], made.json()["bookmark_meta"]
    assert (entry["id"], entry["title"], entry["query"]) == ("b_agent_new", "Trip", "question b")
    assert carry(http, given).json()["chat_id"] == chat_id
    first, last = store.list_turn_details(UID, chat_id)["turns"]
    assert (first["agent_settings"]["label"], first["consensus"], first["sources"][0]["url"], "carried" in first) == ("Claude Opus", "answer a", "https://example.org/a", False)
    assert last["carried"] == {"chat": PLAN, "entry": PLAN} and first["created_at"].year == 2026
    history = read(store, chat_id)
    assert history[:3] == ["question a", "answer a", "question b"] and "did not finish" in history[3]
    # A branch of it keeps saying where the first messages come from.
    branched, _ = chat_branches.branch(store, UID, chat_id, "b" * 32)
    assert store.list_turn_details(UID, branched["id"])["turns"][-1]["carried"]["chat"] == PLAN


def test_a_new_chat_joins_the_project_of_the_one_it_came_from(client):
    http, store = client
    project = chat_projects.create(store.db, UID, "Italy")["id"]
    for request, wanted in (("in", project), ("deleted", "p_" + "0" * 12)):
        entry = carry(http, body(turn("a"), request=request, bookmark_id=f"b_agent_{request}", project_id=wanted)).json()["bookmark_meta"]
        assert entry["project_id"] == (project if wanted == project else None)
    # Back in its chat, it stays where it stands.
    given = body(turn("b"), request="back", chat=carry(http, body(turn("a"), request="in")).json()["chat_id"], after="a" * 32, bookmark_id="b_agent_in")
    assert carry(http, given).json()["bookmark_meta"]["project_id"] == project
    assert carry(http, body(turn("a"), project_id="../x")).status_code == 422


def test_a_shared_answer_from_there_names_its_model_as_people_know_it(client):
    http, store = client
    chat_id = carry(http, body(turn("a"))).json()["chat_id"]
    shared = share_snapshots.build_agent_pending_result(UID, store.get_turn(UID, chat_id, "a" * 32))
    shown = share_snapshots.consensus_model_view(shared["consensus_model"], shared["answer_model_label"])
    assert (shown["provider"], shown["model"], "plan:" in str(shown)) == ("Anthropic", "Claude Opus", False)


def test_back_in_its_chat_only_what_is_new_is_added_and_never_over_something_newer(client):
    http, store = client
    home, turns = chat(store, ("One", "First"))
    given = body(turn("a"), chat=home, after=turns[-1])
    assert carry(http, given).json()["chat_id"] == home and carry(http, given).status_code == 201
    assert said(store, home) == [("One", "First"), ("question a", "answer a")]
    answered(store, home, "Two", "Second")
    late = carry(http, body(turn("b"), request="late", chat=home, after="a" * 32))
    assert late.status_code == 409 and len(said(store, home)) == 3
    _, running = pending(store, chat_id=home, request_id="r", question="Running")
    assert carry(http, body(turn("b"), request="running", chat=home, after=running["id"])).status_code == 409
    assert carry(http, body(turn("b"), request="gone", chat="f" * 32, after="a" * 32)).status_code == 404


def test_it_needs_the_same_consent_as_a_message_and_says_what_was_left_out(client, monkeypatch):
    http, store = client
    given = body(turn("a"), **{"from": {"chat": PLAN, "entry": PLAN, "more": True}})

    def refuse(uid):
        raise HTTPException(status_code=403, detail={"error": "Agree first.", "code": "ai_consent_required"})
    with monkeypatch.context() as patched:
        patched.setattr(routes, "require_ai_consent", refuse)
        assert carry(http, given).status_code == 403
    assert not list(store._chats_ref(UID).stream())
    chat_id = carry(http, given).json()["chat_id"]
    assert store.list_turn_details(UID, chat_id)["turns"][-1]["carried"]["more"] is True


def test_a_temporary_chat_stays_one_and_a_malformed_conversation_is_refused(client):
    http, store = client
    hidden = carry(http, body(turn("a"), temporary=True, bookmark_id="b_agent_new")).json()
    assert hidden["bookmark_meta"] is None and store.get_chat(UID, hidden["chat_id"])["temporary"] is True
    for wrong in (body(), body(turn("a"), turn("a")), body(turn("a", status="pending")), body(turn("a", question=" ")), body(turn("a"), chat="a" * 32),
                  body(turn("a"), **{"from": {"chat": "../x", "entry": "y"}}), body(*[turn("a", id=f"{n:032x}") for n in range(101)])):
        assert carry(http, wrong).status_code == 422


def test_its_files_follow_under_their_ids_until_something_is_asked(client):
    http, store = client
    attached, made = "c" * 32, "d" * 32
    chat_id = carry(http, body(turn("a", attachments=[{"id": attached, "name": "plan.txt", "mime": "text/plain", "size": 8}]))).json()["chat_id"]

    def send(file_id, *, answer=False):
        return http.post(f"/agent/chats/{chat_id}/files", headers=AUTH, json={
            "name": "plan.txt", "data": base64.b64encode(b"the plan").decode(), "carried": {"id": file_id, "turn_id": "a" * 32, "answer": answer}})
    assert send(attached).json()["file"]["id"] == attached and send(attached).status_code == 200
    assert send(made, answer=True).json()["file"]["turn_id"] == "a" * 32
    assert send("e" * 32).status_code == 422, "the message names no such file"
    pending(store, chat_id=chat_id, request_id="next", question="Next?")
    assert send("e" * 32, answer=True).status_code == 422
    assert len(agent_files.AgentFiles(store.db).list(UID, chat_id)) == 2
