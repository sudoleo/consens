"""Memory as one list under four headings: the group of a saved memory, the
move of the short profile fields into the list, the grouped prompt and the
change history (agent_memory.py, user_memory.py, routers/users.py)."""
from datetime import datetime, timedelta, timezone

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api.routers import users as users_router
from app.core.rate_limit import limiter
from app.services import agent_memory, persistence_guard, user_memory
from app.services.agent_memory import FirestoreAgentMemoryRepository, MemorySnapshot
from adapter_test_support import http_adapter, login  # noqa: F401  (fixture)
from test_agent_runs import UID, store  # noqa: F401  (fixture)

AUTH = {"Authorization": "Bearer verified"}
NOW = datetime.now(timezone.utc).replace(microsecond=0)


def set_profile(db, **fields):
    db.collection("users").document(UID).collection("memory").document("profile").set(
        {**user_memory.empty_profile(), **fields})


def repo(store):
    return FirestoreAgentMemoryRepository(store.db)


def add(text, group=None, **extra):
    return {"op": "add", "id": "", "text": text, **({"group": group} if group else {}), **extra}


@pytest.fixture
def api(monkeypatch, store):
    limiter.reset()
    monkeypatch.setattr(users_router, "agent_memory_repository", FirestoreAgentMemoryRepository(store.db))
    monkeypatch.setattr(users_router, "user_memory_repository", user_memory.FirestoreUserMemoryRepository(store.db))
    monkeypatch.setattr(users_router, "verify_user_token", lambda token, **kw: UID)
    monkeypatch.setattr(users_router, "get_user_tier", lambda uid: "free")
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(users_router.router)
    return TestClient(app)


def post(api, revision, *changes):
    return api.post("/api/my/memory/items", headers=AUTH, json={"changes": list(changes),
                                                                 "expected_revision": revision})


def listed(body):
    return [(item["text"], item["group"], item["origin"]) for item in body["items"]]


# --- Groups ------------------------------------------------------------------

def test_a_memory_gets_a_group_moves_without_its_text_and_can_lose_it_again(api):
    added = post(api, 0, {"op": "add", "text": "Prefers tea.", "group": "style"},
                 {"op": "add", "text": "Lives in Hamburg."})
    assert added.status_code == 200 and listed(added.json()) == [
        ("Prefers tea.", "style", "user"), ("Lives in Hamburg.", None, "user")]
    assert added.json()["groups"] == ["role", "focus", "style", "constraints"]
    tea, hamburg = (item for item in added.json()["items"])
    moved = post(api, 1, {"op": "update", "id": hamburg["id"], "group": "role"})
    assert listed(moved.json())[1] == ("Lives in Hamburg.", "role", "user")
    # Moving is not editing: the date of the memory stays.
    assert moved.json()["items"][1]["updated_at"] == hamburg["updated_at"]
    # Without "group" an edit keeps the group; null takes it away.
    edited = post(api, 2, {"op": "update", "id": tea["id"], "text": "Prefers green tea."})
    assert listed(edited.json())[0] == ("Prefers green tea.", "style", "user")
    cleared = post(api, 3, {"op": "update", "id": tea["id"], "group": None})
    assert listed(cleared.json())[0] == ("Prefers green tea.", None, "user")
    # Neither text nor group: nothing to update.
    empty = post(api, 4, {"op": "update", "id": tea["id"]})
    assert empty.status_code == 422 and empty.json()["detail"]["error_code"] == "empty_text"


def test_an_unknown_group_is_refused_and_nothing_is_saved(api):
    refused = post(api, 0, {"op": "add", "text": "Tea.", "group": "hobbies"})
    assert refused.status_code == 422 and refused.json()["detail"] == {
        "error_code": "invalid_group", "message": "Unknown group. Use role, focus, style or constraints."}
    assert post(api, 0, {"op": "add", "text": "Tea.", "group": 3}).status_code == 422
    assert api.get("/api/my/memory", headers=AUTH).json()["items"] == []


def test_imported_memories_are_marked_and_a_client_never_writes_as_agent(api):
    body = post(api, 0, {"op": "add", "text": "Runs marathons.", "origin": "import", "group": "focus"},
                {"op": "add", "text": "Speaks Danish.", "origin": "agent"}).json()
    assert listed(body) == [("Runs marathons.", "focus", "import"), ("Speaks Danish.", None, "user")]
    changes = api.get("/api/my/memory/changes", headers=AUTH).json()["changes"]
    assert changes[0]["source"] == "import"
    # Editing an imported memory makes it the user's own words.
    item = body["items"][0]
    edited = post(api, 1, {"op": "update", "id": item["id"], "text": "Runs marathons, the next in May."})
    assert listed(edited.json())[0] == ("Runs marathons, the next in May.", "focus", "user")


def test_saving_a_memory_again_with_a_group_sorts_the_one_saved_without(store):
    memory = repo(store)
    memory.apply(UID, [add("Prefers short answers."), add("Lives in Hamburg.", "focus")], origin="user")
    result = memory.apply(UID, [add("prefers  SHORT answers.", "style"), add("Lives in Hamburg.", "role")],
                          origin="user")
    assert [entry["op"] for entry in result["changes"]] == ["update", "noop"]
    assert [(item["text"], item["group"]) for item in memory.get(UID)[0]] == [
        ("Prefers short answers.", "style"), ("Lives in Hamburg.", "focus")]


def test_undo_takes_back_what_the_change_did_and_only_that(store):
    memory = repo(store)
    memory.apply(UID, [add("Prefers tea.", "style")], origin="user")
    item = memory.get(UID)[0][0]
    edit = memory.apply(UID, [{"op": "update", "id": item["id"], "text": "Prefers green tea."}], origin="user")
    move = memory.apply(UID, [{"op": "update", "id": item["id"], "text": "", "group": "constraints"}],
                        origin="user")
    # The move after the edit does not block undoing the edit, nor the other way round.
    memory.undo(UID, edit["change_id"])
    assert [(i["text"], i["group"]) for i in memory.get(UID)[0]] == [("Prefers tea.", "constraints")]
    memory.undo(UID, move["change_id"])
    assert [(i["text"], i["group"]) for i in memory.get(UID)[0]] == [("Prefers tea.", "style")]


def test_memories_saved_before_groups_read_as_without_a_group(store):
    repo(store).entries_ref(UID).set({"revision": 1, "changes": [], "items": [
        {"id": "m000001", "text": "Old memory.", "origin": "agent", "created_at": NOW, "updated_at": NOW},
        {"id": "m000002", "text": "Odd group.", "origin": "user", "group": "hobbies", "created_at": NOW}]})
    assert [item["group"] for item in repo(store).get(UID)[0]] == [None, None]


# --- The short fields move into the list -------------------------------------

def test_opening_settings_moves_each_line_of_a_field_into_its_group_once(api, store):
    set_profile(store.db, role="Nurse in Hamburg\nWorks night shifts", style="Answer in German.",
                notes="A long note stays where it is.", auto_memory=True, revision=3)
    body = api.get("/api/my/memory", headers=AUTH).json()
    assert listed(body) == [("Nurse in Hamburg", "role", "user"), ("Works night shifts", "role", "user"),
                            ("Answer in German.", "style", "user")]
    assert {name: body["memory"][name] for name in agent_memory.GROUPS} == dict.fromkeys(agent_memory.GROUPS, "")
    assert body["memory"]["notes"] == "A long note stays where it is." and body["memory"]["auto_memory"] is True
    # Both documents moved on: a form or list loaded before cannot write over the move.
    assert body["revision"] == 4 and body["items_revision"] == 1
    # Everything the browser read before is still there.
    assert {"status", "memory", "revision", "items", "items_revision", "last_review", "limits"} <= set(body)
    again = api.get("/api/my/memory", headers=AUTH).json()
    assert (again["revision"], again["items_revision"], len(again["items"])) == (4, 1, 3)

    history = api.get("/api/my/memory/changes", headers=AUTH).json()["changes"]
    assert len(history) == 1 and history[0]["source"] == "migration"
    assert history[0]["undone"] is False and history[0]["undoable"] is False
    assert [(op["op"], op["before"], op["after"]) for op in history[0]["ops"]] == [
        ("add", None, {"text": "Nurse in Hamburg", "group": "role"}),
        ("add", None, {"text": "Works night shifts", "group": "role"}),
        ("add", None, {"text": "Answer in German.", "group": "style"})]
    refused = api.post(f"/api/my/memory/changes/{history[0]['id']}/undo", headers=AUTH)
    assert refused.status_code == 409 and refused.json()["detail"]["error_code"] == "not_undoable"
    assert len(api.get("/api/my/memory", headers=AUTH).json()["items"]) == 3


def test_an_older_browser_still_saves_the_fields_and_they_move_on_the_next_read(api, store):
    set_profile(store.db, role="Nurse in Hamburg", revision=3)
    api.get("/api/my/memory", headers=AUTH)
    # The form it loaded before the move is refused, as any stale form.
    stale = api.put("/api/my/memory", headers=AUTH, json={"role": "Nurse", "expected_revision": 3})
    assert stale.status_code == 409
    saved = api.put("/api/my/memory", headers=AUTH, json={
        "role": "Nurse in Hamburg\nLives in Altona", "notes": "Note.", "expected_revision": 4})
    assert saved.status_code == 200 and saved.json()["memory"]["role"] == "Nurse in Hamburg\nLives in Altona"
    body = api.get("/api/my/memory", headers=AUTH).json()
    # A line that is a memory already is not added twice.
    assert listed(body) == [("Nurse in Hamburg", "role", "user"), ("Lives in Altona", "role", "user")]
    assert body["memory"]["role"] == "" and body["memory"]["notes"] == "Note."


def test_a_line_that_cannot_be_a_memory_or_finds_no_room_stays_in_its_field(api, store, monkeypatch):
    monkeypatch.setattr(agent_memory, "MAX_ITEMS", 3)
    repo(store).apply(UID, [add("Prefers tea.")], origin="user")
    set_profile(store.db, role="Password: hunter22\nNurse", focus="Marathon in May\nPhD plans",
                constraints="No emojis")
    body = api.get("/api/my/memory", headers=AUTH).json()
    assert [text for text, _, _ in listed(body)] == ["Prefers tea.", "Nurse", "Marathon in May"]
    assert (body["memory"]["role"], body["memory"]["focus"], body["memory"]["constraints"]) == (
        "Password: hunter22", "PhD plans", "No emojis")
    # Nothing more to move: the next read writes nothing.
    revisions = (body["revision"], body["items_revision"])
    again = api.get("/api/my/memory", headers=AUTH).json()
    assert (again["revision"], again["items_revision"]) == revisions
    # What stayed in a field still reaches the prompt.
    snapshot = repo(store).snapshot(UID)
    prompt = user_memory.render_profile(snapshot.profile, items=snapshot.items)
    assert "PhD plans" in prompt and "No emojis" in prompt and "- Nurse" in prompt


def test_a_line_saved_already_takes_the_fields_group_when_it_has_none(api, store):
    repo(store).apply(UID, [add("Prefers short answers."), add("Lives in Hamburg.", "focus")], origin="user")
    set_profile(store.db, style="prefers  SHORT answers.", role="Lives in Hamburg.")
    body = api.get("/api/my/memory", headers=AUTH).json()
    assert listed(body) == [("Prefers short answers.", "style", "user"), ("Lives in Hamburg.", "focus", "user")]
    assert body["memory"]["style"] == "" and body["memory"]["role"] == ""


def test_the_move_is_fenced_by_the_account_tombstone_and_settings_still_answer(api, store, monkeypatch):
    set_profile(store.db, role="Nurse")

    def fence(**kwargs):
        raise persistence_guard.AccountDeletionInProgress("gone")

    monkeypatch.setattr(persistence_guard, "ensure_account_write_allowed", fence)
    body = api.get("/api/my/memory", headers=AUTH)
    assert body.status_code == 200 and body.json()["memory"]["role"] == "Nurse" and body.json()["items"] == []


def test_a_failed_move_leaves_the_fields_and_the_next_read_tries_again(api, store, monkeypatch):
    set_profile(store.db, role="Nurse")
    memory = users_router.agent_memory_repository
    original = memory.migrate_profile

    def timeout(uid):
        raise RuntimeError("timeout")

    monkeypatch.setattr(memory, "migrate_profile", timeout)
    assert api.get("/api/my/memory", headers=AUTH).json()["memory"]["role"] == "Nurse"
    monkeypatch.setattr(memory, "migrate_profile", original)
    assert listed(api.get("/api/my/memory", headers=AUTH).json()) == [("Nurse", "role", "user")]


# --- The prompt ----------------------------------------------------------------

def item(text, group=None, *, origin="agent", day=0):
    stamp = datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(days=day)
    return {"id": f"m{day:06x}", "text": text, "group": group, "origin": origin,
            "created_at": stamp, "updated_at": stamp}


def items_block(text):
    return text.split(user_memory.ITEMS_HEADING + "\n", 1)[1].split("\nUse it to shape", 1)[0]


def test_the_prompt_lists_memories_under_the_four_headings_and_the_others_last():
    items = [item("Uses Python.", "focus", day=3), item("Old fact.", day=1), item("Nurse.", "role", day=2)]
    block = items_block(user_memory.render_profile({"enabled": True}, items=items))
    assert block.split("\n") == ["Who they are:", "- Nurse.", "What they work on:", "- Uses Python.",
                                 "Other:", "- Old fact."]
    # Without any group a plain list, newest first.
    plain = items_block(user_memory.render_profile({"enabled": True}, items=[item("A."), item("B.", day=1)]))
    assert plain.split("\n") == ["- B.", "- A."]


def note_of(text):
    return text.split("maintains manually):\n", 1)[1].split("\n", 1)[0]


# The heading the saved memories had in the prompt before the fields moved
# into the list; what a just-moved account must not lose is measured against it.
LIST_HEADING_BEFORE_THE_MOVE = ("SAVED MEMORIES (individual facts and preferences kept in the user's memory, "
                                "newest first; newer than the note above):")


@pytest.mark.parametrize("notes_limit", [user_memory.MAX_NOTES_CHARS, 4_000])
def test_a_just_moved_account_loses_nothing_from_the_prompt(monkeypatch, notes_limit):
    fields = {"role": "Nurse in Hamburg, night shifts on the ICU " + "r" * 80 + "\nMother of two " + "q" * 100,
              "focus": "f" * 120 + "\n" + "g" * 120, "style": "s" * 240,
              "constraints": "c" * 100 + "\nNo emojis " + "e" * 120}
    profile = {"enabled": True, **fields, "notes": "N" * notes_limit}
    older = [item(f"Agent memory {index:02d} " + "x" * 120, day=index) for index in range(40)]
    with monkeypatch.context() as patch:
        patch.setattr(user_memory, "ITEMS_HEADING", LIST_HEADING_BEFORE_THE_MOVE)
        before = user_memory.render_profile(profile, items=older, max_notes_chars=notes_limit)
    _, _, remaining, moved = agent_memory.plan_profile_migration(profile, older, NOW)
    after = user_memory.render_profile({**profile, **remaining}, items=moved, max_notes_chars=notes_limit)
    assert all(not remaining[name] for name in agent_memory.GROUPS)
    for text in fields.values():
        for line in user_memory._clean_field(text).split("\n"):
            assert f"- {line}\n" in after
    shown = [memory["text"] for memory in older if memory["text"] in before]
    assert len(shown) > 10 and all(text in after for text in shown)
    assert len(note_of(after)) >= len(note_of(before)) > 0
    # Within the documented cap.
    body = after.split("\n", 1)[1].rsplit("\nUse it to shape", 1)[0]
    assert len(body) <= notes_limit + user_memory.MAX_PROFILE_CHARS - user_memory.MAX_NOTES_CHARS


def test_moved_fields_keep_their_place_when_newer_memories_fill_the_list():
    moved = [item("Nurse in Hamburg.", "role", origin="user", day=0),
             item("Answers in German.", "style", origin="user", day=1),
             item("Imported: runs marathons.", "focus", origin="import", day=2)]
    newer = [item(f"Newer agent memory {index:02d} " + "x" * 260, "focus", day=10 + index) for index in range(30)]
    text = user_memory.render_profile({"enabled": True, "notes": "n" * 12_000}, items=moved + newer)
    for memory in moved:
        assert f"- {memory['text']}" in text
    # The newest of the others still come first, as many as fit in their room.
    assert "Newer agent memory 29" in text and "Newer agent memory 00" not in text
    body = text.split("\n", 1)[1].rsplit("\nUse it to shape", 1)[0]
    assert len(body) <= user_memory.MAX_PROFILE_CHARS


def test_the_agent_sees_ids_dates_and_the_group_key_under_each_heading():
    items = (item("Old fact.", day=1), item("Nurse.", "role", origin="user", day=2))
    block = agent_memory.render_memory_block(MemorySnapshot(available=True, enabled=True, items=items))
    assert ("Who they are (role):\n- m000002 (2026-01-03): Nurse.\n"
            "Other (no group yet):\n- m000001 (2026-01-02): Old fact.") in block
    plain = agent_memory.render_memory_block(MemorySnapshot(available=True, enabled=True, items=items),
                                             with_ids=False)
    assert "Who they are (role):\n- Nurse." in plain and "m000002" not in plain


# --- History -------------------------------------------------------------------

def test_the_history_shows_who_changed_what_and_whether_undo_still_works(api, store):
    set_profile(store.db, auto_memory=True)
    tea = post(api, 0, {"op": "add", "text": "Prefers tea.", "group": "style"}).json()["items"][0]
    post(api, 1, {"op": "add", "text": "Runs marathons.", "origin": "import"})
    post(api, 2, {"op": "update", "id": tea["id"], "group": "constraints"})
    repo(store).apply(UID, [add("Lives in Hannover.", "role")], origin="agent", chat_id="chat-1", turn_id="t1")
    repo(store).apply(UID, [add("Plans a PhD.")], origin="agent", source="review")
    post(api, 5, {"op": "update", "id": tea["id"], "text": "Prefers green tea."})

    history = api.get("/api/my/memory/changes", headers=AUTH).json()["changes"]
    assert [change["source"] for change in history] == ["user", "review", "agent", "user", "import", "user"]
    assert history[2]["chat_id"] == "chat-1" and "chat_id" not in history[1]
    assert set(history[0]) == {"id", "at", "source", "undone", "undoable", "ops"}
    # Adding tea cannot be undone any more: its text changed since. The move can.
    assert [change["undoable"] for change in history] == [True, True, True, True, True, False]
    assert history[3]["ops"] == [{"op": "update", "item_id": tea["id"],
                                  "before": {"text": "Prefers tea.", "group": "style"},
                                  "after": {"text": "Prefers tea.", "group": "constraints"}}]
    assert history[0]["ops"][0]["after"] == {"text": "Prefers green tea.", "group": "constraints"}

    api.post(f"/api/my/memory/changes/{history[4]['id']}/undo", headers=AUTH)
    after = api.get("/api/my/memory/changes", headers=AUTH).json()["changes"]
    assert (after[4]["undone"], after[4]["undoable"]) == (True, False)


def test_the_history_keeps_thirty_days(store):
    repo(store).entries_ref(UID).set({"revision": 2, "items": [], "changes": [
        {"id": "a" * 16, "at": NOW - timedelta(days=31), "origin": "user", "ops": [], "undone_at": None},
        {"id": "b" * 16, "at": NOW - timedelta(days=1), "origin": "user", "ops": [], "undone_at": None}]})
    assert [change["id"] for change in repo(store).list_changes(UID)] == ["b" * 16]


def test_the_history_is_private_and_needs_an_account(http_adapter, monkeypatch):
    h = http_adapter
    monkeypatch.setattr(users_router, "agent_memory_repository", FirestoreAgentMemoryRepository(h.db))
    assert h.client.get("/api/my/memory/changes").status_code == 401
    response = h.client.get("/api/my/memory/changes", headers=login("owner"))
    assert response.status_code == 200 and response.json() == {"changes": []}
    assert response.headers["cache-control"] == "private, no-store"


def test_a_long_history_stays_well_inside_one_document(store, monkeypatch):
    monkeypatch.setattr(agent_memory, "CHANGE_LOG_BYTES", 5_000)
    memory = repo(store)
    for index in range(12):
        memory.apply(UID, [add(f"Memory {index:02d} " + "x" * 250)], origin="user")
    log = memory.entries_ref(UID).get().to_dict()["changes"]
    assert 1 < len(log) < 12 and "Memory 11" in str(log[-1]["ops"])
