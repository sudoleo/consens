"""Remember/Correct memory and its Undo through main, with the real auth,
tier, deletion and list policies."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock

import pytest

from app.api.routers import users
from app.core import config, security
from app.services import memory_edit, persistence_guard, user_memory
from adapter_test_support import http_adapter, login

EDIT = {
    "client_request_id": "memory-http-request",
    "source_kind": "consensus",
    "selected_text": "Engineer",
    "correction": "Designer",
    "intent": "correct",
}


def memory(h, uid, document):
    return h.db.collection("users").document(uid).collection(user_memory.MEMORY_COLLECTION).document(document)


@pytest.fixture
def memory_http(http_adapter, monkeypatch):
    h = http_adapter
    monkeypatch.setattr(
        config, "MEMORY_EDIT_CONFIG", deepcopy(config.DEFAULT_MEMORY_EDIT_CONFIG)
    )
    h.db.collection("users").document("owner").set({"tier": "free"})
    h.db.collection("users").document("stranger").set({"tier": "free"})
    h.repo = memory_edit.FirestoreMemoryEditRepository(h.db)
    h.now = datetime.now(timezone.utc)
    memory(h, "owner", "profile").set(
        {**user_memory.empty_profile(), "notes": "Keep this complete note.", "revision": 4})
    memory(h, "owner", "entries").set({"schema_version": 1, "revision": 3, "changes": [], "items": [
        {"id": "m00000a", "text": "Engineer", "origin": "user", "group": "role",
         "created_at": h.now, "updated_at": h.now}]})
    h.result = memory_edit.MemoryEditService(h.repo, provider=lambda **kwargs: {
        "op": "update", "id": "m00000a", "text": "Designer", "group": "role"}).edit(
        "owner", tier="free", config=config.get_memory_edit_config(), **EDIT)
    h.provider = Mock(
        side_effect=AssertionError("Undo/rejected edits must not call a model")
    )
    monkeypatch.setattr(users, "memory_edit_repository", h.repo)
    monkeypatch.setattr(users, "agent_memory_repository", h.repo.items)
    monkeypatch.setattr(
        users,
        "memory_edit_service",
        memory_edit.MemoryEditService(h.repo, provider=h.provider),
    )
    h.payload = {"revision_id": h.result["revision_id"]}
    return h


def text_of(h, item_id="m00000a"):
    entries = memory(h, "owner", "entries").get().to_dict()
    return next(entry["text"] for entry in entries["items"] if entry["id"] == item_id)


@pytest.mark.parametrize(
    "scenario,status,code",
    [
        ("no_auth", 401, None),
        ("invalid_auth", 401, None),
        ("foreign", 404, "revision_not_found"),
        ("missing", 404, "revision_not_found"),
        ("invalid_id", 422, None),
        ("conflict", 409, "undo_conflict"),
        ("note_edit", 409, "undo_expired"),
    ],
)
def test_main_undo_errors_preserve_all_state_and_never_call_provider(
    memory_http, scenario, status, code
):
    h = memory_http
    identity = "owner"
    if scenario == "no_auth":
        identity = None
    elif scenario == "invalid_auth":
        identity = "invalid"
    elif scenario == "foreign":
        identity = "stranger"
    elif scenario == "missing":
        h.payload["revision_id"] = "e" * 16
    elif scenario == "invalid_id":
        h.payload["revision_id"] = "not-a-revision"
    elif scenario == "conflict":
        h.repo.items.apply("owner", [{"op": "update", "id": "m00000a", "text": "Architect"}], origin="user")
    elif scenario == "note_edit":
        # An Undo of a note edit made before edits went to the list: its
        # snapshot is still there and still "open", and it is not restored.
        h.payload["revision_id"] = "e" * 32
        memory(h, "owner", memory_edit.REVISION_PREFIX + "e" * 32).set({
            "status": "active", "before": {**user_memory.empty_profile(), "notes": "Older note."},
            "after_revision": 4, "undo_expires_at": h.now + timedelta(seconds=60)})
    before = deepcopy(h.db.documents)
    writes = len(h.db.write_log)
    response = h.client.post(
        "/api/my/memory/undo",
        headers=login(identity) if identity else {},
        json=h.payload,
    )
    assert response.status_code == status, response.text
    assert "error" in response.json()
    if code:
        assert response.json()["code"] == response.json()["error_code"] == code
        assert isinstance(response.json()["error"], str) and response.json()["error"]
    assert "private database diagnostic" not in response.text
    assert h.db.documents == before and len(h.db.write_log) == writes
    h.provider.assert_not_called()


@pytest.mark.parametrize("endpoint", ["undo", "edit"])
def test_main_previously_authenticated_memory_write_is_fenced_by_tombstone(
    memory_http, endpoint
):
    h = memory_http
    # The auth result predates account deletion; the repository must independently
    # fence the already authenticated request in its own transaction.
    assert security.verify_user_token("owner") == "owner"
    h.db.collection(persistence_guard.ACCOUNT_DELETION_JOBS_COLLECTION).document(
        "owner"
    ).set({"status": "pending"})
    payload = (
        h.payload
        if endpoint == "undo"
        else {**EDIT, "client_request_id": "late-edit-request"}
    )
    before = deepcopy(h.db.documents)
    response = h.client.post(
        "/api/my/memory/" + endpoint, headers=login("owner"), json=payload
    )
    assert response.status_code == 403, response.text
    assert response.json() == {"error": "This account is being deleted."}
    assert h.db.documents == before
    h.provider.assert_not_called()


def test_main_edit_contract_and_replay_without_a_second_call_write_or_charge(memory_http):
    h = memory_http
    result = h.result
    assert set(result) == {"status", "operation", "revision_id", "change_id", "revision", "undo_expires_at"}
    assert (result["status"], result["operation"], result["revision"]) == ("applied", "replace", 4)
    assert result["revision_id"] == result["change_id"]
    before = deepcopy(h.db.documents)
    replay = h.client.post("/api/my/memory/edit", headers=login("owner"), json=EDIT)
    assert replay.status_code == 200, replay.text
    assert replay.json() == {**result, "undo_expires_at": result["undo_expires_at"].isoformat()}
    assert h.db.documents == before
    h.provider.assert_not_called()
    # Settings' history names the edit as its own source.
    changes = h.client.get("/api/my/memory/changes", headers=login("owner")).json()["changes"]
    assert [(change["id"], change["source"]) for change in changes] == [(result["change_id"], "edit")]


def test_main_undo_retry_restores_the_memory_without_second_revision_or_charge(
    memory_http,
):
    h = memory_http
    quota_before = deepcopy(
        {p: data for p, data in h.db.documents.items() if p[0] != "users"}
    )
    profile_before = memory(h, "owner", "profile").get().to_dict()
    response = h.client.post(
        "/api/my/memory/undo", headers=login("owner"), json=h.payload
    )
    assert response.status_code == 200, response.text
    assert response.json() == {
        "status": "undone",
        "revision_id": h.result["revision_id"],
        "change_id": h.result["change_id"],
        "revision": 5,
    }
    assert text_of(h) == "Engineer"
    assert memory(h, "owner", "profile").get().to_dict() == profile_before
    after = deepcopy(h.db.documents)
    replay = h.client.post(
        "/api/my/memory/undo", headers=login("owner"), json=h.payload
    )
    assert replay.json() == response.json() and h.db.documents == after
    assert {
        p: data for p, data in h.db.documents.items() if p[0] != "users"
    } == quota_before
    h.provider.assert_not_called()
