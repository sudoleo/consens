"""What the user writes for a project (chat_projects): its own document, the
routes, and the run of a chat in the project that reads it."""

import json

import pytest

import test_agent_first_request as first_request
from app.services import agent_audit, chat_projects
from app.services.agent_delegation import Delegate
from app.services.prompt_defaults import AGENT_PROJECT_UNAVAILABLE_PROMPT
from test_agent_delegation import make_loop
from test_agent_first_request import trips  # noqa: F401
from test_agent_runs import AUTH, UID, api, store  # noqa: F401
from test_chat_history import FakeChatDatabase
from test_chat_projects import _call, _create

TEXT = "Prices in euros.\nMy car is a {1998} Golf."
BLOCK = f"<project_instructions>\n{TEXT}\n</project_instructions>"


def _path(project, uid="uid-1"):
    return ("users", uid, "chat_state", f"project_{project['id']}")


def _save(database, project, text):
    return _call(database, "PUT", f"/projects/{project['id']}/instructions", {"instructions": text})


def _load(database, project):
    return _call(database, "GET", f"/projects/{project['id']}/instructions")


def test_a_project_keeps_its_instructions_beside_the_list():
    database = FakeChatDatabase()
    project = _create(database, "Car")
    other = _create(database, "Tax")
    empty = _load(database, project)

    saved = _save(database, project, f"  {TEXT}\n\n")
    renamed = _call(database, "PATCH", f"/projects/{project['id']}", {"name": "The car"})
    listed = _call(database, "GET", "/projects").json()["projects"]

    assert empty.json() == {"status": "success", "instructions": ""}
    assert saved.status_code == 200 and saved.json()["project"]["instructions"] is True
    assert renamed.json()["project"]["instructions"] is True
    assert [(p["id"], p["instructions"]) for p in listed] == [(project["id"], True), (other["id"], False)]
    assert _load(database, project).json()["instructions"] == TEXT
    # The sidebar's document never holds the text itself.
    assert "Golf" not in str(database.documents[("users", "uid-1", "chat_state", "projects")])

    cleared = _save(database, project, " \n ")
    assert cleared.json()["project"]["instructions"] is False
    assert _path(project) not in database.documents


def test_the_instructions_leave_with_the_project():
    database = FakeChatDatabase()
    project = _create(database, "Car")
    _save(database, project, TEXT)

    assert _call(database, "DELETE", f"/projects/{project['id']}").status_code == 200

    assert _path(project) not in database.documents
    for late in (_load(database, project), _save(database, project, TEXT)):
        assert late.status_code == 404 and late.json()["detail"]["code"] == "project_not_found"
    assert _path(project) not in database.documents


def test_too_long_instructions_are_refused_and_change_nothing():
    database = FakeChatDatabase()
    project = _create(database, "Car")
    limit = chat_projects.MAX_INSTRUCTIONS_CHARS
    _save(database, project, "x" * limit)

    refused = _save(database, project, "y" * (limit + 1))

    assert refused.status_code == 422 and f"{limit:,} characters" in refused.json()["detail"]
    assert _load(database, project).json()["instructions"] == "x" * limit


# --- The run -----------------------------------------------------------------

def _project(store, text=TEXT):  # noqa: F811
    project = chat_projects.create(store.db, UID, "Car")
    if text:
        chat_projects.save_instructions(store.db, UID, project["id"], text)
    return project["id"]


def _chat(client, **fields):
    return client.post("/chats", json={"execution_mode": "agent", **fields}, headers=AUTH).json()["chat"]["id"]


def _send(api, chat_id, request_id, **fields):  # noqa: F811
    """The system prompt the agent's step had."""
    client, _, calls = api
    calls.clear()
    calls.reviews.clear()
    response = client.post("/agent", json={
        "chat_id": chat_id, "question": "Hi", "client_request_id": request_id, "bookmark_id": "agent_test",
        "comparison_models": first_request.COMPARISON_MODELS, **fields}, headers=AUTH)
    assert response.status_code == 200 and "event: final" in response.text, response.text
    return calls[0]["messages"][0]["content"]


def test_every_message_of_a_projects_chat_has_the_instructions_before_memory(api):  # noqa: F811
    client, store, calls = api  # noqa: F811
    project_id = _project(store)
    chat_id = _chat(client)

    first = _send(api, chat_id, "one", project_id=project_id)
    reviews = json.dumps(calls.reviews[0]["messages"], ensure_ascii=False)
    # From here on the chat's own entry names the project.
    second = _send(api, chat_id, "two")
    plain = _send(api, _chat(client), "three", bookmark_id="agent_other")

    assert BLOCK in first
    assert first.index(BLOCK) < first.index("memory", first.index(BLOCK))
    # The same bytes in every message, or the prompt cache would be lost.
    assert second == first
    assert "project_instructions" not in plain
    assert plain == first.replace("\n\n" + chat_projects.instructions_prompt(TEXT), "")
    # The reviewers know them, or following them would look like a mistake.
    assert "1998" in reviews


def test_a_chat_that_moved_and_a_text_that_changed_count_from_the_next_message(api):  # noqa: F811
    client, store, _ = api  # noqa: F811
    project_id = _project(store)
    chat_id = _chat(client)
    _send(api, chat_id, "one")
    entry = store.db.collection("users").document(UID).collection("bookmarks").document("agent_test")

    entry.update({chat_projects.FIELD: project_id})
    moved = _send(api, chat_id, "two")
    chat_projects.save_instructions(store.db, UID, project_id, "Only this.")
    changed = _send(api, chat_id, "three")
    chat_projects.delete(store.db, UID, project_id)
    gone = _send(api, chat_id, "four")

    assert BLOCK in moved
    assert "Only this." in changed and "Golf" not in changed
    assert "project_instructions" not in gone


def test_a_side_question_has_its_chats_project_and_a_temporary_chat_none(api):  # noqa: F811
    client, store, _ = api  # noqa: F811
    project_id = _project(store)
    chat_id = _chat(client)
    _send(api, chat_id, "one", project_id=project_id)

    side = store.create_chat(UID, execution_mode="agent", temporary=True, side_of=chat_id)["id"]
    beside = _send(api, side, "two", bookmark_id="agent_side")
    temporary = _send(api, _chat(client, temporary=True), "three", bookmark_id="agent_temporary",
                      project_id=project_id)

    assert BLOCK in beside
    assert "project_instructions" not in temporary


def test_instructions_that_cannot_be_read_do_not_stop_the_message(api, monkeypatch):  # noqa: F811
    client, store, _ = api  # noqa: F811
    project_id = _project(store)

    def broken(*args):
        raise RuntimeError("Firestore unavailable")
    monkeypatch.setattr(chat_projects, "load_instructions", broken)

    assert AGENT_PROJECT_UNAVAILABLE_PROMPT in _send(api, _chat(client), "one", project_id=project_id)


@pytest.mark.usefixtures("deepseek_default_agent")
def test_the_instructions_are_read_beside_the_message_not_before_it(api, trips, monkeypatch):  # noqa: F811
    _, store, _ = api  # noqa: F811
    project_id = _project(store)
    chat_id = first_request.send(api, trips, monkeypatch, "Hi", "first")
    store.db.collection("users").document(UID).collection("bookmarks").document("agent_test").update(
        {chat_projects.FIELD: project_id})
    first_request.send(api, trips, monkeypatch, "And now?", "second", chat_id)

    path = trips.on_path()
    assert len(path) <= first_request.ROUND_TRIPS_BEFORE_THE_REQUEST, "\n".join(path)
    assert sum("load_instructions" in site for thread, site in trips.rows
               if thread.startswith("agent-turn-read")) == 1


def test_a_helper_and_the_reviewers_brief_have_the_instructions(store, monkeypatch):  # noqa: F811
    loop = make_loop(store, project_instructions=TEXT)

    def work(worker):
        with loop.condition:
            worker.inbox.clear()
            worker.state, worker.result = "completed", {"text": "Report"}
            loop.condition.notify_all()
    monkeypatch.setattr(loop, "_work", work)
    monkeypatch.setattr(loop, "_publish", lambda *args, **kwargs: None)
    loop.delegate(Delegate(task="Look it up"), cancellation=loop.cancellation)

    [helper] = loop.workers.values()
    assert BLOCK in helper.messages[0]["content"]
    assert BLOCK in agent_audit.instructions_brief(loop)["project"]
    assert "project" not in agent_audit.instructions_brief(make_loop(store))


def test_the_first_message_knows_what_the_projects_page_shows(api):  # noqa: F811
    client, store, calls = api  # noqa: F811
    project_id = _project(store, "")
    chat_id = _chat(client)
    page = {"name": "Car", "chats": [{"title": "Winter\ntyres", "gist": 'Take the "narrow" ones.'},
                                     {"title": "Insurance", "chat_id": "a" * 32}]}

    system = _send(api, chat_id, "one", project_id=project_id, project_page=page)
    asked = str(next(m["content"] for m in reversed(calls[0]["messages"]) if m["role"] == "user"))

    assert "Winter" not in system
    assert "in the user's project \"Car\"." in asked
    assert r'- "Winter tyres", its answer begins: "Take the \"narrow\" ones."' in asked
    assert '- "Insurance" (on the user\'s computer)' in asked


def test_a_page_with_no_other_chats_says_only_the_name():
    note = chat_projects.page_note(chat_projects.ProjectPage(name="Car"))
    assert note == 'This is the first message of a new chat in the user\'s project "Car".'
