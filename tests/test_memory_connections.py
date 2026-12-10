"""Tokens through which the user's other AI tools read memory (Settings side)."""
from datetime import datetime, timedelta, timezone

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api.routers import memory_connections as router_module
from app.core.rate_limit import api_uid_limiter, limiter
from app.core.security import CustomSecurityMiddleware
from app.services import memory_connections, persistence_guard
from app.services.agent_memory import looks_like_secret
from app.services.memory_connections import (
    FirestoreMemoryConnections,
    InvalidToken,
    MemoryConnectionError,
)
from test_chat_history import FakeChatDatabase


UID = "connection-owner"
OTHER = "someone-else"
AUTH = {"Authorization": "Bearer verified"}


@pytest.fixture
def db():
    return FakeChatDatabase()


@pytest.fixture
def repo(db):
    return FirestoreMemoryConnections(db)


def stored(db, collection):
    return {path[-1]: data for path, data in db.documents.items() if path[0] == collection}


def test_the_token_is_returned_once_and_only_its_hash_is_stored(db, repo):
    connection, token = repo.create(UID, "  Claude Code\n on my laptop ")
    assert connection["name"] == "Claude Code on my laptop"
    assert connection["last_used_at"] is None and connection["created_at"]
    assert memory_connections.CONNECTION_ID_RE.fullmatch(connection["id"])
    assert memory_connections.TOKEN_RE.fullmatch(token) and token.startswith("cns_mem_")
    documents = stored(db, memory_connections.CONNECTIONS_COLLECTION)
    assert list(documents) == [memory_connections.hash_token(token)]
    assert token not in repr(db.documents) and token[len("cns_mem_"):] not in repr(db.documents)
    assert documents[memory_connections.hash_token(token)]["scope"] == "memory:read"
    assert repo.list(UID) == [connection]
    identity = repo.authenticate(token)
    assert identity.uid == UID and identity.connection_id == connection["id"]
    # Secret scanners and the memory filter recognize it: a tool cannot save it as a memory.
    assert looks_like_secret(f"My consens token is {token}") and looks_like_secret(token)


def test_tokens_are_unguessable_and_shaped(repo):
    tokens = {repo.create(UID, f"Tool {index}")[1] for index in range(3)}
    assert len(tokens) == 3
    for bad in ("", "cns_mem_short", "Bearer x", "cns_live_" + "a" * 43, next(iter(tokens)) + "x"):
        with pytest.raises(InvalidToken):
            repo.authenticate(bad)
    with pytest.raises(InvalidToken):
        repo.authenticate("cns_mem_" + "A" * 43)


@pytest.mark.parametrize("name", ["", "   ", "​\n", "x" * 61])
def test_a_connection_needs_a_short_name(repo, name):
    with pytest.raises(MemoryConnectionError) as refused:
        repo.create(UID, name)
    assert refused.value.code == "invalid_name"


def test_the_cap_holds_and_a_removed_connection_frees_its_place(repo):
    created = [repo.create(UID, f"Tool {index}")[0] for index in range(memory_connections.MAX_CONNECTIONS)]
    with pytest.raises(MemoryConnectionError) as refused:
        repo.create(UID, "One too many")
    assert refused.value.code == "limit_reached"
    # Another account has its own places.
    repo.create(OTHER, "Theirs")
    repo.revoke(UID, created[0]["id"])
    repo.create(UID, "Now it fits")
    assert len(repo.list(UID)) == memory_connections.MAX_CONNECTIONS


def test_revoking_deletes_the_token_at_once_and_only_the_owner_can(db, repo):
    connection, token = repo.create(UID, "Codex")
    with pytest.raises(MemoryConnectionError) as foreign:
        repo.revoke(OTHER, connection["id"])
    assert foreign.value.code == "not_found"
    repo.authenticate(token)
    repo.revoke(UID, connection["id"])
    with pytest.raises(InvalidToken):
        repo.authenticate(token)
    assert stored(db, memory_connections.CONNECTIONS_COLLECTION) == {}
    assert repo.list(UID) == []
    for missing in (connection["id"], "not-an-id", "../" + connection["id"]):
        with pytest.raises(MemoryConnectionError) as gone:
            repo.revoke(UID, missing)
        assert gone.value.code == "not_found"


def test_last_used_is_written_at_most_every_few_minutes(db, repo):
    _, token = repo.create(UID, "Cursor")
    start = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc)
    key = memory_connections.hash_token(token)
    repo.authenticate(token, now=start)
    assert stored(db, memory_connections.CONNECTIONS_COLLECTION)[key]["last_used_at"] == start
    writes = len(db.write_log)
    repo.authenticate(token, now=start + timedelta(minutes=4))
    assert len(db.write_log) == writes
    later = start + memory_connections.LAST_USED_WRITE_INTERVAL + timedelta(seconds=1)
    repo.authenticate(token, now=later)
    assert repo.list(UID)[0]["last_used_at"] == later.isoformat()


def test_a_late_last_used_write_does_not_bring_a_revoked_token_back(db, repo):
    connection, token = repo.create(UID, "Cursor")
    original_get = db.collection(memory_connections.CONNECTIONS_COLLECTION).document(
        memory_connections.hash_token(token)).get()

    class Racing(FirestoreMemoryConnections):
        def _ref(self, token_hash):
            ref = super()._ref(token_hash)
            ref.get = lambda **_: original_get
            return ref

    repo.revoke(UID, connection["id"])
    Racing(db).authenticate(token)
    assert stored(db, memory_connections.CONNECTIONS_COLLECTION) == {}


def test_no_token_is_made_for_an_account_being_deleted(db, repo):
    db.collection("account_deletion_jobs").document(UID).set({"status": "pending"})
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        repo.create(UID, "Late request")
    assert stored(db, memory_connections.CONNECTIONS_COLLECTION) == {}


def test_account_deletion_removes_every_token_of_the_account(db, repo):
    _, mine = repo.create(UID, "Claude Code")
    repo.create(UID, "Codex")
    _, theirs = repo.create(OTHER, "Theirs")
    memory_connections.delete_for_account(db, UID)
    assert repo.list(UID) == [] and stored(db, memory_connections.SLOTS_COLLECTION).keys() == {OTHER}
    with pytest.raises(InvalidToken):
        repo.authenticate(mine)
    assert repo.authenticate(theirs).uid == OTHER


# --- Settings endpoints -------------------------------------------------------

@pytest.fixture
def api(monkeypatch, db):
    limiter.reset()
    api_uid_limiter.reset()
    monkeypatch.setattr(router_module, "connections", FirestoreMemoryConnections(db))
    monkeypatch.setattr(router_module, "verify_user_token",
                        lambda token, **kw: {"verified": UID, "other": OTHER}[token])
    app = FastAPI()
    app.state.limiter = limiter
    app.add_middleware(CustomSecurityMiddleware)
    app.include_router(router_module.router)
    return TestClient(app)


PATH = "/api/my/memory/connections"


def test_settings_create_list_and_revoke(api):
    assert api.get(PATH).status_code == 401
    assert api.get(PATH, headers=AUTH).json() == {"connections": [], "limit": 10}
    created = api.post(PATH, headers=AUTH, json={"name": "Claude Code"})
    assert created.status_code == 201
    body = created.json()
    assert set(body) == {"connection", "token"}
    assert set(body["connection"]) == {"id", "name", "created_at", "last_used_at"}
    assert body["connection"]["name"] == "Claude Code" and body["connection"]["last_used_at"] is None
    assert created.headers["cache-control"] == "private, no-store"
    listed = api.get(PATH, headers=AUTH)
    assert listed.json()["connections"] == [body["connection"]]
    assert body["token"] not in listed.text
    # Another account sees none of it and cannot remove it.
    other = {"Authorization": "Bearer other"}
    assert api.get(PATH, headers=other).json()["connections"] == []
    foreign = api.delete(f"{PATH}/{body['connection']['id']}", headers=other)
    assert foreign.status_code == 404 and foreign.json()["detail"]["error_code"] == "not_found"
    removed = api.delete(f"{PATH}/{body['connection']['id']}", headers=AUTH)
    assert removed.status_code == 200 and removed.json() == {"status": "success"}
    assert api.get(PATH, headers=AUTH).json()["connections"] == []
    assert api.delete(f"{PATH}/{body['connection']['id']}", headers=AUTH).status_code == 404


def test_settings_refusals_say_why(api):
    long_name = api.post(PATH, headers=AUTH, json={"name": "x" * 61})
    assert long_name.status_code == 422 and long_name.json()["detail"]["error_code"] == "invalid_name"
    assert api.post(PATH, headers=AUTH, json={"name": 5}).status_code == 422
    assert api.post(PATH, headers=AUTH, json={"name": "a", "scope": "memory:write"}).status_code == 422
    limiter.reset()  # the per-IP 10/minute, not the subject here
    for index in range(10):
        assert api.post(PATH, headers=AUTH, json={"name": f"Tool {index}"}).status_code == 201
    limiter.reset()
    full = api.post(PATH, headers=AUTH, json={"name": "Eleventh"})
    assert full.status_code == 409 and full.json()["detail"]["error_code"] == "limit_reached"


def test_creating_tokens_is_rate_limited_per_account(api, monkeypatch):
    monkeypatch.setattr(router_module, "CREATES_PER_HOUR", 2)
    first = api.post(PATH, headers=AUTH, json={"name": "One"})
    revoke = api.delete(f"{PATH}/{first.json()['connection']['id']}", headers=AUTH)
    assert revoke.status_code == 200
    assert api.post(PATH, headers=AUTH, json={"name": "Two"}).status_code == 201
    limited = api.post(PATH, headers=AUTH, json={"name": "Three"})
    assert limited.status_code == 429 and int(limited.headers["retry-after"]) > 0
    assert limited.json()["detail"]["error_code"] == "rate_limited"


def test_an_account_being_deleted_gets_no_new_token(api, db):
    db.collection("account_deletion_jobs").document(UID).set({"status": "pending"})
    refused = api.post(PATH, headers=AUTH, json={"name": "Late"})
    assert refused.status_code == 403
