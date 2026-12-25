"""Sharing an Agent answer.

The snapshot is built from the saved turn alone, keeps one link per answer,
and the page leaves out what a direct answer does not have.
"""
import hashlib
import html
import json
import re
from datetime import datetime, timezone
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers import agent as agent_router
from app.api.routers import bookmarks as bookmarks_router
from app.api.routers import chat_history as chat_history_router
from app.api.routers import share as share_router
from app.core.rate_limit import limiter
from app.services import share_snapshots
from app.services.chat_store import ChatStore
from test_chat_history import FakeChatDatabase

UID = "uid-1"
QUESTION = "Is the James Webb telescope still working?"
ANSWER = "Yes. It sends science data every day. [S1]"
MODEL = "anthropic/claude-sonnet-5.5"
SOURCES = [{"id": "S1", "title": "NASA Webb", "url": "https://science.nasa.gov/webb"}]


def _digest(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _answer(provider, label, text, **extra):
    return {"provider": provider.lower(), "provider_label": provider, "model": {"label": label, "model": label.lower()},
            "text": text, "sources": [], "hash": _digest(text), **extra}


def _review(*, text=ANSWER, check_status="succeeded", differences=None, answers=None):
    answers = answers if answers is not None else [
        _answer("OpenAI", "GPT-6 Luna", "It works."),
        _answer("Gemini", "Gemini 3.5 Flash", "It still works."),
        _answer("Grok", "Grok 4.3", "Late answer.", late=True),
    ]
    basis = _digest(json.dumps(answers, sort_keys=True, ensure_ascii=False))
    data = differences if differences is not None else {
        "claims": [{"anchor": "It sends science data every day.", "agree": ["OpenAI", "Gemini"], "dissent": []}],
        "differences": [{
            "claim": "How long it will last",
            "type": "contradiction", "severity": "major",
            "positions": [{"stance": "Until 2040", "models": ["OpenAI"]}, {"stance": "Until 2032", "models": ["Gemini"]}],
        }],
        "models_compared": ["OpenAI", "Gemini"],
        "agreement": {"score": 72, "level": "mostly", "model_count": 2,
                      "major_contradictions": 1, "minor_contradictions": 0, "emphases": 0},
    }
    return {
        "status": check_status, "answer_hash": _digest(text), "answer_version": 1,
        "comparisons": [{"id": "c1", "question": QUESTION, "status": "succeeded", "answers": answers, "basis_hash": basis}],
        "checks": [{"comparison_id": "c1", "basis_hash": basis, "answer_hash": _digest(text), "status": check_status,
                    "differences_data": None if check_status == "off" else data}],
    }


def _agent_turn(**overrides):
    turn = {
        "id": "2" * 32, "status": "completed", "execution_mode": "agent", "question": QUESTION,
        "consensus": ANSWER, "sources": SOURCES, "consensus_model": MODEL,
        "agent_settings": {"label": "Claude Sonnet 5.5", "model": MODEL},
        "completed_at": datetime(2026, 10, 21, 9, 30, tzinfo=timezone.utc),
    }
    turn.update(overrides)
    return turn


def test_a_direct_answer_shares_question_answer_and_sources_only():
    payload = share_snapshots.build_agent_pending_result(UID, _agent_turn())

    assert payload["question"] == QUESTION
    assert payload["consensus_md"] == ANSWER
    assert [source["url"] for source in payload["sources"]] == ["https://science.nasa.gov/webb"]
    assert payload["answer_mode"] == "agent"
    assert payload["answer_model_label"] == "Claude Sonnet 5.5"
    assert payload["consensus_model"] == MODEL
    assert payload["included_models"] == []
    assert payload["differences_data"] is None
    assert payload["answered_at"] == "2026-10-21T09:30:00+00:00"


def test_a_compared_answer_shares_its_models_and_their_check():
    payload = share_snapshots.build_agent_pending_result(UID, _agent_turn(agent_review=_review()))

    # The late answer was no part of the answer, nor of its check.
    assert payload["included_models"] == ["OpenAI: GPT-6 Luna", "Google Gemini: Gemini 3.5 Flash"]
    assert set(payload["model_responses"]) == {"OpenAI", "Gemini"}
    [difference] = payload["differences_data"]["differences"]
    assert difference["claim"] == "How long it will last"
    assert payload["differences_data"]["agreement"]["score"] == 72


@pytest.mark.parametrize("review", [
    # The check belongs to another version of the text.
    _review(text="An earlier draft."),
    # The answer check was switched off.
    _review(check_status="off"),
])
def test_a_check_that_is_not_of_this_text_is_left_out(review):
    payload = share_snapshots.build_agent_pending_result(UID, _agent_turn(agent_review=review))

    assert payload["differences_data"] is None
    # The models were still asked: the page names them.
    assert len(payload["included_models"]) == 2


@pytest.mark.parametrize("turn", [
    _agent_turn(status="failed"),
    _agent_turn(consensus=""),
    _agent_turn(execution_mode="consensus"),
])
def test_only_a_finished_agent_answer_has_a_snapshot(turn):
    assert share_snapshots.build_agent_pending_result(UID, turn) is None


def test_every_share_of_one_answer_has_the_same_pending_id():
    first = share_snapshots.agent_pending_result_id(UID, "c" * 32, "2" * 32)

    assert share_snapshots.is_valid_share_id(first)
    assert share_snapshots.agent_pending_result_id(UID, "c" * 32, "2" * 32) == first
    assert share_snapshots.agent_pending_result_id("uid-2", "c" * 32, "2" * 32) != first
    assert share_snapshots.agent_pending_result_id(UID, "c" * 32, "3" * 32) != first


# ---------------------------------------------------------------------------
# Through HTTP: chat turn -> pending result -> public link -> page
# ---------------------------------------------------------------------------

@pytest.fixture
def share_app():
    database = FakeChatDatabase()
    store = ChatStore(database)
    app = FastAPI()
    app.state.limiter = limiter
    limiter.reset()
    bookmarks_router.api_uid_limiter.reset()
    for router in (agent_router.router, bookmarks_router.router, share_router.router):
        app.include_router(router)
    share_snapshots.invalidate_share_cache()
    with (
        patch.object(chat_history_router, "verify_user_token", return_value=UID),
        patch.object(bookmarks_router, "verify_user_token", return_value=UID),
        patch.object(share_router, "verify_user_token", return_value=UID),
        patch.object(bookmarks_router, "db_firestore", database),
        patch.object(share_snapshots, "db_firestore", database),
        patch.object(share_snapshots, "schedule_share_cleanup"),
        patch.object(share_router.snapshots, "list_related_shares", return_value=[]),
        patch.object(share_router.snapshots, "list_watch_history", return_value=[]),
        patch.object(share_router.snapshots, "find_canonical_share", return_value=None),
        patch.object(share_router.watch_service, "get_public_watch_meta", return_value=None),
    ):
        yield TestClient(app), database, store
    share_snapshots.invalidate_share_cache()


def _saved_turn(database, store, *, chat_google=False, **fields):
    chat = store.create_chat(UID, execution_mode="agent")
    turn = store.create_turn(UID, chat["id"], question=QUESTION, mode="Agent", deep_search=False,
                             selected_models=[MODEL], consensus_model=MODEL,
                             client_request_id="share-one", execution_mode="agent")
    database.documents[("users", UID, "chats", chat["id"], "turns", turn["id"])].update({
        "status": "completed", "assistant_response": ANSWER, "sources": SOURCES,
        "agent_settings": {"label": "Claude Sonnet 5.5", "model": MODEL},
        "completed_at": datetime(2026, 10, 21, 9, 30, tzinfo=timezone.utc), **fields,
    })
    if chat_google:
        database.documents[("users", UID, "chats", chat["id"])]["google_data"] = True
    return chat["id"], turn["id"]


def _share(client, chat_id, turn_id):
    prepared = client.post(f"/agent/chats/{chat_id}/turns/{turn_id}/share-result",
                           headers={"Authorization": "Bearer token"})
    assert prepared.status_code == 200, prepared.text
    shared = client.post("/api/share", json={"id_token": "token", "result_id": prepared.json()["result_id"]})
    assert shared.status_code == 200, shared.text
    return prepared.json()["result_id"], shared.json()


def test_a_direct_agent_answer_gets_a_public_page_without_empty_parts(share_app):
    client, database, store = share_app
    chat_id, turn_id = _saved_turn(database, store)

    result_id, shared = _share(client, chat_id, turn_id)
    page = client.get(shared["path"])

    assert page.status_code == 200
    body = html.unescape(page.text)
    assert "Shared answer" in body and "Shared consensus" not in body
    assert "It sends science data every day." in body
    assert "science.nasa.gov" in body
    assert "Claude Sonnet 5.5" in body
    assert "Claude Sonnet 5.5 answered this question on October 21, 2026." in body
    assert 'Answer to "Is the James Webb telescope still working?". Answer model: Claude Sonnet 5.5.' in body
    # A direct answer compared nothing and checked nothing: nothing says so.
    for absent in ("Models compared", "Models consulted", 'id="toggleDifferencesView"', "contradiction",
                   "AI models answered", "AI models</li>", "<b>0</b>", "judge model", ">off<"):
        assert absent not in body, absent
    share = database.documents[(share_snapshots.SHARES_COLLECTION, shared["share_id"])]
    assert share["answer_mode"] == "agent" and share["indexed"] is False
    assert share["source_result_id"] == result_id


def test_a_compared_agent_answer_shows_its_models_and_differences(share_app):
    client, database, store = share_app
    chat_id, turn_id = _saved_turn(database, store, agent_review=_review())

    _, shared = _share(client, chat_id, turn_id)
    body = client.get(shared["path"]).text

    assert "Models compared" in body
    assert "GPT-6 Luna" in body and "Gemini 3.5 Flash" in body and "Grok 4.3" not in body
    # Folded: one line with the models' marks, the names open below.
    assert '<details class="wp-disclosure share-models-group share-models-compared">' in body
    assert body.count('class="share-models-stack-mark"') == 2
    assert 'id="toggleDifferencesView"' in body and "How long it will last" in body
    assert "<b>1</b> contradiction" in body
    assert "2 AI models answered this question" in body
    assert "A judge model then checked every sentence" in body


def test_a_checked_answer_without_findings_says_no_zero(share_app):
    client, database, store = share_app
    empty = {"claims": [], "differences": [], "models_compared": ["OpenAI", "Gemini"],
             "agreement": {"score": 96, "level": "very", "model_count": 2}}
    chat_id, turn_id = _saved_turn(database, store, agent_review=_review(differences=empty))

    _, shared = _share(client, chat_id, turn_id)
    body = client.get(shared["path"]).text

    assert "no notable differences found" in body
    assert "<b>0</b>" not in body


def test_an_answer_with_its_check_off_names_the_models_but_no_check(share_app):
    client, database, store = share_app
    chat_id, turn_id = _saved_turn(database, store, agent_review=_review(check_status="off"))

    _, shared = _share(client, chat_id, turn_id)
    body = client.get(shared["path"]).text

    assert "Models compared" in body
    for absent in ('id="toggleDifferencesView"', "judge model", "/100", ">off<", "<b>0</b>"):
        assert absent not in body, absent


def test_sharing_the_same_answer_again_keeps_its_one_link(share_app):
    client, database, store = share_app
    chat_id, turn_id = _saved_turn(database, store)

    first_result, first = _share(client, chat_id, turn_id)
    again_result, again = _share(client, chat_id, turn_id)

    assert again_result == first_result
    assert again["share_id"] == first["share_id"] and again["created"] is False
    shares = [path for path in database.documents if path[0] == share_snapshots.SHARES_COLLECTION]
    assert len(shares) == 1


def test_an_answer_shared_again_after_a_day_keeps_its_one_link(share_app):
    # A prepared answer lives PENDING_TTL_HOURS. After that its Share
    # answers 404 (and the server drops the expired result), and preparing
    # the answer again keeps its one public link.
    client, database, store = share_app
    chat_id, turn_id = _saved_turn(database, store)
    result_id, first = _share(client, chat_id, turn_id)
    pending = (share_snapshots.PENDING_COLLECTION, result_id)
    database.documents[pending]["expires_at"] = datetime(2026, 1, 1, tzinfo=timezone.utc)

    stale = client.post("/api/share", json={"id_token": "token", "result_id": result_id})
    assert stale.status_code == 404
    again_result, again = _share(client, chat_id, turn_id)

    assert again_result == result_id
    assert again["share_id"] == first["share_id"] and again["created"] is False
    shares = [path for path in database.documents if path[0] == share_snapshots.SHARES_COLLECTION]
    assert len(shares) == 1


@pytest.mark.parametrize("fields, chat_google, status, words", [
    ({"status": "failed"}, False, 409, "didn’t finish"),
    ({"agent_settings": {"label": "Claude Sonnet 5.5", "google_data": True}}, False, 409, "Google data"),
    # Gmail evidence fetched during the answer marks only the chat.
    ({}, True, 409, "Google data"),
])
def test_an_answer_that_cannot_be_shared_says_why(share_app, fields, chat_google, status, words):
    client, database, store = share_app
    chat_id, turn_id = _saved_turn(database, store, chat_google=chat_google, **fields)

    response = client.post(f"/agent/chats/{chat_id}/turns/{turn_id}/share-result",
                           headers={"Authorization": "Bearer token"})

    assert response.status_code == status
    assert words in response.json()["detail"]
    assert not [path for path in database.documents if path[0] == share_snapshots.PENDING_COLLECTION]


def test_another_account_cannot_prepare_someone_elses_answer(share_app):
    client, database, store = share_app
    chat_id, turn_id = _saved_turn(database, store)

    with patch.object(chat_history_router, "verify_user_token", return_value="uid-2"):
        response = client.post(f"/agent/chats/{chat_id}/turns/{turn_id}/share-result",
                               headers={"Authorization": "Bearer token"})

    assert response.status_code == 404


def test_the_chat_list_share_of_an_agent_chat_shares_its_latest_answer(share_app):
    """Older pages still ask the bookmark endpoint."""
    client, database, store = share_app
    chat_id, turn_id = _saved_turn(database, store)
    bookmark = {"query": QUESTION, "mode": "Agent", "execution_mode": "agent", "chat_id": chat_id,
                "turn_id": turn_id, "share_result_id": "", "responses": {"consensus": ANSWER}}
    database.documents[("users", UID, "bookmarks", "webb")] = dict(bookmark)

    response = client.post("/bookmark/consensus/share-result", json={
        "id_token": "token", "bookmarkId": "webb",
        "expectedVersion": bookmarks_router._bookmark_share_version(bookmark)})

    assert response.status_code == 200, response.text
    assert response.json()["result_id"] == share_snapshots.agent_pending_result_id(UID, chat_id, turn_id)
    # The entry now names another answer than its turn: no share of either.
    database.documents[("users", UID, "bookmarks", "webb")]["responses"] = {"consensus": "Another answer."}
    stale = client.post("/bookmark/consensus/share-result", json={"id_token": "token", "bookmarkId": "webb"})
    assert stale.status_code == 409
    assert "Open the chat again" in stale.json()["detail"]


def test_the_consensus_page_no_longer_counts_zero_contradictions():
    root = __import__("pathlib").Path(__file__).resolve().parents[1]
    template = (root / "templates" / "share.html").read_text(encoding="utf-8")
    assert "{% if has_differences_view and scoreboard.contradiction_count %}" in template


def test_a_shared_agent_answer_cites_its_sources_as_the_app_does(share_app):
    # The source's pill (public_markdown source_pills), not an underlined
    # link; a link alone in brackets loses them and its words go into the pill.
    client, database, store = share_app
    answer = "It sends data every day ([mission status](https://science.nasa.gov/webb))."
    chat_id, turn_id = _saved_turn(database, store, assistant_response=answer)

    _, shared = _share(client, chat_id, turn_id)
    body = client.get(shared["path"]).text

    assert 'every day.<a class="src-ref" href="https://science.nasa.gov/webb" target="_blank"' in body
    assert 'src="/api/topics/favicon?d=science.nasa.gov"' in body
    assert '<span class="src-ref-label">mission status</span></a>' in body
    assert ">mission status</a>" not in body and "</a>)" not in body


def test_a_shared_agent_answer_links_what_every_reader_may_open(share_app):
    client, database, store = share_app
    address = "https://app.example.com/cb#access_token=abc123"
    chat_id, turn_id = _saved_turn(database, store, question=f"Is {address} right?", assistant_response="\n\n".join([
        f"[Sign in]({address}) or {address} [S1]", "[the preview](http://localhost:3000/a)", "[the notes](file:///home/a/notes.md)",
        "[the app](https://a1.sprites.app/)", "[part 2](https://example.com/a#part-2)", "[write](mailto:a@example.com)"]),
        sources=[{"id": "S1", "title": f"At {address}", "url": address}])

    result_id, shared = _share(client, chat_id, turn_id)
    page = client.get(shared["path"]).text
    stored = [data for path, data in database.documents.items() if path[0] in {"shares", "pending_results"}]

    assert len(stored) == 2 and "abc123" not in page + str(stored) + shared["path"]
    answer = re.search(r'<div class="share-md"[^>]*>(.*?)</div>\s*</section>', page, re.S)[1]
    links = re.findall(r'href="([^"]+)"', answer)
    assert "https://example.com/a#part-2" in links and "mailto:a@example.com" in links
    assert not [link for link in links if "localhost" in link or "sprites" in link or link.startswith("file")]
    for words in ("Sign in …", "the preview", "the notes", "the app"):
        assert words in answer


def test_a_german_page_keeps_the_shared_question_in_its_titles(share_app):
    """The server translated the question like interface text: "Price of
    gold" became "Price von gold" in the tab title and the link previews."""
    from app.core import i18n
    client, database, store = share_app
    chat_id, turn_id = _saved_turn(database, store)
    database.documents[("users", UID, "chats", chat_id, "turns", turn_id)]["question"] = "Price of gold"
    _, shared = _share(client, chat_id, turn_id)

    german = html.unescape(i18n.translate_html(client.get(shared["path"]).text, "de"))

    assert "Price von gold" not in german
    assert re.search(r"<title[^>]*>Price of gold \| consens\.io</title>", german)
    assert '<meta property="og:title" content="Price of gold" data-i18n-skip>' in german
    assert '<meta name="twitter:title" content="Price of gold" data-i18n-skip>' in german


# ---------------------------------------------------------------------------
# One mode: the reviewers' notes on the answer
# ---------------------------------------------------------------------------

SENTENCE = "It sends science data every day. [S1]"


def _audit_review(*, text=ANSWER, status="succeeded", claims=None):
    claims = claims if claims is not None else [{
        "anchor": SENTENCE, "audit": True, "kind": "wrong", "agree": [], "sentence_id": 2, "anchor_occurrence": 0,
        "dissent": [
            {"model": "OpenAI", "kind": "doubtful", "note": "NASA reports **weekly** downlinks.",
             "source": "https://www.nasa.gov/webb-status", "mark": 1, "target": "every day"},
            {"model": "Gemini", "kind": "wrong", "note": "Data <img src=x onerror=alert(1)> comes daily only in tests.",
             "source": "javascript:alert(1)", "mark": 2},
            # A mark on the work names its log entry, even where its quote
            # also stands in the answer: it tells what the run read.
            {"model": "OpenAI", "kind": "wrong", "note": "Entry 14 (the user's file notes.txt) says otherwise.",
             "source": "http://localhost:8080/notes?token=abc", "entry": 14, "mark": 3},
        ]}]
    return {
        "version": 1, "mode": "audit", "status": status, "answer_hash": _digest(text), "answer_version": 1,
        "comparisons": [], "versions": [{"id": 1, "text": text, "hash": _digest(text), "status": status}],
        "audit": {
            "reviewers": [
                {"provider": "openai", "provider_label": "OpenAI", "model": {"label": "GPT-6 Luna"}, "status": "completed"},
                {"provider": "gemini", "provider_label": "Gemini", "model": {"label": "Gemini 3.5 Flash"},
                 "status": "completed"},
                {"provider": "grok", "provider_label": "Grok", "model": {"label": "Grok 4.3"}, "status": "failed"},
            ],
            "claims": claims,
            # Marks off the answer's sentences may tell what the run read or did.
            "unplaced": [{"model": "OpenAI", "kind": "wrong", "note": "Quoted from the private file.", "quote": "x"}],
            "process": [{"model": "Gemini", "kind": "doubtful", "note": "It opened the inbox of the user.", "entry": 3,
                         "entry_kind": "tool", "entry_name": "gmail"}],
        },
    }


def test_a_reviewed_answer_shares_the_notes_on_its_sentences_only():
    payload = share_snapshots.build_agent_pending_result(UID, _agent_turn(agent_review=_audit_review()))

    assert payload["review_notes"] == {
        # Grok's review failed and noted nothing: it reviewed nothing.
        "reviewers": [{"provider": "OpenAI", "model": "GPT-6 Luna"}, {"provider": "Gemini", "model": "Gemini 3.5 Flash"}],
        "notes": [{"sentence": SENTENCE, "kind": "wrong", "items": [
            {"provider": "OpenAI", "kind": "doubtful", "note": "NASA reports **weekly** downlinks.",
             "source": "https://www.nasa.gov/webb-status"},
            {"provider": "Gemini", "kind": "wrong", "note": "Data <img src=x onerror=alert(1)> comes daily only in tests."},
        ]}],
        # The mark naming entry 14, the unplaced one and the one on the work.
        "withheld": 3,
    }
    stored = json.dumps(payload)
    assert "private file" not in stored and "inbox" not in stored and "notes.txt" not in stored
    # The models the agent asked answered its own question: none named.
    assert payload["included_models"] == [] and payload["differences_data"] is None


@pytest.mark.parametrize("review", [
    # The review belongs to another version of the text.
    _audit_review(text="An earlier draft."),
    # No reviewer finished its final round.
    _audit_review(status="failed"),
    {**_audit_review(), "audit": {"reviewers": _audit_review()["audit"]["reviewers"]}},
])
def test_notes_that_are_not_of_this_text_are_left_out(review):
    payload = share_snapshots.build_agent_pending_result(UID, _agent_turn(agent_review=review))

    assert "review_notes" not in payload


def test_a_stored_note_can_hold_nothing_else():
    notes = share_snapshots.sanitize_review_notes({
        "reviewers": [{"provider": "OpenAI", "model": "GPT-6 Luna", "uid": "x"}, {"provider": "Evil"}, "x",
                      {"provider": "OpenAI"}],
        "notes": [
            {"sentence": "A.", "items": [
                {"provider": "OpenAI", "kind": "wrong", "note": "Fine.", "source": "https://user:pw@example.org/"},
                {"provider": "Nobody", "kind": "wrong", "note": "Dropped."},
                {"provider": "OpenAI", "kind": "terrible", "note": "Dropped."},
                {"provider": "OpenAI", "kind": "incomplete", "note": "  "},
            ], "extra": True},
            {"sentence": "", "items": [{"provider": "OpenAI", "kind": "wrong", "note": "No sentence."}]},
            *({"sentence": f"S{index}.", "items": [{"provider": "OpenAI", "kind": "incomplete", "note": "n"}]}
              for index in range(60)),
        ],
    })

    assert notes["reviewers"] == [{"provider": "OpenAI", "model": "GPT-6 Luna"}]
    assert notes["notes"][0] == {"sentence": "A.", "kind": "wrong",
                                 "items": [{"provider": "OpenAI", "kind": "wrong", "note": "Fine."}]}
    assert len(notes["notes"]) == share_snapshots.MAX_REVIEW_NOTES
    assert share_snapshots.sanitize_review_notes({"reviewers": [], "notes": []}) is None
    # Only an Agent answer's page reads them.
    assert share_snapshots.public_share_payload({"review_notes": notes})["review_notes"] is None


def test_a_reviewed_agent_answer_shows_who_reviewed_and_their_notes(share_app):
    client, database, store = share_app
    chat_id, turn_id = _saved_turn(database, store, assistant_response=ANSWER, agent_review=_audit_review())

    _, shared = _share(client, chat_id, turn_id)
    body = client.get(shared["path"]).text
    text = html.unescape(body)

    assert "Reviewed by" in body and "GPT-6 Luna" in body and "Gemini 3.5 Flash" in body and "Grok 4.3" not in body
    assert "Models compared" not in body and "share-models-stack-mark" in body
    assert '<button type="button" id="toggleDifferencesView" aria-pressed="false">Notes</button>' in body
    assert "The reviewers noted 1 passage of this answer." in text
    # The sentence heads its card in the colour of its most serious note.
    assert '<details class="diff-card is-note is-major" open>' in body
    assert '<span class="diff-answer-mark">It sends science data every day.</span>' in body
    assert "NASA reports <strong>weekly</strong> downlinks." in body
    assert 'class="share-note-source" href="https://www.nasa.gov/webb-status"' in body and ">nasa.gov</a>" in body
    assert '<span class="share-note-kind">Doubtful</span>' in body and '<span class="share-note-kind">Wrong</span>' in body
    assert "<img src=x" not in body and "javascript:" not in body
    assert "2 more AI models followed the work, reviewed the answer" in text
    assert "Answer model: Claude Sonnet 5.5. Reviewed by: GPT-6 Luna, Gemini 3.5 Flash." in text
    # Colour stands at the passages; the line that leads there warns of nothing.
    assert "\u26a0" not in text and "teaser-icon" not in body
    # The server wrote the citation in the page's language: nothing translates it again.
    assert re.search(r'id="shareCitationText"[^>]*data-i18n-skip', body)
    # The consensus engine did not build it: "how it works" is the product's.
    assert 'class="share-about-link" href="/#product">How consens.io works' in body
    assert 'class="share-about-link" href="/consensus-engine"' not in body
    for absent in ("private file", "inbox", "contradiction", "/100"):
        assert absent not in text, absent
    share = database.documents[(share_snapshots.SHARES_COLLECTION, shared["share_id"])]
    assert [note["sentence"] for note in share["review_notes"]["notes"]] == [SENTENCE]


def test_a_mark_over_two_sentences_is_one_note_on_the_shared_page(share_app):
    client, database, store = share_app
    note = {"model": "OpenAI", "kind": "wrong", "note": "Neither holds.", "mark": 1}
    first = ANSWER.split(". ")[0] + "."
    review = _audit_review(claims=[
        {"anchor": first, "kind": "wrong", "dissent": [note]},
        {"anchor": SENTENCE, "kind": "wrong", "dissent": [note, {**note, "model": "Gemini", "note": "Nor daily.", "mark": 2}]}])
    chat_id, turn_id = _saved_turn(database, store, assistant_response=ANSWER, agent_review=review)

    _, shared = _share(client, chat_id, turn_id)
    text = html.unescape(client.get(shared["path"]).text)

    assert "The reviewers noted 1 passage of this answer." in text
    assert text.count('<details class="diff-card') == 1 and text.count("Neither holds.") == 1
    stored = database.documents[(share_snapshots.SHARES_COLLECTION, shared["share_id"])]["review_notes"]["notes"]
    assert [entry["sentence"] for entry in stored] == [f"{first} {SENTENCE}"]


def test_a_page_shared_earlier_keeps_its_notes_as_they_were_stored():
    stored = {"reviewers": [{"provider": "OpenAI"}], "notes": [
        {"sentence": sentence, "kind": "wrong", "items": [{"provider": "OpenAI", "kind": "wrong", "note": "Neither holds."}]}
        for sentence in ("First.", "Second.")]}
    assert share_snapshots.sanitize_review_notes(stored) == stored


def test_the_citation_speaks_the_language_of_the_page():
    payload = {"answer_mode": "agent", "question": 'Price of "gold" from {date}?', "answered_at": "2026-12-25",
               "consensus_model": "Anthropic", "answer_model_label": "Claude Sonnet 5.5", "sources": [{"id": "S1"}],
               "review_notes": {"reviewers": [{"provider": "OpenAI", "model": "GPT-6 Luna"}, {"provider": "Gemini"}]}}
    url = "https://www.consens.io/s/x"
    assert share_snapshots.build_citation(payload, url, "de") == (
        'consens.io. (2026-12-25). Antwort auf „Price of "gold" from {date}?“. Antwortmodell: Claude Sonnet 5.5. '
        "Geprüft von: GPT-6 Luna, Gemini. Quellen: https://www.consens.io/s/x#shareSources. "
        "Abgerufen von https://www.consens.io/s/x")
    english = ('consens.io. (2026-12-25). Answer to "Price of "gold" from {date}?". Answer model: Claude Sonnet 5.5. '
               "Reviewed by: GPT-6 Luna, Gemini. Sources: https://www.consens.io/s/x#shareSources. "
               "Retrieved from https://www.consens.io/s/x")
    assert share_snapshots.build_citation(payload, url) == share_snapshots.build_citation(payload, url, "en") == english
    compared = {"question": "", "included_models": ["OpenAI", "Gemini"], "consensus_model": "Anthropic",
                "from_plan": True, "created_at": "2026-12-25T10:00:00"}
    assert share_snapshots.build_citation(compared, url, "de") == (
        "Geteilt auf consens.io. (2026-12-25). Konsensantwort. Befragte Modelle: OpenAI, Gemini. "
        "Konsensmodell: Anthropic. Abgerufen von https://www.consens.io/s/x")


def test_an_answer_nobody_objected_to_says_so_quietly(share_app):
    client, database, store = share_app
    review = _audit_review(claims=[])
    review["audit"].update(unplaced=[], process=[])
    chat_id, turn_id = _saved_turn(database, store, agent_review=review)

    _, shared = _share(client, chat_id, turn_id)
    body = client.get(shared["path"]).text

    assert "2 AI models reviewed this answer and noted nothing." in body
    assert "Reviewed by" in body
    assert 'id="toggleDifferencesView"' not in body and 'id="diffTeaser"' not in body


def test_a_review_with_the_askers_own_instructions_says_so_and_never_what_they_were(share_app):
    """The account's reviewer_instructions may have told the reviewers to mark
    less: a reader of "noted nothing" learns that the review was steered."""
    client, database, store = share_app
    review = _audit_review(claims=[])
    review["audit"].update(unplaced=[], process=[], instructed=True)
    chat_id, turn_id = _saved_turn(database, store, agent_review=review)

    _, shared = _share(client, chat_id, turn_id)
    body = client.get(shared["path"]).text

    sentence = "The reviewers had custom instructions from the person who asked."
    # Under "Reviewed by", and next to the line that calls the answer unobjected.
    assert "2 AI models reviewed this answer and noted nothing." in body and body.count(sentence) == 2
    share = database.documents[(share_snapshots.SHARES_COLLECTION, shared["share_id"])]
    assert share["review_notes"]["instructed"] is True

    # With notes it stands once, under "Reviewed by".
    chat_id, turn_id = _saved_turn(database, store, assistant_response=ANSWER,
                                   agent_review={**_audit_review(), "audit": {**_audit_review()["audit"], "instructed": True}})
    _, shared = _share(client, chat_id, turn_id)
    assert client.get(shared["path"]).text.count(sentence) == 1


def test_a_review_without_instructions_names_none(share_app):
    client, database, store = share_app
    review = _audit_review(claims=[])
    review["audit"].update(unplaced=[], process=[])
    chat_id, turn_id = _saved_turn(database, store, agent_review=review)

    _, shared = _share(client, chat_id, turn_id)

    assert "custom instructions" not in client.get(shared["path"]).text
    share = database.documents[(share_snapshots.SHARES_COLLECTION, shared["share_id"])]
    assert "instructed" not in share["review_notes"]
    # Only the app's own True counts: a stored document holds nothing else.
    for value in ("yes", 1, "Check every figure."):
        notes = share_snapshots.sanitize_review_notes({"reviewers": [{"provider": "OpenAI"}], "notes": [],
                                                       "instructed": value})
        assert "instructed" not in notes


def test_notes_kept_in_the_chat_are_no_answer_nobody_objected_to(share_app):
    """A mark on the work or one the answer does not hold stays in the app;
    the page then must not say the reviewers noted nothing."""
    client, database, store = share_app
    chat_id, turn_id = _saved_turn(database, store, agent_review=_audit_review(claims=[]))

    _, shared = _share(client, chat_id, turn_id)
    body = client.get(shared["path"]).text

    assert "noted nothing" not in body and "no objection" not in body
    assert "Reviewed by" in body and 'id="diffTeaser"' not in body
    for absent in ("private file", "inbox"):
        assert absent not in html.unescape(body), absent


@pytest.mark.parametrize("url, kept", [
    ("https://www.nasa.gov/webb-status?id=7", True),
    ("http://example.org:443/a", True),
    ("http://localhost:8080/notes", False),
    ("https://localhost/notes", False),
    ("http://127.0.0.1/x", False),
    ("https://[::1]/x", False),
    ("http://10.0.0.5/admin", False),
    ("https://8.8.8.8/x", False),
    ("http://intranet/wiki", False),
    ("https://app.internal/x", False),
    ("https://my-vm.sprites.app/x", False),
    ("https://example.org:8443/x", False),
    ("https://example.org/doc?token=abc", False),
    ("https://example.org/doc?X-Amz-Signature=abc", False),
    ("https://user:pw@example.org/", False),
    ("ftp://example.org/", False),
    ("https://example.org:99999/", False),
])
def test_a_note_links_only_a_public_page(url, kept):
    """A reviewer saw what the agent saw, its workspace and browser included."""
    notes = share_snapshots.sanitize_review_notes({
        "reviewers": [{"provider": "OpenAI"}],
        "notes": [{"sentence": "A.", "items": [{"provider": "OpenAI", "kind": "wrong", "note": "N.", "source": url}]}]})

    assert notes["notes"][0]["items"][0].get("source", "") == (url if kept else "")


def test_a_shared_answer_says_that_its_made_picture_is_not_on_the_page(share_app):
    payload = share_snapshots.build_agent_pending_result(UID, _agent_turn(made_images=2))
    assert payload["made_images"] == 2
    assert "made_images" not in share_snapshots.build_agent_pending_result(UID, _agent_turn())
    # A count is all a snapshot takes from there.
    for other in ("2", True, -1, 1000, None):
        assert share_snapshots.made_images({"made_images": other}) == 0
    client, database, store = share_app
    _, shared = _share(client, *_saved_turn(database, store, made_images=1))
    body = html.unescape(client.get(shared["path"]).text)
    assert "A picture made with AI belongs to this answer. It isn’t part of this page." in body
