"""Memory import against the native Firestore SDK: the picked memories and the
emptied note commit together or not at all, and Undo brings the note back
only over an empty one (agent_memory.apply/undo with clear_note)."""
import pytest

from app.services import agent_memory, user_memory
from native_support import native_db, race, tree  # noqa: F401  (fixture)


def imported(*texts):
    return [{"op": "add", "id": "", "text": text, "group": "role", "origin": "import"} for text in texts]


def owner_with_note(db, note="Lives in Hamburg.\nWorks night shifts."):
    uid = db.owner()
    user_memory.FirestoreUserMemoryRepository(db).save(uid, {**user_memory.empty_profile(), "notes": note})
    return uid, agent_memory.FirestoreAgentMemoryRepository(db)


def test_native_import_with_the_note_and_a_manual_note_save_have_one_winner(native_db):
    uid, repo = owner_with_note(native_db)

    def import_note():
        try:
            return repo.apply(uid, imported("Lives in Hamburg.", "Works night shifts."), origin="user",
                              expected_revision=0, source="import", clear_note=True, expected_profile_revision=1)
        except agent_memory.AgentMemoryError as exc:
            assert exc.code == "revision_conflict"

    def save_note():
        try:
            return user_memory.FirestoreUserMemoryRepository(native_db).save_with_revision(
                uid, {**user_memory.empty_profile(), "notes": "Written meanwhile."}, expected_revision=1)
        except user_memory.MemoryRevisionConflict:
            return None

    import_result, saved = race(import_note, save_note)
    assert (import_result is None) != (saved is None)
    profile = repo.profile_ref(uid).get().to_dict()
    entries = repo.entries_ref(uid).get()
    assert profile["revision"] == 2
    if import_result:
        assert profile["notes"] == "" and import_result["note_cleared"] is True
        log = entries.to_dict()["changes"]
        assert len(entries.to_dict()["items"]) == 2 and log[-1]["note_before"].startswith("Lives in Hamburg.")
    else:
        assert profile["notes"] == "Written meanwhile." and not entries.exists


def test_native_undo_restores_the_note_and_refuses_over_a_newer_one(native_db):
    uid, repo = owner_with_note(native_db, note="The old note.")
    change = repo.apply(uid, imported("Tea."), origin="user", expected_revision=0, source="import",
                        clear_note=True, expected_profile_revision=1)
    profiles = user_memory.FirestoreUserMemoryRepository(native_db)
    profiles.save(uid, {**user_memory.empty_profile(), "notes": "A new note."}, expected_revision=2)
    user = native_db.collection("users").document(uid)
    before = tree(user)
    with pytest.raises(agent_memory.AgentMemoryError) as caught:
        repo.undo(uid, change["change_id"])
    assert caught.value.code == "undo_conflict" and tree(user) == before

    profiles.save(uid, {**user_memory.empty_profile(), "notes": ""}, expected_revision=3)
    assert repo.undo(uid, change["change_id"])["status"] == "undone"
    profile = repo.profile_ref(uid).get().to_dict()
    assert (profile["notes"], profile["revision"]) == ("The old note.", 5)
    stored = repo.entries_ref(uid).get().to_dict()
    assert stored["items"] == [] and "note_before" not in stored["changes"][-1]
    assert repo.list_changes(uid)[0]["note_cleared"] is True


def test_native_import_keeps_where_it_came_from_through_delete_and_undo(native_db):
    uid, repo = owner_with_note(native_db, note="")
    changes = [{**change, "imported_from": "claude_code"} for change in imported("When coding: plan first.")]
    repo.apply(uid, changes, origin="user", expected_revision=0, source="import")
    stored = repo.entries_ref(uid).get().to_dict()
    item_id = stored["items"][0]["id"]
    assert stored["items"][0]["imported_from"] == "claude_code"
    assert repo.list_changes(uid)[0]["imported_from"] == "claude_code"
    deleted = repo.apply(uid, [{"op": "delete", "id": item_id}], origin="user", expected_revision=1)
    assert repo.undo(uid, deleted["change_id"])["status"] == "undone"
    items, _ = repo.get(uid)
    assert [(item["id"], item.get("imported_from")) for item in items] == [(item_id, "claude_code")]
