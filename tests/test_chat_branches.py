"""Going on from an earlier answer in a chat of its own (a branch), and a
question beside a chat (a side chat). No model calls beyond scripted ones."""
import hashlib

import pytest

from app.api.routers import chat_branches as routes
from app.services import agent_compaction, chat_branches, prompt_defaults
from app.services.chat_store import CHAT_STATUS_DELETING, ChatNotFound, TurnStatusConflict
from test_google_connections import connection, google  # noqa: F401  (fixture)
from test_agent_runs import AUTH, UID, api, pending, store  # noqa: F401  (fixtures)

pytestmark = pytest.mark.usefixtures("deepseek_default_agent")


@pytest.fixture
def client(api, monkeypatch):  # noqa: F811
    http, saved, calls = api
    http.app.include_router(routes.router)
    monkeypatch.setattr(routes, "db_firestore", saved.db)
    monkeypatch.setattr(routes, "require_agent_access", lambda uid: None)
    return http, saved, calls


def request(question):
    return hashlib.sha256(question.encode()).hexdigest()[:16]


def answered(store, chat_id, question, answer, *, status="completed", **fields):
    _, turn = pending(store, chat_id=chat_id, request_id=request(question), question=question)
    store._turn_ref(UID, chat_id, turn["id"]).update({"status": status, "assistant_response": answer, **fields})
    store._chat_ref(UID, chat_id).update({"agent_lock_until": None})
    return turn["id"]


def chat(store, *answers, title="Trip to Rome", **fields):
    chat_id = store.create_chat(UID, title=title, execution_mode="agent")["id"]
    turns = [answered(store, chat_id, question, answer) for question, answer in answers]
    if fields:
        store._chat_ref(UID, chat_id).update(fields)
    return chat_id, turns


def chat_store_turns(store, chat_id):
    return [turn for _, turn in chat_branches._turns(store, UID, chat_id)]


def said(store, chat_id):
    return [(turn["question"], turn["consensus"]) for turn in store.list_turn_details(UID, chat_id)["turns"]]


def read(store, chat_id, question="Next?", **kwargs):
    _, turn = pending(store, chat_id=chat_id, request_id=request(question), question=question)
    return [message["content"] for message in store.messages(UID, chat_id, turn, **kwargs)[1:-1]]


# --- A branch --------------------------------------------------------------------


def test_a_branch_goes_on_from_the_chosen_answer_and_leaves_its_chat_alone(store):
    source, turns = chat(store, ("One", "First"), ("Two", "Second"), ("Three", "Third"))
    made, newest = chat_branches.branch(store, UID, source, turns[1])
    assert said(store, made["id"]) == [("One", "First"), ("Two", "Second")] and newest == turns[1]
    assert made["title"] == "Trip to Rome (2)"
    data = store._chat_ref(UID, made["id"]).get().to_dict()
    assert data["turn_count"] == 2 and data["latest_question"] == "Two" and "temporary" not in data
    # Its next message reads exactly these messages; the first chat has all of its own.
    assert read(store, made["id"]) == ["One", "First", "Two", "Second"]
    assert said(store, source) == [("One", "First"), ("Two", "Second"), ("Three", "Third")]
    # Without a choice: the whole chat. Deleting one leaves the other.
    whole, _ = chat_branches.branch(store, UID, source)
    store.delete_chat(UID, source)
    assert len(said(store, whole["id"])) == 3


def test_a_branch_carries_no_message_identity_and_nothing_that_acted_beyond_the_chat(store):
    source, _ = chat(store)
    answered(store, source, "Watch it", "Done", agent_watch={"id": "w"}, agent_memory=[{"id": "m"}],
             agent_vm={"checkpoint": "v1"}, agent_settings_proposal={"id": "p"}, agent_pull_request={"id": "r"},
             agent_settings={"file_ids": [], "temporary": True, "watch_run": {"id": "w"}, "reviewers": "always"},
             agent_review={"status": "succeeded"}, agent_work_record="did things")
    made, turn_id = chat_branches.branch(store, UID, source)
    copy = store._turn_ref(UID, made["id"], turn_id).get().to_dict()
    assert not {"client_request_id", "agent_watch", "agent_memory", "agent_vm", "agent_settings_proposal",
                "agent_pull_request"} & set(copy)
    assert copy["agent_settings"] == {"file_ids": [], "reviewers": "always"}
    assert copy["agent_review"] == {"status": "succeeded"} and copy["agent_work_record"] == "did things"
    assert copy["copied_from"] == source
    # A branch of the branch still names the chat the message was written in.
    again, _ = chat_branches.branch(store, UID, made["id"])
    assert store._turn_ref(UID, again["id"], turn_id).get().to_dict()["copied_from"] == source


def test_a_branch_preserves_the_failure_but_not_its_resume_or_google_permissions(store):
    source, _ = chat(store)
    failure = {"code": "run_interrupted", "resumable": True}
    settings = {"google_data": True, "google_selection": {"calendar": True, "consent": True},
                "google_data_consent": True, "file_ids": []}
    turn = answered(store, source, "Calendar?", "Partial", status="failed", agent_failure=failure,
                    agent_work_record="Read the calendar", agent_settings=settings)
    made, _ = chat_branches.branch(store, UID, source, turn)
    copy = store.get_turn(UID, made["id"], turn)
    assert copy["agent_failure"] == {"code": "run_interrupted"}
    assert copy["agent_settings"] == {"google_data": True, "file_ids": []}
    original = store.get_turn(UID, source, turn)
    assert original["agent_failure"] == failure and original["agent_settings"] == settings


def test_a_copied_turn_cannot_start_a_resume_even_when_the_original_is_gone(client):
    http, store, calls = client
    source, _ = chat(store)
    turn = answered(store, source, "One", "Partial", status="failed", agent_work_record="Read",
                    agent_failure={"code": "run_interrupted", "resumable": True})
    made, _ = chat_branches.branch(store, UID, source, turn)
    store.delete_chat(UID, source)
    refused = ask(http, made["id"], "Continue.", "again", resume_turn_id=turn)
    assert refused.status_code == 409 and refused.json()["code"] == "not_resumable"
    assert not calls and len(store.db.turns(UID, made["id"])) == 1
    assert ask(http, made["id"], "New question", "new").status_code == 200
    assert len(calls) == 1


def test_a_late_calendar_confirmation_and_a_live_hold_belong_only_to_the_source(client, google, monkeypatch):
    from app.api.routers import agent_google
    from app.services import agent_ask
    from app.services.agent_actions import AgentActions
    from app.services.google_connections import GoogleConnections

    http, store, calls = client
    http.app.include_router(agent_google.router)
    monkeypatch.setattr(agent_google, "db_firestore", store.db)
    connections = GoogleConnections(store.db, google.wire)
    actions = AgentActions(store.db, connections=connections)
    monkeypatch.setattr(agent_google, "AgentActions", lambda db: actions)
    source, turns = chat(store, ("Calendar?", "Prepared"), ("Later", "Second"), google_data=True, google_consent=True)
    event = {"calendar_id": "primary", "event_id": "event1", "update": False, "fields": {"summary": "Meeting"}}
    proposal = actions.prepare(UID, source, turns[0], "calendar_event", connection(connections, UID),
                               "calendar_write", event, {"after": event["fields"]})
    _, running = pending(store, chat_id=source, request_id="running", question="Still working")
    receipt = store.receipt_ref(UID, source, running["id"])
    receipt.set({"run_status": "running"})
    hold = {**agent_ask.hold("confirm", "Proceed?"), "id": "a1b2c3d4e5f6"}
    store.set_hold(UID, source, running["id"], hold)
    result = http.post(f"/agent/chats/{source}/branch", json={"turn_id": turns[0]}, headers=AUTH)
    assert result.status_code == 201, result.text
    target = result.json()["chat_id"]
    assert said(store, target) == [("Calendar?", "Prepared")]
    assert not store.receipt_ref(UID, target, running["id"]).get().exists
    assert not store._chat_ref(UID, target).get().to_dict().get("agent_lock_until")

    def confirm(chat_id, headers=AUTH):
        return http.post(f"/agent/chats/{chat_id}/actions/{proposal['id']}/confirm",
                         json={"expected_hash": proposal["hash"]}, headers=headers)

    def decide(chat_id):
        return http.post(f"/agent/chats/{chat_id}/requests/running/hold",
                         json={"id": hold["id"], "action": "continue"}, headers=AUTH)

    assert actions.list(UID, target) == []
    assert confirm(target).status_code == 409
    assert confirm(source, {"Authorization": "Bearer other"}).status_code == 404
    refused = decide(target)
    assert refused.status_code == 409 and refused.json()["code"] == "not_running"
    assert store.open_hold(UID, source, running["id"]) == hold
    assert not google.wire.calls and actions.list(UID, source)[0]["status"] == "pending"
    google.wire.handler = lambda method, url, kwargs: {"id": kwargs["json"]["id"]}
    assert confirm(source).json()["action"]["status"] == "succeeded"
    assert decide(source).status_code == 200
    assert receipt.get().to_dict()["hold_decision"] == {"id": hold["id"], "action": "continue"}
    assert confirm(target).status_code == 409
    assert [call[0] for call in google.wire.calls] == ["POST"]
    assert not calls and not store.receipt_ref(UID, target, running["id"]).get().exists
    data = http.get(f"/agent/chats/{target}/actions", headers=AUTH).json()
    assert data["actions"] == [] and data["google_data"] and not data["google_consent"]


def test_a_branch_ends_before_an_answer_still_being_written(store):
    source, turns = chat(store, ("One", "First"))
    _, running = pending(store, chat_id=source, request_id="r", question="Running")
    with pytest.raises(TurnStatusConflict):
        chat_branches.branch(store, UID, source, running["id"])
    made, newest = chat_branches.branch(store, UID, source)
    assert newest == turns[0] and said(store, made["id"]) == [("One", "First")]
    with pytest.raises(ChatNotFound):
        chat_branches.branch(store, UID, source, "f" * 32)
    empty = store.create_chat(UID, execution_mode="agent")["id"]
    with pytest.raises(ChatNotFound):
        chat_branches.branch(store, UID, empty)


def test_a_temporary_chat_is_not_kept_by_branching_it(store):
    hidden = store.create_chat(UID, execution_mode="agent", temporary=True)["id"]
    answered(store, hidden, "Secret", "Answer")
    with pytest.raises(TurnStatusConflict):
        chat_branches.branch(store, UID, hidden)


def test_a_history_summary_covers_the_same_messages_in_the_branch(store):
    source, _ = chat(store, ("One", "First"), ("Two", "Second"))
    summary = agent_compaction.summary_message("Earlier: One.")["content"]
    answered(store, source, "Three", "Third", agent_history_summary={"content": summary, "through": 1})
    made, _ = chat_branches.branch(store, UID, source)
    heard = read(store, made["id"])
    assert heard == read(store, source) and heard[0] == summary and heard[1:3] == ["Two", "Second"]


def test_a_failed_copy_leaves_no_half_chat(store, monkeypatch):
    source, _ = chat(store, ("One", "First"))
    before = {path for path in store.db.documents if len(path) == 4 and path[2] == "chats"}

    def broken(*_args):
        raise RuntimeError("storage")
    monkeypatch.setattr(chat_branches, "_write_all", broken)
    with pytest.raises(RuntimeError):
        chat_branches.branch(store, UID, source)
    assert {path for path in store.db.documents if len(path) == 4 and path[2] == "chats"} == before


def test_a_chat_being_deleted_is_neither_copied_nor_given_a_side_chat(store, monkeypatch):
    source, _ = chat(store, ("One", "First"))
    side = chat_branches.open_side(store, UID, source)[0]
    answered(store, side, "Aside", "Beside")
    chats = lambda: {path[3] for path in store.db.documents if len(path) == 4 and path[2] == "chats"}  # noqa: E731
    before, write = chats(), chat_branches._write_all

    def deleted_meanwhile(*args):
        store._chat_ref(UID, source).update({"status": CHAT_STATUS_DELETING})
        return write(*args)
    monkeypatch.setattr(chat_branches, "_write_all", deleted_meanwhile)
    with pytest.raises(ChatNotFound):
        chat_branches.branch(store, UID, source)
    # From here on it is marked before anyone asks.
    monkeypatch.setattr(chat_branches, "_write_all", write)
    for ask in (lambda: chat_branches.branch(store, UID, source), lambda: chat_branches.branch(store, UID, side),
                lambda: chat_branches.open_side(store, UID, source), lambda: chat_branches.side_view(store, UID, source)):
        with pytest.raises(ChatNotFound):
            ask()
    assert chats() == before


@pytest.mark.parametrize("title, named", [
    ("Rome", "Rome (2)"), ("Rome (2)", "Rome (3)"), ("Rome (2026)", "Rome (2026) (2)"), ("", ""), (None, "")])
def test_a_branch_is_named_as_a_second_copy_of_a_file(title, named):
    assert chat_branches.next_title(title) == named


def test_a_long_name_keeps_its_number():
    assert chat_branches.next_title("x" * 120).endswith("x (2)")


def test_files_of_the_copied_messages_are_there_and_cost_no_storage(store, tmp_path, monkeypatch):
    from app.services.agent_files import AgentFiles, FileUnavailable
    monkeypatch.setenv("AGENT_FILES_LOCAL_DIR", str(tmp_path))
    monkeypatch.setenv("UNIT_TEST_MODE", "1")
    files = AgentFiles(store.db)
    source, turns = chat(store, ("One", "First"))
    extraction = {"status": "ready", "parts": [{"locator": "1", "text": "words"}], "warnings": []}

    def saved(name, **extra):
        return files.save(UID, source, raw=name.encode(), name=name, mime="text/plain", extraction=extraction, extra=extra)
    sent, later = saved("sent.txt"), saved("later.txt")
    made_by = saved("made.txt", kind="web_image", turn_id=turns[0])
    store._turn_ref(UID, source, turns[0]).update({"agent_settings": {"file_ids": [sent["id"]]}})
    quota = files.quota_ref(UID).get().to_dict()
    made, _ = chat_branches.branch(store, UID, source)
    assert {file["id"] for file in files.list(UID, made["id"])} == {sent["id"], made_by["id"]} and later
    assert files.download(UID, made["id"], sent["id"])[1] == b"sent.txt"
    # The branch goes: the first chat's files stay, and the quota as it was.
    store.delete_chat(UID, made["id"])
    assert files.download(UID, source, sent["id"])[1] == b"sent.txt"
    assert files.quota_ref(UID).get().to_dict() == quota
    # The first chat goes: its bytes go for the branch too.
    kept, _ = chat_branches.branch(store, UID, source)
    store.delete_chat(UID, source)
    with pytest.raises(FileUnavailable):
        files.download(UID, kept["id"], sent["id"])


def test_google_data_keeps_its_rules_and_the_branch_asks_for_its_own_consent(store):
    source, _ = chat(store, ("One", "First"), google_data=True, google_consent=True)
    made, _ = chat_branches.branch(store, UID, source)
    data = store._chat_ref(UID, made["id"]).get().to_dict()
    assert data["google_data"] is True and "google_consent" not in data


def test_the_route_lists_the_branch_in_the_same_project(client):
    http, store, _ = client
    source, turns = chat(store, ("One", "First"), ("Two", "Second"))
    bookmarks = store.db.collection("users").document(UID).collection("bookmarks")
    bookmarks.document("b_agent_source").set({"chat_id": source, "project_id": "p_abcdefghijkl"})
    import app.api.routers.agent as agent
    listed = agent._project_exists
    agent._project_exists = lambda uid, project: project == "p_abcdefghijkl"
    try:
        made = http.post(f"/agent/chats/{source}/branch", headers=AUTH,
                         json={"turn_id": turns[0], "bookmark_id": "b_agent_source"})
    finally:
        agent._project_exists = listed
    assert made.status_code == 201, made.text
    meta = made.json()["bookmark_meta"]
    assert meta["title"] == "Trip to Rome (2)" and meta["project_id"] == "p_abcdefghijkl"
    saved = bookmarks.document(meta["id"]).get().to_dict()
    assert saved["chat_id"] == made.json()["chat_id"] and saved["agent_turn_position"] == 1
    assert saved["responses"]["consensus"] == "First"
    assert http.post(f"/agent/chats/{'0' * 32}/branch", json={}, headers=AUTH).status_code == 404
    assert http.post(f"/agent/chats/{source}/branch", json={}).status_code == 401


def test_helpers_and_work_log_of_a_copied_message_are_read_where_they_were_written(client):
    http, store, _ = client
    source, turns = chat(store, ("One", "First"))
    store.agent_ref(UID, source, turns[0], "a" * 32).set({"id": "a" * 32, "status": "done", "title": "Helper"})
    store._turn_ref(UID, source, turns[0]).collection("work_log").document("000001").set({"seq": 1, "kind": "start"})
    made, _ = chat_branches.branch(store, UID, source)
    path = f"/agent/chats/{made['id']}/turns/{turns[0]}"
    assert [item["title"] for item in http.get(f"{path}/agents", headers=AUTH).json()["agents"]] == ["Helper"]
    assert http.get(f"{path}/agents/{'a' * 32}", headers=AUTH).json()["agent"]["title"] == "Helper"
    assert [entry["seq"] for entry in http.get(f"{path}/work-log", headers=AUTH).json()["entries"]] == [1]
    store.delete_chat(UID, source)
    assert http.get(f"{path}/agents", headers=AUTH).json()["agents"] == []


# --- A side chat -----------------------------------------------------------------


def ask(http, chat_id, question, request_id, **fields):
    return http.post("/agent", headers=AUTH, json={"chat_id": chat_id, "question": question,
                     "client_request_id": request_id, "bookmark_id": "b_side", **fields})


def test_a_side_question_knows_the_chat_as_it_stands_and_leaves_no_trace_in_it(client):
    http, store, calls = client
    main, _ = chat(store, ("One", "First"))
    before = store._chat_ref(UID, main).get().to_dict()
    side = http.post(f"/agent/chats/{main}/side", json={}, headers=AUTH).json()["chat_id"]
    assert "event: final" in ask(http, side, "What does First mean?", "s1").text
    words = [message["content"] for message in calls[-1]["messages"]]
    assert words[1:3] == ["One", "First"] and words[3].endswith("What does First mean?")
    assert chat_branches.SIDE_NOTE in words[3]
    assert prompt_defaults.AGENT_TEMPORARY_CHAT_PROMPT not in words[0]
    names = {tool["function"]["name"] for tool in calls[-1].get("tools") or [] if tool.get("type") == "function"}
    assert "compare_models" in names
    assert not {"create_document", "prepare_settings_change", "read_settings", "show_image", "open_workspace",
                "update_memory", "prepare_watch"} & names
    # The chat goes on meanwhile: the next side question reads that too, then its own messages.
    answered(store, main, "Two", "Second")
    ask(http, side, "And now?", "s2")
    words = [message["content"] for message in calls[-1]["messages"]]
    assert words[1:5] == ["One", "First", "Two", "Second"]
    assert words[5].endswith("What does First mean?") and words[7].endswith("And now?")
    # Nothing of it reached the chat, the sidebar or a chat's search.
    after = store._chat_ref(UID, main).get().to_dict()
    assert after["side_chat_id"] == side and after["turn_count"] == 2 and before["turn_count"] == 1
    assert said(store, main) == [("One", "First"), ("Two", "Second")]
    assert not store.db.collection("users").document(UID).collection("bookmarks").document("b_side").get().exists
    shown = http.get(f"/agent/chats/{main}/side", headers=AUTH).json()["side"]
    assert shown["chat_id"] == side and [turn["question"] for turn in shown["turns"]] == ["What does First mean?", "And now?"]


def test_a_side_question_hears_what_the_chat_is_working_on(store):
    main, _ = chat(store, ("One", "First"))
    pending(store, chat_id=main, request_id="r", question="A long task")
    beside = chat_branches.Beside(store, UID, main)
    assert beside.position == 1 and len(beside.turns) == 1
    assert beside.note().endswith("still working on this message: A long task")
    quiet, _ = chat(store, ("One", "First"))
    assert chat_branches.Beside(store, UID, quiet).note() == chat_branches.SIDE_NOTE


def test_a_chat_has_one_side_chat_and_both_go_together(client):
    http, store, _ = client
    main, _ = chat(store, ("One", "First"))
    url = f"/agent/chats/{main}/side"
    assert http.get(url, headers=AUTH).json()["side"] is None
    opened = http.post(url, json={}, headers=AUTH).json()
    first = opened["chat_id"]
    assert opened["created"] is True
    again = http.post(url, json={}, headers=AUTH).json()
    assert again["chat_id"] == first and again["created"] is False
    second = http.post(url, json={"fresh": True}, headers=AUTH).json()["chat_id"]
    assert second != first and not store._chat_ref(UID, first).get().exists
    assert http.post(f"/agent/chats/{second}/side", json={}, headers=AUTH).status_code == 409
    store.delete_chat(UID, main)
    assert not store._chat_ref(UID, second).get().exists
    assert not store._temporary_ref(UID, second).get().exists
    assert ask(http, second, "Still there?", "s3").status_code == 404


def test_a_side_question_follows_the_chats_google_rules(client):
    http, store, _ = client
    main, _ = chat(store, ("One", "First"), google_data=True, google_consent=True)
    side, _, _ = chat_branches.open_side(store, UID, main)
    refused = ask(http, side, "What did the mail say?", "g1")
    assert refused.status_code == 422 and "Google" in refused.text


def test_a_kept_side_chat_becomes_a_chat_with_all_it_knew(client):
    http, store, _ = client
    main, _ = chat(store, ("One", "First"))
    side, _, _ = chat_branches.open_side(store, UID, main)
    ask(http, side, "Beside", "k1")
    answered(store, main, "Later", "Unknown to the side chat")
    kept = http.post(f"/agent/chats/{side}/branch", json={}, headers=AUTH).json()
    assert [question for question, _ in said(store, kept["chat_id"])] == ["One", "Beside"]
    data = store._chat_ref(UID, kept["chat_id"]).get().to_dict()
    assert "temporary" not in data and "side_of" not in data and kept["bookmark_meta"]["title"] == "Trip to Rome (2)"
    turns = store.list_turn_details(UID, kept["chat_id"])["turns"]
    assert "temporary" not in turns[1]["agent_settings"] and "side" not in turns[1]["agent_settings"]


def test_a_side_chat_beside_a_temporary_chat_is_not_kept(store):
    hidden = store.create_chat(UID, execution_mode="agent", temporary=True)["id"]
    answered(store, hidden, "Secret", "Answer")
    side, _, _ = chat_branches.open_side(store, UID, hidden)
    answered(store, side, "Beside", "Words")
    with pytest.raises(TurnStatusConflict):
        chat_branches.branch(store, UID, side)


def test_simultaneous_first_side_questions_share_the_same_chat(store, monkeypatch):
    main, _ = chat(store, ("One", "First"))
    create = store.create_chat
    opened = []

    def other_tab(*args, **kwargs):
        monkeypatch.setattr(store, "create_chat", create)
        opened.append(chat_branches.open_side(store, UID, main)[0])
        answered(store, opened[0], "Beside", "First side answer")
        return create(*args, **kwargs)

    monkeypatch.setattr(store, "create_chat", other_tab)
    side, replaced, created = chat_branches.open_side(store, UID, main)
    assert (side, replaced, created) == (opened[0], None, False)
    assert said(store, side) == [("Beside", "First side answer")]
    assert len([p for p in store.db.documents if len(p) == 4 and p[2] == "chats"]) == 2


def test_branch_carries_google_mark_when_data_arrives_during_copy(store, monkeypatch):
    source, _ = chat(store, ("One", "First"))
    read_turns = chat_branches._turns

    def with_google(*args):
        store._chat_ref(UID, source).update({"google_data": True})
        answered(store, source, "Mail", "Private words")
        return read_turns(*args)

    monkeypatch.setattr(chat_branches, "_turns", with_google)
    made, _ = chat_branches.branch(store, UID, source)
    assert said(store, made["id"])[-1] == ("Mail", "Private words")
    assert store._chat_ref(UID, made["id"]).get().to_dict().get("google_data")


def test_a_long_chat_is_copied_a_few_messages_at_a_time(store, monkeypatch):
    source, _ = chat(store, *((f"Q{index}", f"A{index}") for index in range(25)))
    monkeypatch.setenv("CHAT_CURSOR_SECRET", "a-secret-for-the-cursors")
    monkeypatch.setattr(chat_branches, "TURNS_AT_ONCE", 4)
    monkeypatch.setattr(chat_branches, "COPY_WRITES", 3)
    read, written, held = [], [], []
    copied, transaction = chat_branches._copied, store._transaction

    def reading(turn, *args):
        read.append(1)
        return copied(turn, *args)

    def committing(operation):
        if read:
            written.append(1)
            held.append(len(read) - 3 * (len(written) - 1))
            if len(written) == 5:
                store._chat_ref(UID, source).update({"google_data": True})
        return transaction(operation)

    monkeypatch.setattr(chat_branches, "_copied", reading)
    monkeypatch.setattr(store, "_transaction", committing)
    made, _ = chat_branches.branch(store, UID, source)
    assert max(held) <= 4
    copy = chat_store_turns(store, made["id"])
    assert [turn["question"] for turn in copy] == [f"Q{index}" for index in range(25)]
    assert [turn["position"] for turn in copy] == list(range(1, 26))
    # The mark that came while the copy was under way is there as well.
    assert store._chat_ref(UID, made["id"]).get().to_dict()["google_data"] is True


def test_side_question_checks_google_mark_after_reading_the_parent(client, monkeypatch):
    http, store, calls = client
    main, _ = chat(store, ("One", "First"))
    side, _, _ = chat_branches.open_side(store, UID, main)
    page = type(store).history_page

    def with_google(self, uid, chat_id, *args, **kwargs):
        if chat_id == main:
            store._chat_ref(UID, main).update({"google_data": True})
            answered(store, main, "Mail", "Private words")
        return page(self, uid, chat_id, *args, **kwargs)

    monkeypatch.setattr(type(store), "history_page", with_google)
    response = ask(http, side, "What happened?", "side")
    assert response.status_code == 422 and not calls


def test_a_branch_freezes_a_handed_over_answer_without_its_running_review(store):
    from datetime import datetime, timezone
    source, _ = chat(store)
    fixed = datetime.now(timezone.utc)
    turn = answered(store, source, "One", "Already answered", status="pending", agent_answer_fixed_at=fixed,
                    agent_review={"status": "running"})
    made, _ = chat_branches.branch(store, UID, source, turn)
    copy = store.get_turn(UID, made["id"], turn)
    assert copy["status"] == "completed" and copy["consensus"] == "Already answered"
    assert copy["agent_review"]["status"] == "failed"
    assert store.get_turn(UID, source, turn)["status"] == "pending"


def test_reopening_a_long_side_chat_includes_the_running_question(store, monkeypatch):
    monkeypatch.setattr(chat_branches, "TURN_PAGE_SIZE_MAX", 2)
    main, _ = chat(store, ("One", "First"))
    side, _, _ = chat_branches.open_side(store, UID, main)
    answered(store, side, "One", "First")
    answered(store, side, "Two", "Second")
    pending(store, chat_id=side, question="Still running", request_id="side3")
    result = chat_branches.side_view(store, UID, main)
    assert [turn["question"] for turn in result["turns"]] == ["Two", "Still running"]
    assert result["turns"][-1]["client_request_id"] == "side3"


def test_side_deletion_stops_the_pending_run_and_archive_keeps_it(client, monkeypatch):
    from app.api.routers import bookmarks
    from app.services.agent_background import agent_background
    http, store, _ = client
    http.app.include_router(bookmarks.router)
    monkeypatch.setattr(bookmarks, "db_firestore", store.db)
    monkeypatch.setattr(bookmarks, "verify_user_token", lambda token: UID)
    stops = []
    monkeypatch.setattr(agent_background, "stop_chat", lambda uid, chat_id: stops.append(chat_id))
    main, _ = chat(store, ("One", "First"))
    entry = store.db.collection("users").document(UID).collection("bookmarks").document("b_archive")
    entry.set({"chat_id": main, "execution_mode": "agent", "mode": "Agent"})
    side, _, _ = chat_branches.open_side(store, UID, main)
    pending(store, chat_id=side, question="Still running", request_id="side3")
    result = http.patch("/bookmarks/b_archive/archive", json={"archived": True}, headers=AUTH)
    assert result.status_code == 200 and not stops
    assert chat_branches.side_view(store, UID, main)["turns"][-1]["status"] == "pending"
    store.request_chat_deletion(UID, main)
    assert set(stops) == {main, side}
    assert store.run_chat_deletion(UID, main)
    assert not store._chat_ref(UID, side).get().exists


def test_side_retry_after_lost_reply_and_interrupted_deletion(client):
    http, store, calls = client
    main, _ = chat(store, ("One", "First"))
    url = f"/agent/chats/{main}/side"
    old = http.post(url, json={}, headers=AUTH).json()["chat_id"]
    # No response and no background worker between the commit and the retry.
    new, replaced, created = chat_branches.open_side(store, UID, main, fresh=True, replaces=old)
    assert replaced == old and created
    assert store._deletion_job_ref(UID, old).get().exists
    assert store._chat_ref(UID, old).get().to_dict()["status"] == "deleting"
    assert http.get(url, headers=AUTH).json()["side"] == {"chat_id": new, "replaces": old, "turns": []}
    assert "event: final" in ask(http, new, "Why?", "one-send").text
    retry = http.post(url, json={"fresh": True, "replaces": old}, headers=AUTH)
    assert retry.json()["chat_id"] == new
    ask(http, new, "Why?", "one-send")
    assert len(calls) == 1
    assert len(said(store, new)) == 1 and said(store, main) == [("One", "First")]
    assert store.run_chat_deletion(UID, old)
    assert not store._chat_ref(UID, old).get().exists
    assert chat_branches.open_side(store, UID, main, fresh=True, replaces=old) == (new, None, False)
    third, _, _ = chat_branches.open_side(store, UID, main, fresh=True, replaces=new)
    assert http.post(url, json={"fresh": True, "replaces": old}, headers=AUTH).status_code == 409
    assert chat_branches.side_view(store, UID, main)["chat_id"] == third


def test_unknown_commit_result_never_cleans_up_the_current_side_chat(store, monkeypatch):
    main, _ = chat(store, ("One", "First"))
    transaction = store._transaction

    def lost_reply(operation):
        result = transaction(operation)
        if store._chat_ref(UID, main).get().to_dict().get("side_chat_id"):
            raise TimeoutError("commit response lost")
        return result

    with monkeypatch.context() as patch:
        patch.setattr(store, "_transaction", lost_reply)
        with pytest.raises(TimeoutError):
            chat_branches.open_side(store, UID, main)
    linked = store._chat_ref(UID, main).get().to_dict()["side_chat_id"]
    assert store._chat_ref(UID, linked).get().exists
    assert chat_branches.open_side(store, UID, main) == (linked, None, False)
    assert said(store, main) == [("One", "First")]
