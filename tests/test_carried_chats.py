"""A conversation from the user's own computer goes on at consens: what was
said, once, and only where nothing has happened meanwhile."""
import base64
from datetime import datetime

import pytest
from fastapi import HTTPException

from app.api.routers import agent_files as file_routes, bookmarks, chat_branches as routes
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


def test_carried_answer_times_are_bounded_by_start_and_import(client):
    http, store = client
    created = "2024-01-10T10:00:00+00:00"
    turns = [turn(key, created_at=created, **fields) for key, fields in [
        ("a", {"completed_at": "2024-01-10T11:03:00+01:00"}),
        ("b", {"completed_at": "2024-01-09T10:01:00Z"}),
        ("c", {}),
    ]]
    made = carry(http, body(*turns))
    first, second, third = store.list_turn_details(UID, made.json()["chat_id"])["turns"]
    assert first["completed_at"] == datetime.fromisoformat("2024-01-10T10:03:00+00:00")
    assert second["completed_at"] == third["completed_at"] == datetime.fromisoformat(created)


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


PLACES = {"reaches": True, "folder": "", "devices": ["Annas-MacBook"], "users": ["anna"], "roots": [], "files": ["src/pay.js"]}
WRITTEN = "It is in /Users/anna/shop/src/pay.js on Annas-MacBook. [S1]"
CONFIRMED = {"question": "question a", "answer": "It is in …/pay.js on ….", "sources": [], "plan": "claude", "label": "Claude Opus"}


@pytest.fixture
def shared(client, monkeypatch):
    """Prepares an answer for its public page, and shows what the page would say."""
    http, store = client
    http.app.include_router(bookmarks.router)
    for module in (bookmarks, share_snapshots):
        monkeypatch.setattr(module, "db_firestore", store.db)
    monkeypatch.setattr(bookmarks, "verify_user_token", lambda token: UID)

    def prepare(chat_id, turn_id, confirmed=None):
        answer = http.post(f"/agent/chats/{chat_id}/turns/{turn_id}/share-result", headers=AUTH, **({"json": confirmed} if confirmed else {}))
        if answer.status_code != 200:
            return answer.status_code, answer.json()["detail"]
        return 200, share_snapshots.get_pending_result(UID, answer.json()["result_id"], db=store.db)
    return http, store, prepare


def test_an_answer_from_the_computer_is_shared_as_it_is_there(shared):
    http, store, prepare = shared
    source = {"id": "S1", "url": "http://fritz.box/plans", "title": "Router"}
    chat_id = carry(http, body(turn("a", answer=WRITTEN, sources=[source], place_names=PLACES, made_images=2))).json()["chat_id"]
    kept = store.get_turn(UID, chat_id, "a" * 32)
    assert (kept["answer_origin"], kept["place_names"], kept["made_images"]) == ("plan", PLACES, 2)
    branched, turn_id = chat_branches.branch(store, UID, chat_id, "a" * 32)
    assert store.get_turn(UID, branched["id"], turn_id)["place_names"] == PLACES
    for chat, one in ((chat_id, "a" * 32), (branched["id"], turn_id)):
        # A page that cannot show it first gets no link, and nothing is kept for one.
        assert prepare(chat, one) == (409, bookmarks.SHARE_NEEDS_PREVIEW)
        status, page = prepare(chat, one, CONFIRMED)
        assert (status, page["consensus_md"], page["answer_origin"], page["sources"]) == (200, CONFIRMED["answer"], "plan", [])
        assert "anna" not in str({name: value for name, value in page.items() if name != "owner_uid"}).lower()
        view = share_snapshots.consensus_model_view(page["consensus_model"], page["answer_model_label"])
        assert (view["provider"], view["model"]) == ("Anthropic", "Claude Opus")
    assert share_snapshots.build_agent_pending_result(UID, kept) is None


def test_the_entry_of_such_a_chat_offers_no_other_way(shared):
    http, store, _ = shared
    given = body(turn("a", answer=WRITTEN), bookmark_id="b_agent_new")
    assert carry(http, given).status_code == 201
    answer = http.post("/bookmark/consensus/share-result", headers=AUTH, json={"bookmarkId": "b_agent_new"})
    assert (answer.status_code, answer.json()["detail"]) == (409, bookmarks.SHARE_NEEDS_PREVIEW)


def test_what_comes_back_from_the_computer_is_never_an_answer_of_consens(shared):
    http, store, prepare = shared
    chat_id = carry(http, body(turn("a", model_id="anthropic/claude-haiku", label="Claude Haiku"), turn("b", model_id="", label=""))).json()["chat_id"]
    for letter in "ab":
        assert prepare(chat_id, letter * 32)[0] == 409
        assert prepare(chat_id, letter * 32, {**CONFIRMED, "plan": None})[1]["answer_origin"] == "plan"


def test_a_passage_of_it_in_a_later_question_stays_in_the_chat(shared):
    http, store, prepare = shared
    chat_id = carry(http, body(turn("a", answer=WRITTEN))).json()["chat_id"]
    quote = f"“{WRITTEN}”"
    plain, only = [answered(store, chat_id, question, "Because.") for question in
                   (f"Why there?\n\nQuoted from the previous answer:\n{quote}", f"Please comment on this passage from the previous answer:\n{quote}")]
    for one, asked in ((plain, "Why there?"), (only, "Please comment on this passage from the previous answer.")):
        status, page = prepare(chat_id, one)
        assert (status, page["question"], page["consensus_md"], "answer_origin" in page) == (200, asked, "Because.", False)
    # consens names itself the author only of what it wrote.
    assert prepare(chat_id, plain, CONFIRMED)[0] == 409
    home, turns = chat(store, ("Why?\n\nQuoted from the previous answer:\n“First”", "Second"))
    assert "First" in prepare(home, turns[-1])[1]["question"], "a chat without such an answer says all of it"


def test_a_temporary_conversation_says_so_with_each_of_its_messages(shared):
    http, store, prepare = shared
    chat_id = carry(http, body(turn("a"), temporary=True)).json()["chat_id"]
    assert store.get_turn(UID, chat_id, "a" * 32)["agent_settings"]["temporary"] is True
    assert prepare(chat_id, "a" * 32, CONFIRMED)[0] == 409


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


def test_long_reports_keep_the_original_request_and_the_last_exchange_in_the_model_context(client):
    from app.services.agent_runs import CONTEXT_CHAR_LIMIT, HISTORY_OMITTED_NOTE
    http, store = client
    first = 'Do not edit files. Quote "make" only.'
    report = "a" * 190_000 + "End of report"
    given = body(turn("a", question=first), turn("b", question="Last question", answer=report))
    made = carry(http, given)
    assert made.status_code == 201
    chat_id = made.json()["chat_id"]
    _, target = pending(store, chat_id=chat_id, question="Continue?", request_id="continue")
    messages = store.messages(UID, chat_id, target)
    history = "\n".join(message["content"] for message in messages[1:-1])
    assert "Do not edit files" in history and "make" in history and "quotation" in history
    assert "Last question" in history and history.endswith("End of report")
    assert "[…]" in history and HISTORY_OMITTED_NOTE in messages[-1]["content"]
    assert len(history) < CONTEXT_CHAR_LIMIT
    assert store.get_turn(UID, chat_id, "b" * 32)["assistant_response"] == report


def test_a_second_follow_up_keeps_the_quoted_request_and_report_beside_the_new_exchange(client):
    http, store = client
    given = body(turn("a", question="No changes."), turn("b", answer="x" * 190_000 + "End of report"))
    chat_id = carry(http, given).json()["chat_id"]
    answered(store, chat_id, "Continue?", "Yes.")
    history = "\n".join(read(store, chat_id))
    assert "No changes." in history and "End of report" in history
    assert history.endswith("Continue?\nYes.")


def test_returning_to_a_native_first_question_quotes_its_words_and_notes_without_app_context(client):
    http, store = client
    home, _ = chat(store)
    first = answered(store, home, "Read only." + "x" * 7000, "OK", app_context="Internal." * 600, agent_user_notes=["Never edit."])
    assert carry(http, body(turn("a", answer="x" * 190_000 + "Last."), chat=home, after=first)).is_success
    quote = read(store, home)[0]
    assert "Read only." in quote and "Never edit." in quote and "Internal." not in quote


def test_a_branch_marks_quotations_but_does_not_accept_late_files(client):
    from app.services import carried_chats
    from app.services.agent_runs import HISTORY_OMITTED_NOTE
    http, store = client
    given = body(turn("a", question="No changes."), turn("b", answer="x" * 190_000 + "End of report"),
                 **{"from": {"chat": PLAN, "entry": PLAN, "more": True}})
    chat_id = carry(http, given).json()["chat_id"]
    for _ in range(2):
        made, newest = chat_branches.branch(store, UID, chat_id)
        chat_id = made["id"]
        assert not carried_chats.takes(store, UID, chat_id, newest, "c" * 32, answer=True)
    _, target = pending(store, chat_id=chat_id, question="Next?", request_id="continue")
    messages = store.messages(UID, chat_id, target)
    assert "No changes." in messages[1]["content"] and "End of report" in messages[-2]["content"]
    assert "quotations" in messages[-1]["content"] and HISTORY_OMITTED_NOTE in messages[-1]["content"]


def test_a_single_imported_exchange_keeps_both_ends_after_a_follow_up(client):
    http, store = client
    given = body(turn("a", question="No changes.", answer="x" * 190_000 + "End of report"))
    chat_id = carry(http, given).json()["chat_id"]
    answered(store, chat_id, "Continue?", "Yes.")
    summary = {}
    history = "\n".join(read(store, chat_id, summary=summary))
    assert "No changes." in history and "End of report" in history
    assert history.endswith("Continue?\nYes.")
    assert summary["partial"] is True


def test_a_long_return_after_a_summary_keeps_the_request_report_and_summary(client):
    from app.services.agent_compaction import HISTORY_SUMMARY_OPEN
    from app.services.agent_runs import HISTORY_OMITTED_NOTE
    http, store = client
    home, _ = chat(store, ("Keep it local.", "OK"), ("Inspect only.", "Inspected."))
    summary = HISTORY_SUMMARY_OPEN + "\nSaved overview."
    last = answered(store, home, "Anything else?", "No.", agent_history_summary={"through": 2, "content": summary})
    report = "x" * 190_000 + "End of report"
    given = body(turn("a", question="Final question", answer=report), chat=home, after=last)
    assert carry(http, given).is_success
    _, target = pending(store, chat_id=home, question="Next?", request_id="continue")
    messages = store.messages(UID, home, target)
    assert messages[1]["content"] == summary
    assert "Keep it local." in messages[2]["content"]
    assert messages[-3]["content"] == "Final question" and messages[-2]["content"].endswith("End of report")
    assert HISTORY_OMITTED_NOTE in messages[-1]["content"] and "quotations" in messages[-1]["content"]
    assert store.get_turn(UID, home, "a" * 32)["assistant_response"] == report


def test_a_summary_covering_the_import_does_not_turn_local_answers_into_imports(client):
    from app.services.agent_compaction import HISTORY_SUMMARY_OPEN
    http, store = client
    chat_id = carry(http, body(turn("a", question="Before summary."))).json()["chat_id"]
    summary = HISTORY_SUMMARY_OPEN + "\nSaved overview."
    answered(store, chat_id, "Later.", "x" * 190_000, agent_history_summary={"through": 1, "content": summary})
    assert read(store, chat_id) == [summary]


@pytest.mark.parametrize("model_id", ["plan:claude:opus", ""])
def test_a_carried_reply_keeps_the_proven_model(client, model_id):
    http, store = client
    made = carry(http, body(turn("a", model_id=model_id, label="Claude Opus 5.7", answered_model="claude-opus-5-7")))
    assert made.status_code == 201
    first, = store.list_turn_details(UID, made.json()["chat_id"])["turns"]
    assert first["agent_settings"]["answered_model"] == "claude-opus-5-7"
