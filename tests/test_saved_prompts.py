"""Saved prompts of an account (app/services/saved_prompts.py) and their routes."""
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api.routers import chat_history, saved_prompts as prompts_router
from app.core.rate_limit import limiter
from app.services import saved_prompts
from test_chat_history import FakeChatDatabase

AUTH = {"Authorization": "Bearer token"}
DOC = ("users", "uid-1", "chat_state", "saved_prompts")


@pytest.fixture
def call():
    database = FakeChatDatabase()
    limiter._storage.reset()
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(prompts_router.router)
    client = TestClient(app)

    def run(method, path, json=None, uid="uid-1"):
        with patch.object(chat_history, "verify_user_token", return_value=uid), \
                patch.object(prompts_router, "db_firestore", database):
            return client.request(method, path, headers=AUTH, json=json)

    run.database = database
    return run


def _make(call, name="Review", text="Look for bugs."):
    response = call("POST", "/prompts", {"name": name, "text": text})
    assert response.status_code == 201, response.text
    return response.json()["prompt"]


def test_a_prompt_is_saved_changed_listed_and_deleted(call):
    first = _make(call, "  Code\nreview ", "Look for bugs.\r\n\r\n- tests\u200b\n")
    second = _make(call, "Mail", "Write a mail.")

    assert first["name"] == "Code review"
    assert first["text"] == "Look for bugs.\n\n- tests"
    changed = call("PUT", f"/prompts/{first['id']}", {"name": "Review", "text": "Shorter."}).json()["prompt"]
    assert changed == {"id": first["id"], "name": "Review", "text": "Shorter."}
    assert call("GET", "/prompts").json()["prompts"] == [changed, second]

    assert call("DELETE", f"/prompts/{first['id']}").status_code == 200
    assert call("GET", "/prompts").json()["prompts"] == [second]
    assert call("DELETE", f"/prompts/{first['id']}").status_code == 404
    assert call("PUT", f"/prompts/{first['id']}", {"name": "a", "text": "b"}).status_code == 404


def test_another_account_sees_none_of_them(call):
    prompt = _make(call)

    assert call("GET", "/prompts", uid="uid-2").json()["prompts"] == []
    assert call("DELETE", f"/prompts/{prompt['id']}", uid="uid-2").status_code == 404
    assert call("GET", "/prompts").json()["prompts"] == [prompt]


@pytest.mark.parametrize("body", [{"name": "\u200b ", "text": "x"}, {"name": "x", "text": " \n "}])
def test_a_prompt_needs_words(call, body):
    assert call("POST", "/prompts", body).status_code == 400
    assert DOC not in call.database.documents


def test_too_long_a_text_is_refused_not_cut(call):
    assert call("POST", "/prompts", {"name": "x", "text": "a" * (saved_prompts.MAX_TEXT_CHARS + 1)}).status_code == 422


def test_the_list_has_a_cap_in_number_and_in_size(call, monkeypatch):
    monkeypatch.setattr(saved_prompts, "MAX_PROMPTS", 2)
    _make(call)
    kept = _make(call, "Second", "ü" * 100)
    assert call("POST", "/prompts", {"name": "Third", "text": "x"}).status_code == 409

    monkeypatch.setattr(saved_prompts, "MAX_TOTAL_BYTES", 300)
    assert call("PUT", f"/prompts/{kept['id']}", {"name": "Second", "text": "ü" * 200}).status_code == 409
    assert call("GET", "/prompts").json()["prompts"][1] == kept


def test_a_full_list_fits_its_document():
    # Firestore refuses a document over 1 MiB; quotes and ids come on top.
    assert saved_prompts.MAX_TOTAL_BYTES + saved_prompts.MAX_PROMPTS * 1_000 < 1_048_576
