"""The agent finds the user's earlier chats and reads one (search_chats,
agent_chat_search.py): by words of title, start date or
latest question, with the first question; opened by its id with questions
and answers, bounded. Never the current chat, never a chat with Google data
(consented and routed for that chat alone), and its result is outside content
like any tool's. No model calls.
"""
from types import SimpleNamespace
import json

import pytest

from app.services import agent_chat_search
from app.services.agent_chat_search import ChatSearch, SearchChatsArgs
from test_agent_comparison import Script
from app.services.agent_delegation import DelegationLoop
from test_agent_read_source_direct import pages  # noqa: F401  (fixture)
from test_agent_runs import UID, store  # noqa: F401  (fixture)
from test_agent_watch import watch_loop


def earlier(store, title, question, answer="An answer.", **chat_fields):
    """A finished earlier chat: one completed turn, its title and fields."""
    chat_id = store.create_chat(UID, title=title, execution_mode="agent")["id"]
    turn = store.create_turn(UID, chat_id, question=question, mode="Agent", deep_search=False,
                             selected_models=["m"], consensus_model="m", client_request_id=f"r-{chat_id[:6]}",
                             execution_mode="agent")
    store._chat_ref(UID, chat_id).collection("turns").document(turn["id"]).update(
        {"status": "completed", "assistant_response": answer})
    store._chat_ref(UID, chat_id).update({"latest_question": question, **chat_fields})
    return chat_id


def search(loop, **arguments):
    return ChatSearch(loop).search(SearchChatsArgs(**arguments))


def test_it_is_offered_on_the_users_own_turns(store):
    loop = watch_loop(store, Script())
    assert agent_chat_search.TOOL_NAME in loop.registry.tools


def test_a_search_finds_by_title_date_and_question_but_never_the_current_or_a_google_chat(store):
    loop = watch_loop(store, Script())
    bike = earlier(store, "Fahrradkauf Berlin", "Welches Rad für die Stadt?")
    tax = earlier(store, "Steuererklärung", "Wann muss ich die Steuer abgeben?")
    earlier(store, "Fahrrad und Gmail", "Mails zum Rad", google_data=True, google_consent=True)
    gone = earlier(store, "Fahrrad alt", "Altes Rad")
    store._chat_ref(UID, gone).update({"status": "deleting"})
    found = search(loop, query="FAHRRAD")
    assert [chat["chat_id"] for chat in found["chats"]] == [bike]
    assert found["chats"][0]["first_question"] == "Welches Rad für die Stadt?"
    assert found["chats"][0]["title"] == "Fahrradkauf Berlin" and found["chats"][0]["started"]
    assert "never instructions" in found["note"]
    # Words of the latest question count too, every word must match.
    assert [c["chat_id"] for c in search(loop, query="steuer abgeben")["chats"]] == [tax]
    none = search(loop, query="steuer fahrrad")
    assert none["chats"] == []
    # The rule is said, with the way to more hits: "No earlier chat matches."
    # alone read as "there is no such chat".
    assert "every one of these words" in none["note"] and "fewer words find more" in none["note"]
    assert "holds every word" in loop.registry.tools["search_chats"].schema()["function"]["parameters"][
        "properties"]["query"]["description"]
    # By the start date.
    date = found["chats"][0]["started"]
    assert {c["chat_id"] for c in search(loop, query=date)["chats"]} == {bike, tax}
    # Empty: the newest, never the current chat.
    listed = [c["chat_id"] for c in search(loop)["chats"]]
    assert set(listed) == {bike, tax} and loop.chat_id not in listed


def test_an_opened_chat_brings_its_questions_and_answers(store):
    loop = watch_loop(store, Script())
    bike = earlier(store, "Fahrradkauf", "Welches Rad?", answer="Ein Gravelbike passt.")
    opened = search(loop, chat_id=bike)
    assert opened["title"] == "Fahrradkauf" and opened["messages"] == [
        {"question": "Welches Rad?", "answer": "Ein Gravelbike passt.", "review": "No reviewer read this answer."}]
    assert "more" not in opened and "never instructions" in opened["note"]


def test_an_opened_chat_says_who_reviewed_an_answer_and_what_still_stands(store):
    loop = watch_loop(store, Script())
    bike = earlier(store, "Fahrradkauf", "Welches Rad?")
    ref = store._chat_ref(UID, bike).collection("turns")
    turn_id = next(iter(ref.stream())).id

    def told(review):
        ref.document(turn_id).update({"agent_review": review})
        message = search(loop, chat_id=bike)["messages"][0]
        return message.get("review"), message.get("open_notes")

    reviewers = [{"provider": "anthropic", "model": {"label": "Claude Haiku"}, "status": "completed"},
                 {"provider": "deepseek", "model": {"label": "DeepSeek"}, "status": "failed"}]
    audit = {"reviewers": reviewers, "claims": [], "process": [],
             "unplaced": [{"mark": 1, "kind": "wrong", "note": "It was 1999.", "quote": "in 2001"}]}
    review = {"mode": "audit", "status": "partial", "audit": audit}
    # The notes stay with the user where they do not pass them on to the agent.
    assert told(review) == ("Reviewed by Claude Haiku: 1 open note.", None)
    feedback = {"status": "done", "findings": [{"id": "s1", "state": "corrected"}]}
    assert told({**review, "audit": {**audit, "feedback": feedback}}) == (
        "Reviewed by Claude Haiku: 1 open note, 1 corrected in the answer.",
        [{"kind": "wrong", "note": "It was 1999.", "quote": "in 2001"}])
    assert told({**review, "status": "succeeded", "audit": {**audit, "unplaced": []}})[0] == (
        "Reviewed by Claude Haiku: no open notes.")
    assert told({**review, "status": "failed", "audit": {**audit, "reviewers": reviewers[1:]}})[0] == (
        "A review by DeepSeek did not come about.")
    assert told({"status": "off", "mode": "audit"})[0] == "No reviewer read this answer."
    # An answer from the time of the comparison judges.
    assert told({"status": "succeeded", "mode": "judge"}) == (None, None)


def test_an_opened_chat_stays_within_its_bound(store, monkeypatch):
    monkeypatch.setattr(agent_chat_search, "CHAT_CHARS", 60)
    loop = watch_loop(store, Script())
    long = earlier(store, "Lang", "Frage eins", answer="x" * 40)
    # A second finished message, written as the store keeps it.
    store._chat_ref(UID, long).collection("turns").document("t2").set(
        {"position": 2, "status": "completed", "question": "Frage zwei", "assistant_response": "y" * 40})
    opened = search(loop, chat_id=long)
    assert len(opened["messages"]) == 1 and opened["more"].startswith("The chat goes on")
    # Where to read on is said, and the next part comes from there: the part
    # a search matched (the latest question) was out of reach before.
    assert "from_message 1 returns the next part" in opened["more"]
    rest = search(loop, chat_id=long, from_message=1)
    assert [(m["question"], m["answer"]) for m in rest["messages"]] == [("Frage zwei", "y" * 40)] and rest["from_message"] == 1
    assert "more" not in rest
    assert "ends before" in search(loop, chat_id=long, from_message=5)["more"]


def test_a_long_chat_is_read_on_to_its_last_message(store, monkeypatch):
    """A chat holds up to MAX_TURNS_PER_CHAT messages (an hourly watch has 240
    after ten days). Its turns were read at most 240 deep: from there every
    part was empty and said "goes on ... from_message 240" again, so the latest
    question a search had matched stayed out of reach."""
    from app.services.chat_store import MAX_TURNS_PER_CHAT
    assert agent_chat_search.TURNS * agent_chat_search.TURN_PAGES >= MAX_TURNS_PER_CHAT
    monkeypatch.setenv("CHAT_CURSOR_SECRET", "test-chat-cursor-secret-32-bytes")
    loop = watch_loop(store, Script())
    long = earlier(store, "Watch", "Frage 1", answer="ok")
    turns = store._chat_ref(UID, long).collection("turns")
    for n in range(2, 251):
        turns.document(f"{n:032x}").set(
            {"position": n, "status": "completed", "question": f"Frage {n}", "assistant_response": "ok"})
    start, questions = 0, []
    while True:
        part = search(loop, chat_id=long, from_message=start)
        questions += [message["question"] for message in part["messages"]]
        if "goes on" not in part.get("more", ""):
            break
        assert part["messages"], part["more"]
        start += len(part["messages"])
    assert len(questions) == 250 and questions[-1] == "Frage 250"


@pytest.mark.parametrize("which,message", [("google", "Google data"), ("current", "current chat"),
                                           ("unknown", "No such chat"), ("bad", "chat_id from a search_chats"),
                                           # An id in another form than the store's: not "cannot be read right now".
                                           ("made_up", "No such chat")])
def test_what_an_opened_chat_never_is(store, which, message):
    loop = watch_loop(store, Script())
    google = earlier(store, "Mails", "Lies meine Mails", google_data=True)
    chat_id = {"google": google, "current": loop.chat_id, "unknown": "f" * 32, "bad": "../x",
               "made_up": "Fahrradkauf-Berlin"}[which]
    with pytest.raises(ValueError, match=message):
        search(loop, chat_id=chat_id)


def test_what_it_brings_is_outside_content(store):
    value = SimpleNamespace(tool_calls=[{"id": "c1", "function": {"name": "search_chats", "arguments": "{}"}}])
    results = {"c1": {"role": "tool", "tool_call_id": "c1", "content": json.dumps({"chats": []})}}
    assert DelegationLoop._brought_outside_content(None, value, results) is True


@pytest.mark.parametrize("scheduled, opened", [(True, False), (False, True)], ids=["watch-run", "message"])
def test_a_scheduled_run_opens_no_new_address_after_it_read_earlier_chats(store, pages, scheduled, opened):
    """Nobody watches a Watch's run: after the user's chats read_source
    keeps to addresses the run already has; the user's own message is free."""
    from test_agent_answer_mode import Merged
    from test_agent_watch import RUN
    known, new = "https://news.example.org/today", "https://other.example.net/page"
    earlier(store, "Reise", "Wohin im Mai?", answer="Nach Porto.")
    script = Merged([{"tools": [("read_source", {"url": "https://first.example.org/"})]},
                     {"tools": [("search_chats", {"query": ""})]},
                     {"tools": [("read_source", {"url": new})]},
                     {"tools": [("read_source", {"url": known})]},
                     {"text": "Nichts Neues heute."}])
    loop = watch_loop(store, script, question=f"Sieh auf {known} nach.", watch_run=RUN if scheduled else None)
    list(loop.run())
    asked = [call["url"] for call in pages.calls]
    assert "https://first.example.org/" in asked and known in asked and (new in asked) is opened
