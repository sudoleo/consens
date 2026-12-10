"""Remember/Correct memory on native Firestore: the list change and the
finished request in one transaction, lease and deletion fences and Undo by
the list's rules, with persisted oracles (MOCK_LLM decides)."""
from datetime import datetime, timedelta, timezone
import pytest
from app.core import config
from app.services import memory_edit, persistence_guard, user_memory
from adapter_test_support import http_adapter, login
from native_support import native_db, race, tree

ENGINEER = "Works as an engineer."


def seeded(db):
    uid, now = db.owner(), datetime.now(timezone.utc)
    repo = memory_edit.FirestoreMemoryEditRepository(db)
    memory = db.collection("users").document(uid).collection(user_memory.MEMORY_COLLECTION)
    memory.document("profile").set(
        {**user_memory.empty_profile(), "notes": "Keep all of these notes.", "revision": 4}
    )
    memory.document("entries").set({"schema_version": 1, "revision": 3, "changes": [], "items": [
        {"id": "m00000a", "text": ENGINEER, "origin": "user", "group": "role",
         "created_at": now, "updated_at": now}]})
    db.tracked(memory_edit.USAGE_COLLECTION, memory_edit._hash(uid))
    # Leave the shared demo daily counter intact; never delete another worker's
    # global budget while cleaning up this test's private owner documents.
    return uid, now, repo


def edit(repo, uid, request, selected, correction, intent="add"):
    return memory_edit.MemoryEditService(repo).edit(
        uid, tier="free", client_request_id=request, source_kind="consensus", selected_text=selected,
        correction=correction, intent=intent, config=config.DEFAULT_MEMORY_EDIT_CONFIG,
    )


def listed(repo, uid):
    return [(item["id"], item["text"], item["group"]) for item in repo.items.get(uid)[0]]


def reserved(db):
    uid, now, repo = seeded(db)
    request = "native-memory-request"
    reservation = repo.reserve(uid, client_request_id=request, fingerprint="f" * 64, tier="free",
                               config=config.DEFAULT_MEMORY_EDIT_CONFIG, now=now)
    arguments = dict(client_request_id=request, fingerprint="f" * 64, lease_nonce=reservation["lease_nonce"],
                     expected_revision=3, now=now,
                     change={"op": "update", "id": "m00000a", "text": "Works as a designer.", "group": "role"})
    return uid, now, repo, arguments


@pytest.fixture
def mock_llm(monkeypatch):
    monkeypatch.setenv("MOCK_LLM", "1")


def test_native_remember_and_correct_add_update_and_delete_once_each(native_db, mock_llm):
    uid, now, repo = seeded(native_db)
    profile_before = repo.items.profile_ref(uid).get().to_dict()

    added = edit(repo, uid, "native-edit-add-01", "You live in Hanover.", "Lives in Hanover.")
    updated = edit(repo, uid, "native-edit-upd-01", "engineer", "Works as a designer.")
    deleted = edit(repo, uid, "native-edit-del-01", "Hanover", "Forget that.", intent="correct")

    assert [result["operation"] for result in (added, updated, deleted)] == ["append", "replace", "delete"]
    assert listed(repo, uid) == [("m00000a", "Works as a designer.", "role")]
    assert repo.items.profile_ref(uid).get().to_dict() == profile_before
    changes = repo.items.list_changes(uid)
    assert [(change["id"], change["source"]) for change in changes] == [
        (deleted["change_id"], "edit"), (updated["change_id"], "edit"), (added["change_id"], "edit")]
    revision = repo.items.get(uid)[1]
    # A repeated request: the stored answer, no second change.
    assert edit(repo, uid, "native-edit-add-01", "You live in Hanover.", "Lives in Hanover.") == added
    assert repo.items.get(uid)[1] == revision == 6


def test_native_decision_and_manual_save_have_one_revision_winner(native_db):
    uid, now, repo, args = reserved(native_db)

    def decide():
        try:
            return repo.apply_decision(uid, **args)["revision"]
        except memory_edit.MemoryEditError as exc:
            assert exc.code == "revision_conflict"

    def save():
        try:
            return repo.items.apply(uid, [{"op": "update", "id": "m00000a", "text": "Works as a teacher."}],
                                    origin="user", expected_revision=3)["revision"]
        except memory_edit.agent_memory.AgentMemoryError as exc:
            assert exc.code == "revision_conflict"

    results = race(decide, save)
    assert sorted(value for value in results if value is not None) == [4]
    assert repo.items.get(uid)[1] == 4
    assert listed(repo, uid)[0][1] in {"Works as a designer.", "Works as a teacher."}


def test_native_undo_is_owner_bound_idempotent_and_conflict_checked(native_db, mock_llm):
    db = native_db
    uid, now, repo = seeded(db)
    result = edit(repo, uid, "native-undo-0001", "engineer", "Works as a designer.")
    before = tree(db.collection("users").document(uid))
    for owner, at in [(db.owner(), now), (uid, now + timedelta(days=31))]:
        with pytest.raises(memory_edit.MemoryEditError) as caught:
            repo.undo(owner, result["revision_id"], now=at)
        assert caught.value.code == "revision_not_found"
        assert tree(db.collection("users").document(uid)) == before
    undone = repo.undo(uid, result["revision_id"])
    assert repo.undo(uid, result["revision_id"]) == undone
    assert listed(repo, uid) == [("m00000a", ENGINEER, "role")]

    again = edit(repo, uid, "native-undo-0002", "engineer", "Works as a pilot.")
    repo.items.apply(uid, [{"op": "update", "id": "m00000a", "text": "Works as a captain."}], origin="user")
    before = tree(db.collection("users").document(uid))
    with pytest.raises(memory_edit.MemoryEditError) as caught:
        repo.undo(uid, again["revision_id"])
    assert caught.value.code == "undo_conflict"
    assert tree(db.collection("users").document(uid)) == before


def test_native_lost_lease_and_account_tombstone_never_write_memory(native_db):
    db = native_db
    uid, now, repo, args = reserved(db)
    recovered = repo.reserve(
        uid,
        client_request_id=args["client_request_id"],
        fingerprint=args["fingerprint"],
        tier="free",
        config=config.DEFAULT_MEMORY_EDIT_CONFIG,
        now=now + timedelta(hours=1),
    )
    assert recovered["lease_nonce"] != args["lease_nonce"]
    before = tree(db.collection("users").document(uid))
    with pytest.raises(memory_edit.MemoryEditError) as caught:
        repo.apply_decision(uid, **args)
    assert caught.value.code == "lease_lost"
    assert tree(db.collection("users").document(uid)) == before
    db.tracked("account_deletion_jobs", uid).set({"status": "pending"})
    args["lease_nonce"] = recovered["lease_nonce"]
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        repo.apply_decision(uid, **args)
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        repo.reserve(
            uid,
            client_request_id="late-request",
            fingerprint="a" * 64,
            tier="free",
            config=config.DEFAULT_MEMORY_EDIT_CONFIG,
            now=now,
        )
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        repo.undo(uid, "b" * 16, now=now)
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        repo.undo(uid, "b" * 32, now=now)
    assert tree(db.collection("users").document(uid)) == before


def test_native_memory_undo_through_main_preserves_error_status_and_body(
    native_db, http_adapter, monkeypatch
):
    from app.api.routers import users
    from app.core import security

    uid, now, repo, args = reserved(native_db)
    result = repo.apply_decision(uid, **args)
    monkeypatch.setattr(users, "memory_edit_repository", repo)
    monkeypatch.setattr(security, "db_firestore", native_db)
    client = http_adapter.client
    headers = login(uid)
    payload = {"revision_id": result["revision_id"]}
    assert client.post("/api/my/memory/undo", json=payload).status_code == 401
    before = tree(native_db.collection("users").document(uid))
    response = client.post("/api/my/memory/undo", headers=headers, json={"revision_id": "d" * 32})
    assert response.status_code == 404 and response.json()["code"] == "revision_not_found"
    assert tree(native_db.collection("users").document(uid)) == before
    response = client.post("/api/my/memory/undo", headers=headers, json=payload)
    assert response.status_code == 200 and response.json()["status"] == "undone"
    assert client.post("/api/my/memory/undo", headers=headers, json=payload).json() == response.json()
    assert listed(repo, uid) == [("m00000a", ENGINEER, "role")]
    assert repo.items.profile_ref(uid).get().to_dict()["notes"] == "Keep all of these notes."


@pytest.mark.parametrize("operation,write_count", [("apply", 3), ("undo", 1)])
def test_native_commit_failure_has_no_partial_list_request_or_quota(
    native_db, monkeypatch, operation, write_count
):
    from google.cloud.firestore_v1.transaction import Transaction

    uid, now, repo, args = reserved(native_db)
    revision = (
        repo.apply_decision(uid, **args)["revision_id"] if operation == "undo" else None
    )
    user = native_db.collection("users").document(uid)
    usage = native_db.collection(memory_edit.USAGE_COLLECTION).document(
        memory_edit._hash(uid)
    )
    before = (tree(user), usage.get().to_dict())
    attempted = []

    def reject_commit(tx):
        attempted.append(len(tx._write_pbs))
        raise OSError("Synthetic native commit transport failure")

    # Inject only the SDK commit transport failure after all writes are queued:
    # the list, the request record and the released lease, or the list's Undo.
    with monkeypatch.context() as patch:
        patch.setattr(Transaction, "_commit", reject_commit)
        with pytest.raises(OSError, match="native commit transport"):
            if operation == "undo":
                repo.undo(uid, revision, now=now)
            else:
                repo.apply_decision(uid, **args)
    assert attempted == [write_count]
    assert (tree(user), usage.get().to_dict()) == before


def test_native_note_revision_is_answered_without_any_write(native_db):
    uid, now, repo = seeded(native_db)
    legacy = "e" * 32
    native_db.collection("users").document(uid).collection(user_memory.MEMORY_COLLECTION).document(
        memory_edit.REVISION_PREFIX + legacy).set({
            "status": "active", "before": {**user_memory.empty_profile(), "notes": "Older note."},
            "after_revision": 4, "undo_expires_at": now + timedelta(seconds=60)})
    before = tree(native_db.collection("users").document(uid))
    with pytest.raises(memory_edit.MemoryEditError) as caught:
        repo.undo(uid, legacy, now=now)
    assert caught.value.code == "undo_expired"
    assert tree(native_db.collection("users").document(uid)) == before
