import json
import time
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers import bookmarks as bookmarks_router
from app.core.rate_limit import api_uid_limiter, limiter
from app.services import chat_titles, live_board
from tests.test_bookmarks import FakeBookmarkRef, FakeFirestore

QUESTION = (
    "Our house is from 1978 and still has the original radiators. "
    "Can a heat pump heat it properly, or do we need new radiators?"
)


def test_clean_title_strips_quotes_punctuation_and_overlong_tails():
    assert chat_titles.clean_title('  "Heat pump for a 1978 house."  ') == "Heat pump for a 1978 house"
    assert chat_titles.clean_title("**Wärmepumpe im Altbau**") == "Wärmepumpe im Altbau"
    assert chat_titles.clean_title("Line\nbreaks\tand  spaces") == "Line breaks and spaces"
    long = "Very " * 20 + "long"
    cleaned = chat_titles.clean_title(long)
    assert len(cleaned) <= chat_titles.TITLE_MAX_LENGTH
    assert not cleaned.endswith(" ")
    assert chat_titles.clean_title(None) == ""


def test_generate_names_sends_the_question_as_data_and_parses_the_title():
    calls = []

    def fake_query(model, keys, **kwargs):
        calls.append((model, keys, kwargs))
        return json.dumps({"title": "Heat pump for a 1978 house.", "topic": "Heat pump."})

    title, topic = chat_titles.generate_names(QUESTION, query_fn=fake_query, api_keys={"OpenRouter": "key"})

    assert (title, topic) == ("Heat pump for a 1978 house", "Heat pump")
    (model, _keys, kwargs), = calls
    assert model == chat_titles.title_model()
    assert "<CHAT_TITLE_QUESTION>\n" + QUESTION in kwargs["prompt"]
    assert kwargs["json_schema"]["required"] == ["title", "topic"]


def test_generate_names_never_raises_and_rejects_non_titles():
    keys = {"OpenRouter": "key"}

    def broken(*_args, **_kwargs):
        raise RuntimeError("provider down")

    assert chat_titles.generate_names(QUESTION, query_fn=broken, api_keys=keys) == ("", "")
    assert chat_titles.generate_names(QUESTION, query_fn=lambda *a, **k: "not json", api_keys=keys) == ("", "")
    assert chat_titles.generate_names(QUESTION, query_fn=lambda *a, **k: '{"title": "?"}', api_keys=keys) == ("", "")
    echo = json.dumps({"title": QUESTION})
    assert chat_titles.generate_names(QUESTION, query_fn=lambda *a, **k: echo, api_keys=keys) == ("", "")
    assert chat_titles.generate_names("   ", query_fn=broken, api_keys=keys) == ("", "")
    # Without an operator key there is nothing to call.
    with patch.object(chat_titles, "mock_llm_enabled", return_value=False):
        assert chat_titles.generate_names(QUESTION, query_fn=broken, api_keys={}) == ("", "")


def test_mock_engine_names_a_conversation_deterministically():
    from app.services.llm.mock_llm import _mock_engine_output

    prompt = chat_titles.TITLE_PROMPT.format(question="How do heat pumps work?")
    assert json.loads(_mock_engine_output(prompt, True)) == {"title": "Topic: How do heat pumps", "topic": "How do"}


@pytest.mark.parametrize("raw, topic", [
    ("„Wärmepumpe“", "Wärmepumpe"), ("Tax return 2026.", "Tax return 2026"), ("KI", "KI"),
    ("Heat pump for the house", ""), ("Donaudampfschifffahrtsgesellschaft", ""), ("?", ""), ("", ""), (None, ""), (7, ""), (["x"], ""),
])
def test_a_topic_is_short_or_none_and_the_title_stands_without_it(raw, topic):
    reply = json.dumps({"title": "Heat pump for a 1978 house", "topic": raw})
    assert chat_titles.generate_names(QUESTION, query_fn=lambda *a, **k: reply, api_keys={"OpenRouter": "key"}) == ("Heat pump for a 1978 house", topic)


class FakeChatRef:
    def __init__(self):
        self.updates = []

    def update(self, data):
        self.updates.append(data)


class FakeChatStore:
    def __init__(self, chat_id):
        self.chat_id = chat_id
        self.ref = FakeChatRef()

    def _chat_ref(self, uid, chat_id):
        assert (uid, chat_id) == ("uid-1", self.chat_id)
        return self.ref

    def get_chat(self, uid, chat_id):
        assert (uid, chat_id) == ("uid-1", self.chat_id)
        titles = [update["title"] for update in self.ref.updates]
        return {"id": chat_id, "title": titles[-1] if titles else QUESTION}


def _client():
    app = FastAPI()
    app.state.limiter = limiter
    limiter.reset()
    api_uid_limiter.reset()
    app.include_router(bookmarks_router.router)
    return TestClient(app)


def test_a_conversation_is_named_once_on_the_chat_and_its_bookmark(monkeypatch):
    chat_id = "c" * 32
    bookmark_ref = FakeBookmarkRef("named_bookmark", {
        "query": QUESTION, "title": QUESTION, "chat_id": chat_id, "responses": {},
    })
    store = FakeChatStore(chat_id)
    generate, shown = [], []
    monkeypatch.setattr(live_board, "named", lambda *said: shown.append(said))

    def fake_generate(question):
        generate.append(question)
        return "Heat pump for a 1978 house", "Heat pump"

    with (
        patch.object(bookmarks_router, "verify_user_token", return_value="uid-1"),
        patch.object(bookmarks_router, "db_firestore", FakeFirestore(bookmark_ref)),
        patch.object(bookmarks_router, "_chat_store", return_value=store),
        patch.object(bookmarks_router, "generate_names", side_effect=fake_generate),
    ):
        client = _client()
        headers = {"Authorization": "Bearer token"}
        first = client.post("/bookmarks/named_bookmark/title", headers=headers)
        again = client.post("/bookmarks/named_bookmark/title", headers=headers)

    assert first.status_code == 200
    assert first.json()["status"] == "success"
    assert first.json()["bookmark"]["title"] == "Heat pump for a 1978 house"
    assert first.json()["bookmark"]["title_source"] == "generated"
    assert first.json()["bookmark"]["query"] == QUESTION
    assert store.ref.updates == [{"title": "Heat pump for a 1978 house"}]
    assert bookmark_ref.data["title_source"] == "generated"
    # The second request finds the name and calls no model.
    assert again.json()["bookmark"]["title"] == "Heat pump for a 1978 house"
    assert generate == [QUESTION]
    # A phone that shows the running answer calls it so as well.
    assert shown == [("uid-1", "named_bookmark", "Heat pump for a 1978 house")]


def test_a_failed_title_keeps_the_question_and_never_errors():
    bookmark_ref = FakeBookmarkRef("plain_bookmark", {"query": QUESTION, "title": QUESTION, "responses": {}})
    with (
        patch.object(bookmarks_router, "verify_user_token", return_value="uid-1"),
        patch.object(bookmarks_router, "db_firestore", FakeFirestore(bookmark_ref)),
        patch.object(bookmarks_router, "generate_names", return_value=("", "")),
    ):
        response = _client().post("/bookmarks/plain_bookmark/title", headers={"Authorization": "Bearer token"})

    assert response.status_code == 200
    assert response.json()["status"] == "skipped"
    assert response.json()["bookmark"]["title"] == QUESTION
    assert "title_source" not in bookmark_ref.data


def test_title_retries_after_empty_results_are_capped_per_account():
    bookmark_ref = FakeBookmarkRef("plain_bookmark", {"query": QUESTION, "title": QUESTION, "responses": {}})
    cap = bookmarks_router.BOOKMARK_TITLES_PER_HOUR
    with (
        patch.object(bookmarks_router, "verify_user_token", return_value="uid-1"),
        patch.object(bookmarks_router, "db_firestore", FakeFirestore(bookmark_ref)),
        patch.object(bookmarks_router, "generate_names", return_value=("", "")) as generate,
    ):
        client = _client()
        responses = [
            client.post(
                "/bookmarks/plain_bookmark/title",
                headers={
                    "Authorization": "Bearer token",
                    # Andere IP je Anfrage: nur die Kontogrenze greift.
                    "CF-Connecting-IP": f"198.51.100.{index + 1}",
                },
            )
            for index in range(cap + 1)
        ]
    api_uid_limiter.reset()

    assert [r.status_code for r in responses] == [200] * (cap + 1)
    assert {r.json()["status"] for r in responses} == {"skipped"}
    assert generate.call_count == cap
    assert responses[-1].json()["bookmark"]["title"] == QUESTION


def test_a_missing_bookmark_is_not_created_by_a_title_request():
    bookmark_ref = FakeBookmarkRef("gone_bookmark", None)
    with (
        patch.object(bookmarks_router, "verify_user_token", return_value="uid-1"),
        patch.object(bookmarks_router, "db_firestore", FakeFirestore(bookmark_ref)),
        patch.object(bookmarks_router, "generate_names", side_effect=AssertionError("no call")),
    ):
        response = _client().post("/bookmarks/gone_bookmark/title", headers={"Authorization": "Bearer token"})

    assert response.status_code == 404
    assert bookmark_ref.data is None


def test_later_saves_of_the_run_keep_the_generated_name():
    """A model save merges the question as title again; the generated name
    must survive it (persistence_guard checks it)."""
    chat_id = "c" * 32
    bookmark_ref = FakeBookmarkRef("run_bookmark", {
        "query": "First question", "title": "Opening topic", "title_source": "generated",
        "chat_id": chat_id, "responses": {},
    })
    with (
        patch.object(bookmarks_router, "verify_user_token", return_value="uid-1"),
        patch.object(bookmarks_router, "db_firestore", FakeFirestore(bookmark_ref)),
    ):
        response = _client().post("/bookmark", json={
            "id_token": "token", "bookmarkId": "run_bookmark", "question": "First question",
            "response": "An answer", "modelName": "OpenAI", "mode": "Standard",
        })

    assert response.status_code == 200
    assert response.json()["bookmark"]["title"] == "Opening topic"
    assert bookmark_ref.data["title"] == "Opening topic"


def test_a_renamed_chat_keeps_its_name_on_the_chat_through_later_saves_and_title_requests(monkeypatch):
    """Rename in the sidebar row menu."""
    chat_id = "c" * 32
    bookmark_ref = FakeBookmarkRef("renamed_bookmark", {
        "query": "First question", "title": "Opening topic", "title_source": "generated",
        "chat_id": chat_id, "responses": {},
    })
    store = FakeChatStore(chat_id)
    shown = []
    monkeypatch.setattr(live_board, "named", lambda *said: shown.append(said))
    with (
        patch.object(bookmarks_router, "verify_user_token", return_value="uid-1"),
        patch.object(bookmarks_router, "db_firestore", FakeFirestore(bookmark_ref)),
        patch.object(bookmarks_router, "_chat_store", return_value=store),
        patch.object(bookmarks_router, "generate_names", side_effect=AssertionError("no model call")),
    ):
        client = _client()
        headers = {"Authorization": "Bearer token"}
        renamed = client.patch("/bookmarks/renamed_bookmark/title", headers=headers,
                               json={"title": "  Our   heat pump\nplan  "})
        named = client.post("/bookmarks/renamed_bookmark/title", headers=headers)
        saved = client.post("/bookmark", json={
            "id_token": "token", "bookmarkId": "renamed_bookmark", "question": "First question",
            "response": "An answer", "modelName": "OpenAI", "mode": "Standard",
        })
        empty = client.patch("/bookmarks/renamed_bookmark/title", headers=headers, json={"title": "   "})

    assert renamed.status_code == 200
    assert renamed.json()["bookmark"]["title"] == "Our heat pump plan"
    assert renamed.json()["bookmark"]["title_source"] == "user"
    assert store.ref.updates == [{"title": "Our heat pump plan"}]
    assert named.json()["bookmark"]["title"] == "Our heat pump plan"
    assert saved.json()["bookmark"]["title"] == "Our heat pump plan"
    assert bookmark_ref.data["title"] == "Our heat pump plan"
    assert bookmark_ref.data["title_source"] == "user"
    assert empty.status_code == 400
    assert shown == [("uid-1", "renamed_bookmark", "Our heat pump plan")]


def test_renaming_a_missing_chat_creates_nothing():
    bookmark_ref = FakeBookmarkRef("gone_bookmark", None)
    with (
        patch.object(bookmarks_router, "verify_user_token", return_value="uid-1"),
        patch.object(bookmarks_router, "db_firestore", FakeFirestore(bookmark_ref)),
    ):
        response = _client().patch("/bookmarks/gone_bookmark/title", headers={"Authorization": "Bearer token"},
                                   json={"title": "New name"})

    assert response.status_code == 404
    assert bookmark_ref.data is None


def test_a_rename_while_the_title_is_generated_keeps_the_persons_name():
    # The model takes seconds; a rename in that
    # time was overwritten by the generated name, on the chat and the bookmark.
    chat_id = "c" * 32
    bookmark_ref = FakeBookmarkRef("racing_bookmark", {
        "query": QUESTION, "title": QUESTION, "chat_id": chat_id, "responses": {},
    })
    store = FakeChatStore(chat_id)
    headers = {"Authorization": "Bearer token"}

    with (
        patch.object(bookmarks_router, "verify_user_token", return_value="uid-1"),
        patch.object(bookmarks_router, "db_firestore", FakeFirestore(bookmark_ref)),
        patch.object(bookmarks_router, "_chat_store", return_value=store),
    ):
        client = _client()

        def rename_meanwhile(question):
            renamed = client.patch("/bookmarks/racing_bookmark/title", headers=headers,
                                   json={"title": "Our radiators"})
            assert renamed.status_code == 200
            return "Heat pump for a 1978 house", "Heat pump"

        with patch.object(bookmarks_router, "generate_names", side_effect=rename_meanwhile):
            named = client.post("/bookmarks/racing_bookmark/title", headers=headers)

    assert named.status_code == 200 and named.json()["status"] == "skipped"
    assert named.json()["bookmark"]["title"] == "Our radiators"
    assert bookmark_ref.data["title"] == "Our radiators" and bookmark_ref.data["title_source"] == "user"
    assert store.ref.updates == [{"title": "Our radiators"}]


def test_the_chat_gets_the_generated_name_only_while_the_bookmark_still_carries_it():
    chat_id = "c" * 32
    bookmark_ref = FakeBookmarkRef("checked_bookmark", {
        "query": QUESTION, "title": "Our radiators", "title_source": "user", "chat_id": chat_id,
    })
    store = FakeChatStore(chat_id)
    with (
        patch.object(bookmarks_router, "db_firestore", FakeFirestore(bookmark_ref)),
        patch.object(bookmarks_router, "_chat_store", return_value=store),
    ):
        assert bookmarks_router._name_chat_if_current("uid-1", chat_id, bookmark_ref, "Heat pump", "generated") is False
        bookmark_ref.data.update({"title": "Heat pump", "title_source": "generated"})
        assert bookmarks_router._name_chat_if_current("uid-1", chat_id, bookmark_ref, "Heat pump", "generated") is True
    assert store.ref.updates == [{"title": "Heat pump"}]


@pytest.mark.parametrize("raw, clean", [
    ('  "Heat pump – 1978 house."  ', "Heat pump – 1978 house"),
    ("**Heat: pump?!**", "Heat: pump"),
    ("- « Heat pump » …", "Heat pump » …"),
    (".5 mg of iron", ".5 mg of iron"),
    ('"\'…', "…"), ("...", ""), ("", ""),
])
def test_a_title_loses_its_edges(raw, clean):
    assert chat_titles.clean_title(raw) == clean


@pytest.mark.parametrize("filler", [" x\" ", ". ", "... ", "\" "])
def test_a_title_of_thousands_of_marks_is_cleaned_at_once(filler):
    started = time.perf_counter()
    chat_titles.clean_title("a" + filler * 12_000 + "a")
    assert time.perf_counter() - started < 0.5
