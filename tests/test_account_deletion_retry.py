"""Failure injection for durable, per-area account deletion retries."""

from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest
from firebase_admin import firestore

from app.core import security
from app.services import (
    account_deletion, agent_vm, agent_workspace, connect_devices, connect_hub,
    memory_connections, ops_tokens, persistence_guard, push, telegram_watch,
)
from app.services.account_deletion import FirestoreAccountDeletion
from app.services.api_account_cleanup import ApiAccountInactive
from app.services.push_devices import FirestorePushDevices
from test_chat_history import FakeChatDatabase, FakeDocumentRef


class Snapshot:
    def __init__(self, data, reference=None, document_id="owner"):
        self.exists = data is not None
        self._data = dict(data or {})
        self.reference = reference
        self.id = document_id

    def to_dict(self):
        return dict(self._data)


class MemoryDocument:
    def __init__(self):
        self.data = None
        self.deleted = 0

    def get(self):
        return Snapshot(self.data, self)

    def set(self, values, merge=False):
        current = dict(self.data or {}) if merge else {}
        for key, value in values.items():
            if value is firestore.DELETE_FIELD:
                current.pop(key, None)
            else:
                current[key] = value
        self.data = current

    def delete(self):
        self.deleted += 1
        self.data = None

    def collection(self, _name):
        return EmptyCollection()


class EmptyCollection:
    def stream(self):
        return iter(())


class Collection:
    def __init__(self, db, name):
        self.db = db
        self.name = name

    def document(self, document_id):
        return self.db.documents.setdefault((self.name, document_id), MemoryDocument())


class MemoryDatabase:
    def __init__(self):
        self.documents = {}

    def collection(self, name):
        return Collection(self, name)


def test_failed_area_remains_pending_and_only_that_area_is_retried(monkeypatch):
    db = MemoryDatabase()
    service = FirestoreAccountDeletion(db)
    calls = {
        "api": 0,
        "subcollections": 0,
        "chats": 0,
        "uid_queries": 0,
        "shares": 0,
        "pending": 0,
        "watches": 0,
        "watch_indexes": 0,
        "guards": 0,
        "follows": 0,
        "auth": 0,
        "outbox": 0,
        "tier_audit": 0,
        "workspace": 0,
        "agent_watches": 0,
        "sign_in_links": 0,
        "memory_connections": 0,
        "connect_devices": 0,
        "push_devices": 0,
        "ops_tokens": 0,
    }

    monkeypatch.setattr(
        service,
        "_delete_persistence_guards",
        lambda uid, email: calls.__setitem__("guards", calls["guards"] + 1),
    )
    monkeypatch.setattr(
        service,
        "_delete_api_access",
        lambda uid: calls.__setitem__("api", calls["api"] + 1),
    )
    monkeypatch.setattr(
        service,
        "_delete_memory_connections",
        lambda uid: calls.__setitem__("memory_connections", calls["memory_connections"] + 1),
    )
    monkeypatch.setattr(
        service,
        "_delete_connect_devices",
        lambda uid: calls.__setitem__("connect_devices", calls["connect_devices"] + 1),
    )
    monkeypatch.setattr(
        service,
        "_delete_push_devices",
        lambda uid: calls.__setitem__("push_devices", calls["push_devices"] + 1),
    )
    monkeypatch.setattr(
        service,
        "_delete_ops_tokens",
        lambda uid: calls.__setitem__("ops_tokens", calls["ops_tokens"] + 1),
    )
    monkeypatch.setattr(
        service,
        "_delete_agent_workspace",
        lambda uid: calls.__setitem__("workspace", calls["workspace"] + 1),
    )
    monkeypatch.setattr(
        service,
        "_delete_user_subcollections",
        lambda uid: calls.__setitem__("subcollections", calls["subcollections"] + 1),
    )
    monkeypatch.setattr(
        service,
        "_delete_uid_queries",
        lambda uid: calls.__setitem__("uid_queries", calls["uid_queries"] + 1),
    )

    def shares(uid):
        calls["shares"] += 1
        if calls["shares"] == 1:
            raise RuntimeError("injected share failure")

    monkeypatch.setattr(service, "_delete_owned_shares", shares)

    def delete_query(collection, field, value):
        key = {"pending_results": "pending", "answer_receipts": "receipts"}.get(collection, "watches")
        calls[key] = calls.get(key, 0) + 1

    monkeypatch.setattr(service, "_delete_query", delete_query)
    monkeypatch.setattr(
        service,
        "_delete_orphan_watches",
        lambda uid: calls.__setitem__("watches", calls["watches"] + 1),
    )
    monkeypatch.setattr(
        service,
        "_delete_agent_watches",
        lambda uid: calls.__setitem__("agent_watches", calls["agent_watches"] + 1),
    )
    monkeypatch.setattr(
        service,
        "_delete_watch_indexes",
        lambda uid: calls.__setitem__(
            "watch_indexes", calls["watch_indexes"] + 1
        ),
    )
    monkeypatch.setattr(
        service,
        "_delete_notification_outbox",
        lambda uid: calls.__setitem__("outbox", calls["outbox"] + 1),
    )
    monkeypatch.setattr(
        service,
        "_delete_email_follows",
        lambda email: calls.__setitem__("follows", calls["follows"] + 1),
    )
    monkeypatch.setattr(
        service,
        "_delete_sign_in_links",
        lambda uid: calls.__setitem__("sign_in_links", calls["sign_in_links"] + 1),
    )
    monkeypatch.setattr(
        service,
        "_delete_auth_user",
        lambda uid: calls.__setitem__("auth", calls["auth"] + 1),
    )

    class Chats:
        def __init__(self, _db):
            pass

        def delete_all_chats(self, uid):
            calls["chats"] += 1

    def tier_audit(uid, db=None):
        calls["tier_audit"] += 1

    monkeypatch.setattr(
        "app.services.account_deletion.account_tier.delete_account_audit",
        tier_audit,
    )

    with patch("app.services.account_deletion.ChatStore", Chats):
        service.start("owner", email="Owner@Example.test")
        first_errors = service.cleanup_uid("owner")
        second_errors = service.cleanup_uid("owner")

    assert first_errors == ["owned_shares"]
    assert second_errors == []
    assert calls["shares"] == 2
    assert calls["api"] == 1
    # The user's computers for their own plans (connect_devices.py).
    assert calls["connect_devices"] == 1
    # Browsers and phones that get its notifications (push_devices.py).
    assert calls["push_devices"] == 1
    # Tokens through which other AI tools read memory (memory_connections.py).
    assert calls["memory_connections"] == 1
    # Tokens of an admin's iPhone widget (ops_tokens.py).
    assert calls["ops_tokens"] == 1
    assert calls["subcollections"] == 1
    # The account's workspace VM (agent_workspace.py) goes with it, once.
    assert calls["workspace"] == 1
    assert calls["chats"] == 1
    assert calls["watches"] == 1
    # Watches that run the Agent (agent_watches.py) carry their task: once too.
    assert calls["agent_watches"] == 1
    # Stored /ask answers are owner data and go with the account.
    assert calls["receipts"] == 1
    assert calls["watch_indexes"] == 1
    assert calls["guards"] == 1
    assert calls["follows"] == 1
    # Open sign-in links name the account (sign_in_links.py).
    assert calls["sign_in_links"] == 1
    assert calls["outbox"] == 1
    assert calls["tier_audit"] == 1
    assert calls["auth"] == 1
    job = db.collection("account_deletion_jobs").document("owner").data
    assert job["status"] == "completed"
    assert job["cleanup_pending"] is False
    assert "email" not in job
    assert all(job["completed_areas"].values())


@pytest.fixture
def accounts(monkeypatch):
    db = FakeChatDatabase()
    monkeypatch.setattr(account_deletion.auth, "revoke_refresh_tokens", Mock())
    monkeypatch.setattr(account_deletion.auth, "delete_user", Mock())
    monkeypatch.setattr(account_deletion.auth, "get_user", Mock())
    monkeypatch.setattr(agent_vm, "configured", lambda: False)
    monkeypatch.setattr(agent_vm, "backend", lambda: None)
    monkeypatch.setattr(account_deletion, "hub", connect_hub.Hub())
    monkeypatch.setattr(account_deletion, "connect_reviews", Mock())
    monkeypatch.setattr(security, "_auth_tombstone_cache", {})
    monkeypatch.setattr(security, "db_firestore", db)
    return db


def _connect(db, uid):
    devices = connect_devices.FirestoreConnectDevices(db)
    _, code = devices.create_pairing(uid)
    _, _, token = devices.pair(code, name="Test", platform="mac", arch="arm64", version="1")
    devices.create_pairing(uid)
    line = SimpleNamespace(device=devices.authenticate(token), closed=Mock(is_set=lambda: False), loop=Mock())
    assert account_deletion.hub.register(line, since=0) is None
    FirestorePushDevices(db).put(uid, "phone-" + uid, {"transport": "apns"})
    memory_connections.FirestoreMemoryConnections(db).create(uid, "Test")
    ops_tokens.FirestoreOpsTokens(db).create(uid, "Test")
    user = db.collection("users").document(uid)
    user.set({"email": uid + "@example.invalid"})
    for name in ("github_connections", "github_oauth_states", "google_connections", "google_oauth_states",
                 "google_write_intents", "mcp_connections", "mcp_oauth_states", "chat_state"):
        user.collection(name).document("fixture").set({"owner": uid})
    db.collection("notification_outbox").document(uid).set({"uid": uid})
    return line


def test_device_failure_blocks_access_and_only_unfinished_work_resumes(accounts, monkeypatch):
    db, owner, other = accounts, "deleting", "remaining"
    other_line = _connect(db, other)
    untouched = deepcopy(db.documents)
    line = _connect(db, owner)
    service = FirestoreAccountDeletion(db)
    job = service._job_ref(owner)
    original = FakeDocumentRef.delete

    def interrupt(ref):
        if ref.path[0] == connect_devices.PAIRINGS_COLLECTION:
            raise OSError("pairing storage unavailable")
        original(ref)

    service.start(owner, email="deleting@example.invalid")
    assert account_deletion.hub.of_token(line.device.token_hash) is None
    with monkeypatch.context() as failure:
        failure.setattr(FakeDocumentRef, "delete", interrupt)
        assert service.cleanup_uid(owner) == ["connect_devices"]
    pending = job.get().to_dict()
    assert pending["status"] == "pending" and pending["cleanup_pending"]
    assert pending["cleanup_errors"] == ["connect_devices"]
    assert "connect_devices" not in pending["completed_areas"]
    assert pending["completed_areas"]["push_devices"]
    assert security._is_account_tombstoned(owner)
    account_deletion.connect_reviews.drop_account.assert_called_with(owner)
    assert account_deletion.hub.of_token(other_line.device.token_hash) is other_line
    with pytest.raises(ApiAccountInactive):
        service._api_cleanup.ensure_active(owner)
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        connect_devices.FirestoreConnectDevices(db).create_pairing(owner)
    assert {path: db.documents[path] for path in untouched} == untouched

    db.write_log.clear()
    resumed = FirestoreAccountDeletion(db)
    assert resumed.retry_pending() == 1
    assert resumed.retry_pending() == 0
    assert all(path[0] in {"account_deletion_jobs", "api_consensus_account_blocks",
                           "connect_pairings", "connect_device_slots"} for _, path in db.write_log)
    account_deletion.auth.delete_user.assert_called_once_with(owner)
    account_deletion.auth.revoke_refresh_tokens.assert_called_once_with(owner)
    assert account_deletion.hub.of_token(other_line.device.token_hash) is other_line
    final = job.get().to_dict()
    assert final["status"] == "completed" and not final["cleanup_pending"] and not final["cleanup_errors"]
    assert final["completed_areas"] == {**pending["completed_areas"], "connect_devices": True}
    assert db.documents == {**untouched, job.path: final}


def test_retry_preserves_telegram_chat_relinked_after_interruption(accounts):
    db = accounts
    # The old mapping was removed before the old connection, then another account linked the chat.
    for uid in ("old", "new"):
        db.collection(telegram_watch.CONNECTIONS_COLLECTION).document(uid).set(
            {"uid": uid, "chat_id": "123", "enabled": True})
    mapping = db.collection(telegram_watch.CHATS_COLLECTION).document(telegram_watch._digest("123"))
    mapping.set({"uid": "new", "chat_id": "123"})
    service = FirestoreAccountDeletion(db)
    service.start("old")
    assert service.retry_pending() == 1
    assert not db.collection(telegram_watch.CONNECTIONS_COLLECTION).document("old").get().exists
    assert telegram_watch._connection_by_chat("123", db=db) == {"uid": "new", "chat_id": "123", "enabled": True}


def test_workspace_remains_retryable_without_provider(accounts, monkeypatch):
    db, uid = accounts, "workspace-owner"
    workspace = agent_workspace.ref(db, uid)
    workspace.set({"name": agent_vm.workspace_name(uid)})
    service = FirestoreAccountDeletion(db)
    service.start(uid)
    assert service.cleanup_uid(uid) == ["agent_workspace"]
    assert FirestoreAccountDeletion(db).retry_pending() == 0
    assert workspace.get().exists
    provider = Mock()
    monkeypatch.setattr(agent_vm, "backend", lambda: provider)
    assert FirestoreAccountDeletion(db).retry_pending() == 1
    provider.delete.assert_any_call(agent_vm.workspace_name(uid))
    assert not workspace.get().exists


def test_interrupted_api_block_removal_is_retried_before_completion(accounts, monkeypatch):
    db, uid = accounts, "interrupted"
    service = FirestoreAccountDeletion(db)
    service.start(uid)
    monkeypatch.setattr(service._api_cleanup, "clear_completed_block", Mock(side_effect=SystemExit))
    with pytest.raises(SystemExit):
        service.cleanup_uid(uid)
    assert FirestoreAccountDeletion(db).retry_pending() == 1
    assert not db.collection("api_consensus_account_blocks").document(uid).get().exists
    account_deletion.auth.delete_user.assert_called_once_with(uid)
    job = service._job_ref(uid).get().to_dict()
    assert job["status"] == "completed"
    assert service.cleanup_uid(uid) == []
    assert service._job_ref(uid).get().to_dict() == job


def test_status_read_that_started_before_deletion_cannot_unblock_the_account(accounts, monkeypatch):
    service = FirestoreAccountDeletion(accounts)
    read = security._read_account_tombstone

    def stale(uid):
        result = read(uid)
        service.start(uid)
        return result

    with monkeypatch.context() as race:
        race.setattr(security, "_read_account_tombstone", stale)
        assert security._is_account_tombstoned("starting")
    assert security._is_account_tombstoned("starting")
    assert not security._is_account_tombstoned("other")


def test_push_failure_does_not_leave_a_notification_waiting(accounts, monkeypatch):
    uid = "push-owner"
    waiting, other = Mock(), Mock()
    monkeypatch.setattr(push, "_held", {(uid, "chat"): (waiting, "done"), ("other", "chat"): (other, "done")})
    devices = FirestorePushDevices(accounts)
    devices.put(uid, "phone", {"transport": "apns"})
    service = FirestoreAccountDeletion(accounts)
    service.start(uid)
    waiting.cancel.assert_called_once_with()
    with monkeypatch.context() as failure:
        failure.setattr(FirestorePushDevices, "delete_account", Mock(side_effect=OSError))
        assert service.cleanup_uid(uid) == ["push_devices"]
    waiting.cancel.assert_called_once_with()
    other.cancel.assert_not_called()
    assert devices.list(uid)
    assert FirestoreAccountDeletion(accounts).retry_pending() == 1
    assert not devices.list(uid)


def test_failed_disconnect_callback_is_repeated_by_device_area(accounts, monkeypatch):
    uid = "callback-owner"
    line = _connect(accounts, uid)
    callback = Mock(side_effect=[RuntimeError("interrupted"), None])
    monkeypatch.setattr(account_deletion.hub, "on_drop", callback)
    service = FirestoreAccountDeletion(accounts)
    assert service.start(uid)["status"] == "pending"
    assert account_deletion.hub.of_token(line.device.token_hash) is None
    assert FirestoreAccountDeletion(accounts).retry_pending() == 1
    assert callback.call_count == 2


def test_the_access_at_apple_is_ended_even_when_apple_was_away_at_first(accounts, monkeypatch):
    owner, kept = "deleting", {"token": "lasting", "hint": "refresh_token", "client": "app"}
    service = FirestoreAccountDeletion(accounts)
    job = service._job_ref(owner)
    revoke = Mock(side_effect=[account_deletion.apple_sign_in.AppleUnavailable("down"), None])
    monkeypatch.setattr(account_deletion.apple_sign_in, "revoke", revoke)

    service.start(owner, apple=kept)
    # Asking for the deletion again, without the proof, keeps the first one.
    service.start(owner)
    assert service.cleanup_uid(owner) == ["apple_sign_in"]
    assert job.get().to_dict()["apple_grant"] == kept
    assert service.cleanup_uid(owner) == []
    assert [call.args for call in revoke.call_args_list] == [(kept,), (kept,)]
    assert "apple_grant" not in job.get().to_dict()
