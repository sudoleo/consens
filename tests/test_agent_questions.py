"""Questions an answer leaves to the user (app/services/agent_questions.py)."""
import json
import re
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers import agent, bookmarks as bookmarks_router
from app.core.rate_limit import limiter
from app.services import agent_questions as aq, chat_inbox, persistence_guard, push
from test_agent_audit import ANSWER, Audit, audit_loop
from test_agent_runs import AUTH, UID, api, store  # noqa: F401  (fixtures)
from test_bookmarks import _list_bookmarks
from test_chat_history import FakeChatDatabase

ROOT = Path(__file__).resolve().parent.parent
MAC = {"question": "Mac live?", "options": ["Nein", "Ja"], "recommended": "Ja"}
ICON = {"question": "Welches Symbol?", "options": ["Stern", "Nadel"]}
NONE = {"add": [], "withdraw": []}
CHAT, ENTRY = "c" * 32, "b1"


def entry_with(*questions, **more):
    asked = [{"id": f"0000000{index}", **one} for index, one in enumerate(aq.read(questions))]
    return {"chat_id": CHAT, "query": "Q", aq.FIELD: asked, aq.OPEN_FIELD: bool(asked), **more}


def test_the_computer_has_the_same_limits_and_writes_the_same_text():
    shared = json.loads((ROOT / "tests/fixtures/open_questions.json").read_text("utf-8"))
    for language in ("de", "en"):
        assert aq.as_text(shared["questions"], language) == shared[language]
    there = (ROOT / "connect/questions.mjs").read_text("utf-8")
    for name, value in {"MOST_OPEN": aq.MOST_OPEN, "MOST_OPTIONS": aq.MAX_OPTIONS, "QUESTION_CHARS": aq.QUESTION_CHARS,
                        "OPTION_CHARS": aq.OPTION_CHARS}.items():
        assert re.search(rf"\b{name} = (\d+)", there)[1] == str(value)
    assert f'TOOL = "{aq.TOOL}"' in there


def test_the_recommended_one_comes_first_and_what_is_wrong_is_said():
    assert aq.read([MAC, ICON]) == [{"question": "Mac live?", "options": ["Ja", "Nein"], "recommended": True}, ICON]
    for questions, reason in [
        ([{"question": " ", "options": ["a", "b"]}], "1 to 240"), ([{"question": "Q", "options": ["a"]}], "2 to 4 options"),
        ([{"question": "Q", "options": ["Ja", "ja "]}], "have to differ"), ([{**MAC, "recommended": "Nie"}], "one of the options"),
        ([MAC, MAC], "once"),
    ]:
        with pytest.raises(ValueError, match=reason):
            aq.read(questions)


def test_new_ones_join_the_same_wording_replaces_and_a_fourth_has_to_make_room():
    before = aq.open_in(entry_with(MAC, ICON))
    left = aq.leave(before, NONE, [{**MAC, "options": ["Ja", "Später"]}], [])
    assert left["withdraw"] == ["00000000"] and [one["question"] for one in left["add"]] == ["Mac live?"]
    more = [{"question": name, "options": ["a", "b"]} for name in ("Q1", "Q2")]
    with pytest.raises(ValueError, match="this would make 4.*00000000.*00000001"):
        aq.leave(before, NONE, more, [])
    assert len(aq.leave(before, NONE, more, ["00000000"])["add"]) == 2
    with pytest.raises(ValueError, match="No question with the id ffffffff"):
        aq.leave(before, NONE, [], ["ffffffff"])
    with pytest.raises(ValueError, match="Give questions"):
        aq.leave(before, NONE, [], [])


def test_a_tap_settles_its_own_and_whatever_else_is_written_none():
    entry = entry_with(MAC, ICON)
    stay, settled, told = aq.spoken(entry)
    assert stay == entry[aq.FIELD] and settled == [] and "withdraw it with leave_questions" in aq.note(told)
    stay, settled, told = aq.spoken(entry, ["00000000"])
    assert [one["id"] for one in stay] == ["00000001"] and [one["id"] for one in settled] == ["00000000"]
    assert 'Still open to the user from before: 00000001 "Welches Symbol?"' in aq.note(told)
    shut = {**entry, aq.FIELD: [{**entry[aq.FIELD][0], "closed": True}, entry[aq.FIELD][1]]}
    assert [one["id"] for one in aq.meta(shut)["questions"]] == ["00000001"]
    assert 'closed without an answer: "Mac live?"' in aq.note(aq.spoken(shut)[2])
    assert aq.note(aq.spoken({})[2]) == "" and aq.meta({}) == {}


def turn(turn_id="t1", status="completed", request="r1", left=None):
    return {"id": turn_id, "status": status, "client_request_id": request, **({"open_questions": left} if left else {})}


def test_an_answer_saved_more_than_once_asks_once():
    left = {"ids": ["aaaaaaaa"], "asked": [{"id": "aaaaaaaa", **ICON}], "withdrawn": ["00000000"]}
    entry = entry_with(MAC, **{persistence_guard.SNOOZE_FIELD: 99})
    saved = aq.after_turn(entry, turn(left=left))
    assert [one["id"] for one in saved[aq.FIELD]] == ["aaaaaaaa"] and saved[aq.OPEN_FIELD] is True
    assert saved[persistence_guard.SNOOZE_FIELD] is None, "a question needs the user, whatever they had put off"
    closed = {**entry, **saved, aq.FIELD: []}
    assert aq.after_turn(closed, turn(left=left)) == {}, "it stays settled after the review"


@pytest.fixture
def database(monkeypatch):
    found = FakeChatDatabase()
    found.documents[("users", UID, "bookmarks", ENTRY)] = entry_with(MAC, ICON)
    found.over = []
    monkeypatch.setattr(push, "over", lambda uid, chat, *_args, **_kwargs: found.over.append(chat))
    return found


def ids(database):
    return [one["id"] for one in aq.open_in(database.documents[("users", UID, "bookmarks", ENTRY)])]


def test_two_pages_answer_once_and_a_failed_message_can_come_again(database):
    first, second = ["00000000"], ["00000001"]
    aq.begin(database, UID, ENTRY, CHAT, "r1", first)
    assert ids(database) == second and database.over == []
    aq.begin(database, UID, ENTRY, CHAT, "r1", first)
    with pytest.raises(aq.QuestionsChanged):
        aq.begin(database, UID, ENTRY, CHAT, "r2", first)
    aq.undo(database, UID, ENTRY, CHAT, "r1")
    assert sorted(ids(database)) == first + second, "no turn came of it"
    aq.begin(database, UID, ENTRY, CHAT, "r3", first)
    key = ("users", UID, "bookmarks", ENTRY)
    database.documents[key].update(aq.after_turn(database.documents[key], turn(status="failed", request="r3")))
    aq.begin(database, UID, ENTRY, CHAT, "r4", first)
    aq.begin(database, UID, ENTRY, CHAT, "r5")
    assert ids(database) == ["00000001"] and not database.over, "other words answer nothing"
    aq.begin(database, UID, ENTRY, CHAT, "r5", second)
    assert ids(database) == [] and database.over == [ENTRY]
    with pytest.raises(aq.QuestionsChanged):
        aq.begin(database, UID, ENTRY, CHAT, "r6", second)


def test_words_into_a_running_answer_settle_once_they_are_read(database):
    aq.said(database, UID, ENTRY, CHAT, "a" * 12, ["00000000"])
    assert ids(database) == ["00000001"]
    aq.said(database, UID, ENTRY, CHAT, "a" * 12, ["00000000"])
    with pytest.raises(aq.QuestionsChanged):
        aq.said(database, UID, ENTRY, CHAT, "b" * 12, ["00000000"])
    aq.heard(database, UID, ENTRY, CHAT, "a" * 12, taken_back=True)
    assert ids(database) == ["00000000", "00000001"]
    aq.said(database, UID, ENTRY, CHAT, "c" * 12, ["00000000", "00000001"])
    assert ids(database) == [] and database.over == [ENTRY]
    entry = database.documents[("users", UID, "bookmarks", ENTRY)]
    assert len(aq.after_turn(entry, turn())[aq.FIELD]) == 2, "nobody read it, so they are open again"
    aq.heard(database, UID, ENTRY, CHAT, "c" * 12)
    assert database.documents[("users", UID, "bookmarks", ENTRY)][aq.FIELD] == []


def test_closing_them_and_taking_that_back(database):
    limiter.reset()
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(bookmarks_router.router)
    with patch.object(bookmarks_router, "verify_user_token", return_value=UID), patch.object(bookmarks_router, "db_firestore", database):
        def close(names, closed, entry=ENTRY):
            return TestClient(app).post(f"/bookmarks/{entry}/questions", headers={"Authorization": "Bearer token"}, json={"ids": names, "closed": closed})
        shut = close(["00000000"], True)
        assert [one["id"] for one in shut.json()["bookmark"]["questions"]] == ["00000001"]
        assert len(close(["00000000"], False).json()["bookmark"]["questions"]) == 2
        assert close(["ffffffff"], True).status_code == 409
        assert close(["00000000"], True, "other").status_code == 409
        assert close(["x"], True).status_code == 422


def test_the_list_brings_what_is_open_however_old_it_is(database, monkeypatch):
    monkeypatch.setattr(chat_inbox, "open_to", lambda uid: True)
    from test_bookmarks import LIST_START
    database.documents[("users", "uid-1", "bookmarks", ENTRY)] = {**entry_with(MAC, ICON), "timestamp": LIST_START}
    listed = _list_bookmarks(database, "/bookmarks").json()
    assert [one["id"] for row in listed["bookmarks"] for one in row["questions"]] == ["00000000", "00000001"]


def asking(loop, questions):
    loop.question_tools = aq.QuestionTools(loop)
    loop.question_tools.leave(aq.LeaveQuestionsArgs.model_validate({"questions": questions}), cancellation=None)


def test_the_answer_ends_with_them_and_nobody_sees_that_text_come(store):  # noqa: F811
    loop = audit_loop(store, Audit())
    asking(loop, [MAC])
    events = list(loop.run())
    saved = store.get_turn(UID, loop.chat_id, loop.turn_id)
    left = saved["open_questions"]
    assert saved["consensus"] == f"{ANSWER}\n\n{left['text']}" and left["text"].startswith("**Mac live?**")
    assert "".join(event["text"] for event in events if event and event.get("type") == "delta") == ANSWER
    assert left["asked"][0]["id"] == left["ids"][0] and saved["agent_review"]["status"] == "succeeded"


def test_from_the_answer_to_the_next_message(api, monkeypatch):  # noqa: F811
    client, _store, calls = api
    told = []
    monkeypatch.setattr(push, "over", lambda uid, chat, *_args, **_kwargs: told.append(chat))
    left = [{"ids": ["aaaaaaaa", "bbbbbbbb"], "text": "T", "withdrawn": [],
             "asked": [{"id": "aaaaaaaa", **ICON}, {"id": "bbbbbbbb", "question": "Q2", "options": ["a", "b"]}]}]
    monkeypatch.setattr(aq.QuestionTools, "ended", lambda self: left.pop() if left else None)
    chat_id = client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]

    def send(text, request, **more):
        return client.post("/agent", headers=AUTH, json={"chat_id": chat_id, "question": text, "client_request_id": request, "bookmark_id": "bm", **more})

    def final(response):
        return json.loads(re.search(r"event: final\ndata: (.*)", response.text)[1])
    first = final(send("Bau das", "r1"))
    assert [one["id"] for one in first["bookmark_meta"]["questions"]] == ["aaaaaaaa", "bbbbbbbb"]
    assert first["response"].endswith("\n\nT")
    second = final(send("Stern", "r2", answers=["aaaaaaaa"]))
    assert [one["id"] for one in second["bookmark_meta"]["questions"]] == ["bbbbbbbb"] and told == []
    assert second["turn"]["agent_settings"]["answers"] == ["aaaaaaaa"]
    assert "Still open to the user from before" in json.dumps(calls[-1]["messages"])
    again = send("Stern", "r3", answers=["aaaaaaaa"])
    assert again.status_code == 409 and again.json()["code"] == "questions_changed"
    third = final(send("Mach mal etwas anderes", "r4"))
    assert [one["id"] for one in third["bookmark_meta"]["questions"]] == ["bbbbbbbb"] and told == []
    assert "or it goes on asking" in json.dumps(calls[-1]["messages"])
    left.append({"ids": [], "text": "", "asked": [], "withdrawn": ["bbbbbbbb"]})
    fourth = final(send("Ja, a passt", "r6"))
    assert "questions" not in fourth["bookmark_meta"] and told == ["bm"]
    assert send("x", "r5", answers=["../nope"]).status_code == 422


def test_a_message_that_never_became_a_turn_answers_nothing(api, monkeypatch):  # noqa: F811
    client, found, _calls = api
    chat_id = client.post("/chats", json={"execution_mode": "agent"}, headers=AUTH).json()["chat"]["id"]
    key = ("users", UID, "bookmarks", "bm")
    found.db.documents[key] = entry_with(MAC, chat_id=chat_id)
    body = {"chat_id": chat_id, "question": "Ja", "client_request_id": "r1", "bookmark_id": "bm", "answers": ["00000000"]}
    with monkeypatch.context() as broken:
        broken.setattr(agent.AgentRunStore, "create_turn", lambda *args, **kwargs: (_ for _ in ()).throw(ValueError("no")))
        assert client.post("/agent", json=body, headers=AUTH).status_code == 422
    assert aq.open_in(found.db.documents[key])
    assert "event: final" in client.post("/agent", json=body, headers=AUTH).text
    assert aq.open_in(found.db.documents[key]) == []


def test_a_message_says_it_needs_the_user(monkeypatch):
    told = []
    monkeypatch.setattr(push, "tell", lambda uid, chat, kind, *_args: told.append(kind))
    for left in ({"ids": ["a"]}, {"ids": []}, None):
        run = push.RunNews(UID, "bm")
        run.began -= 60
        run.frame("final", {"turn": {"open_questions": left} if left else {}})
    assert told == [push.WAITING, push.DONE, push.DONE]
