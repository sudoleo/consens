"""Tokens with which an admin's iPhone widget reads the ops snapshot
(ops_tokens.py): shown once, stored as their hash, capped, revoked by
deletion, and only ever good for the snapshot of an account still admin."""
import hashlib
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers import admin as admin_router
from app.core.rate_limit import api_uid_limiter, limiter
from app.core.security import CustomSecurityMiddleware
from app.services import ops_tokens, persistence_guard
from app.services.agent_memory import looks_like_secret
from app.services.ops_tokens import FirestoreOpsTokens, InvalidToken, OpsTokenError
from test_chat_history import FakeChatDatabase

UID = "owner-uid"
OTHER = "other-admin"


@pytest.fixture
def db():
    return FakeChatDatabase()


@pytest.fixture
def repo(db):
    return FirestoreOpsTokens(db)


def stored(db, collection):
    return {path[-1]: data for path, data in db.documents.items() if path[0] == collection}


def test_the_token_is_shown_once_and_its_id_is_its_hash(db, repo):
    token, plaintext = repo.create(UID, "  iPhone\u200b widget\n ")
    assert ops_tokens.TOKEN_RE.fullmatch(plaintext) and plaintext.startswith("cns_ops_")
    # The iPhone app computes the same id from the token it holds.
    assert token["id"] == hashlib.sha256(plaintext.encode()).hexdigest()
    assert token["label"] == "iPhone widget" and token["last_used_at"] is None and token["created_at"]
    documents = stored(db, ops_tokens.TOKENS_COLLECTION)
    assert list(documents) == [token["id"]]
    assert documents[token["id"]]["scope"] == "ops:read" and documents[token["id"]]["uid"] == UID
    assert plaintext not in repr(db.documents) and plaintext[len("cns_ops_"):] not in repr(db.documents)
    assert repo.list(UID) == [token]
    identity = repo.authenticate(plaintext)
    assert identity.uid == UID and identity.token_id == token["id"]
    # Secret filters know it: the Agent never keeps it as a memory.
    assert looks_like_secret(f"my widget token is {plaintext}") and looks_like_secret(plaintext)


def test_only_a_well_formed_existing_token_authenticates(repo):
    _token, plaintext = repo.create(UID, "iPhone widget")
    for bad in ("", "Bearer x", "cns_ops_short", "cns_mem_" + "a" * 43, plaintext + "x", " " * 3):
        with pytest.raises(InvalidToken):
            repo.authenticate(bad)
    with pytest.raises(InvalidToken):
        repo.authenticate("cns_ops_" + "A" * 43)


@pytest.mark.parametrize("label", ["", "  ", "\u200b\n", "x" * 61, 5, None])
def test_a_token_needs_a_short_label(repo, label):
    with pytest.raises(OpsTokenError) as refused:
        repo.create(UID, label)
    assert refused.value.code == "invalid_label"


def test_the_cap_holds_per_account_and_revoking_frees_a_place(repo):
    made = [repo.create(UID, f"Device {index}")[0] for index in range(ops_tokens.MAX_TOKENS)]
    with pytest.raises(OpsTokenError) as refused:
        repo.create(UID, "One too many")
    assert refused.value.code == "limit_reached"
    repo.create(OTHER, "Theirs")
    repo.revoke(UID, made[0]["id"])
    repo.create(UID, "Fits again")
    assert len(repo.list(UID)) == ops_tokens.MAX_TOKENS


def test_revoking_deletes_at_once_and_only_the_owner_can(db, repo):
    token, plaintext = repo.create(UID, "iPhone widget")
    with pytest.raises(OpsTokenError) as foreign:
        repo.revoke(OTHER, token["id"])
    assert foreign.value.code == "not_found"
    repo.revoke(UID, token["id"])
    with pytest.raises(InvalidToken):
        repo.authenticate(plaintext)
    assert stored(db, ops_tokens.TOKENS_COLLECTION) == {} and repo.list(UID) == []
    for missing in (token["id"], "not-an-id", "../" + token["id"], token["id"].upper()):
        with pytest.raises(OpsTokenError) as gone:
            repo.revoke(UID, missing)
        assert gone.value.code == "not_found"


def test_last_used_is_written_at_most_every_five_minutes(db, repo):
    token, plaintext = repo.create(UID, "iPhone widget")
    start = datetime(2026, 12, 21, 12, 0, tzinfo=timezone.utc)
    repo.authenticate(plaintext, now=start)
    assert stored(db, ops_tokens.TOKENS_COLLECTION)[token["id"]]["last_used_at"] == start
    writes = len(db.write_log)
    repo.authenticate(plaintext, now=start + ops_tokens.LAST_USED_WRITE_INTERVAL)
    assert len(db.write_log) == writes
    later = start + ops_tokens.LAST_USED_WRITE_INTERVAL + timedelta(seconds=1)
    repo.authenticate(plaintext, now=later)
    assert repo.list(UID)[0]["last_used_at"] == later.isoformat()


def test_a_late_last_used_write_does_not_bring_a_revoked_token_back(db, repo):
    token, plaintext = repo.create(UID, "iPhone widget")
    before = db.collection(ops_tokens.TOKENS_COLLECTION).document(token["id"]).get()

    class Racing(FirestoreOpsTokens):
        def _ref(self, token_id):
            ref = super()._ref(token_id)
            ref.get = lambda **_: before
            return ref

    repo.revoke(UID, token["id"])
    Racing(db).authenticate(plaintext)
    assert stored(db, ops_tokens.TOKENS_COLLECTION) == {}


def test_an_account_being_deleted_gets_no_token_and_deletion_removes_them(db, repo):
    _token, mine = repo.create(UID, "iPhone widget")
    _token, theirs = repo.create(OTHER, "Theirs")
    db.collection("account_deletion_jobs").document(UID).set({"status": "pending"})
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        repo.create(UID, "Late")
    ops_tokens.delete_for_account(db, UID)
    with pytest.raises(InvalidToken):
        repo.authenticate(mine)
    assert repo.list(UID) == [] and stored(db, ops_tokens.SLOTS_COLLECTION).keys() == {OTHER}
    assert repo.authenticate(theirs).uid == OTHER


# --- admin endpoints ------------------------------------------------------------

PATH = "/api/admin/ops-tokens"
AUTH = {"Authorization": "Bearer firebase-id-token"}


@pytest.fixture
def api(monkeypatch, db):
    limiter.reset()
    api_uid_limiter.reset()
    monkeypatch.setattr(admin_router, "ops_tokens", FirestoreOpsTokens(db))
    admins = {"admin": UID, "other": OTHER}
    monkeypatch.setattr(admin_router, "extract_id_token",
                        lambda request, _data: request.headers.get("authorization", "").removeprefix("Bearer ") or None)
    monkeypatch.setattr(admin_router, "verify_user_token", lambda token, **_kw: admins.get(token, "plain-user"))
    monkeypatch.setattr(admin_router, "is_user_admin", lambda uid: uid in admins.values())
    app = FastAPI()
    app.state.limiter = limiter
    app.add_middleware(CustomSecurityMiddleware)
    app.include_router(admin_router.router)
    return TestClient(app)


def as_(who):
    return {"Authorization": f"Bearer {who}"}


def test_an_admin_mints_lists_and_revokes_their_own_tokens(api):
    created = api.post(PATH, headers=as_("admin"), json={"label": "iPhone widget"})
    assert created.status_code == 201
    body = created.json()
    assert set(body) == {"id", "token", "label", "created_at", "last_used_at"}
    assert body["id"] == hashlib.sha256(body["token"].encode()).hexdigest()
    assert created.headers["cache-control"] == "private, no-store"
    listed = api.get(PATH, headers=as_("admin"))
    assert listed.json() == {"tokens": [{key: body[key] for key in ("id", "label", "created_at", "last_used_at")}]}
    assert body["token"] not in listed.text
    # Another admin sees none of it and cannot revoke it.
    assert api.get(PATH, headers=as_("other")).json() == {"tokens": []}
    assert api.delete(f"{PATH}/{body['id']}", headers=as_("other")).status_code == 404
    removed = api.delete(f"{PATH}/{body['id']}", headers=as_("admin"))
    assert removed.status_code == 200 and removed.json() == {"status": "success"}
    assert api.get(PATH, headers=as_("admin")).json() == {"tokens": []}
    assert api.delete(f"{PATH}/{body['id']}", headers=as_("admin")).status_code == 404


def test_only_an_admin_manages_widget_tokens(api):
    for method, path, body in (("post", PATH, {"label": "x"}), ("get", PATH, None), ("delete", f"{PATH}/{'a' * 64}", None)):
        kwargs = {"json": body} if body else {}
        assert getattr(api, method)(path, headers=as_("plain"), **kwargs).status_code == 403
        assert getattr(api, method)(path, **kwargs).status_code == 401


def test_refusals_say_why(api, db):
    assert api.post(PATH, headers=as_("admin"), json={"label": "x" * 61}).json()["detail"]["error_code"] == "invalid_label"
    assert api.post(PATH, headers=as_("admin"), json={"label": 5}).status_code == 422
    assert api.post(PATH, headers=as_("admin"), json={"label": "a", "scope": "ops:write"}).status_code == 422
    for index in range(ops_tokens.MAX_TOKENS):
        limiter.reset()  # the per-IP 10/minute, not the subject here
        assert api.post(PATH, headers=as_("admin"), json={"label": f"Device {index}"}).status_code == 201
    full = api.post(PATH, headers=as_("admin"), json={"label": "Sixth"})
    assert full.status_code == 409 and full.json()["detail"]["error_code"] == "limit_reached"
    db.collection("account_deletion_jobs").document(OTHER).set({"status": "pending"})
    assert api.post(PATH, headers=as_("other"), json={"label": "Late"}).status_code == 403


def test_minting_is_rate_limited_per_account(api, monkeypatch):
    monkeypatch.setattr(admin_router, "OPS_TOKEN_CREATES_PER_HOUR", 2)
    first = api.post(PATH, headers=as_("admin"), json={"label": "One"}).json()
    assert api.delete(f"{PATH}/{first['id']}", headers=as_("admin")).status_code == 200
    assert api.post(PATH, headers=as_("admin"), json={"label": "Two"}).status_code == 201
    limited = api.post(PATH, headers=as_("admin"), json={"label": "Three"})
    assert limited.status_code == 429 and int(limited.headers["retry-after"]) > 0
    assert limited.json()["detail"]["error_code"] == "rate_limited"


def test_a_store_failure_says_nothing_inside(api, monkeypatch):
    def broken(*_args, **_kwargs):
        raise RuntimeError("ops_tokens/" + "f" * 64 + " unreachable")
    monkeypatch.setattr(admin_router.ops_tokens, "list", broken)
    monkeypatch.setattr(admin_router.ops_tokens, "create", broken)
    for response in (api.get(PATH, headers=as_("admin")), api.post(PATH, headers=as_("admin"), json={"label": "x"})):
        assert response.status_code == 503 and "unreachable" not in response.text


def test_a_minted_token_reads_the_snapshot_until_it_is_revoked(api):
    created = api.post(PATH, headers=as_("admin"), json={"label": "iPhone widget"}).json()
    widget = {"Authorization": "Bearer " + created["token"]}
    with patch.object(admin_router.ops_snapshot, "snapshot", return_value={"schema": 1}):
        assert api.get("/api/admin/ops-snapshot", headers=widget).json() == {"schema": 1}
        # The widget token is no admin login.
        assert api.get(PATH, headers=widget).status_code == 403
        api.delete(f"{PATH}/{created['id']}", headers=as_("admin"))
        assert api.get("/api/admin/ops-snapshot", headers=widget).status_code == 401
