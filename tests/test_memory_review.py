"""The daily memory review (app/services/memory_review.py)."""
from datetime import datetime, timedelta, timezone
import json
import threading

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api.routers import users as users_router
from app.core.rate_limit import limiter
from app.services import agent_memory, memory_review, user_memory
from app.services.agent_memory import FirestoreAgentMemoryRepository
from app.services.chat_store import ChatStore
from test_chat_history import FakeChatDatabase

UID = "review-user"
# Real time: the Undo log keeps 30 days counted from now (agent_memory._clean_changes).
NOW = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
AUTH = {"Authorization": "Bearer verified"}


class Database(FakeChatDatabase):
    def __init__(self):
        super().__init__()
        self.lock = threading.Lock()

    def run_transaction(self, operation):
        with self.lock:
            return super().run_transaction(operation)


@pytest.fixture
def db():
    return Database()


def set_profile(db, **fields):
    db.collection("users").document(UID).collection("memory").document("profile").set(
        {**user_memory.empty_profile(), **fields})


def add_items(db, *texts):
    items = [{"id": f"m00000{index}", "text": text, "origin": "agent",
              "created_at": NOW - timedelta(days=30), "updated_at": NOW - timedelta(days=30)}
             for index, text in enumerate(texts)]
    FirestoreAgentMemoryRepository(db).entries_ref(UID).set({"items": items, "revision": 1, "changes": []})
    return items


def chat(db, chat_id, *, updated=NOW - timedelta(hours=5), **fields):
    db.collection("users").document(UID).collection("chats").document(chat_id).set(
        {"status": "active", "execution_mode": "agent", "title": f"Chat {chat_id}", "updated_at": updated, **fields})


def turn(db, chat_id, turn_id, question, *, at, answer="Here you go.", status="completed", auto=True, **settings):
    # agent_settings.memory as MemorySnapshot.settings() saves it: auto is
    # whether the agent could update the memory when the message was sent.
    (db.collection("users").document(UID).collection("chats").document(chat_id)
     .collection("turns").document(turn_id).set({
         "question": question, "assistant_response": answer, "status": status, "created_at": at,
         "agent_settings": {"memory": {"used": True, "auto": auto, "hint": False}, **settings}}))


def queued(db):
    snapshot = db.collection(memory_review.COLLECTION).document(UID).get()
    return snapshot.to_dict() if snapshot.exists else None


def review(db, replies, *, clock=lambda: NOW):
    prompts = []

    def query(model, keys, *, system, prompt, max_tokens, json_schema, effort):
        prompts.append(prompt)
        assert model == memory_review.MODEL == "openai/gpt-6.1-terra"
        assert json_schema == memory_review.SCHEMA and max_tokens == memory_review.MAX_TOKENS
        assert effort == memory_review.EFFORT == "medium"
        return json.dumps(replies.pop(0)) if replies else '{"changes": []}'

    service = memory_review.MemoryReview(db, store=ChatStore(db), clock=clock, query_fn=query,
                                         api_keys={"openrouter": "key"})
    return service, prompts


@pytest.fixture(autouse=True)
def openrouter_key(monkeypatch):
    from app.services.llm import credentials
    monkeypatch.setattr(credentials, "openrouter_api_key", lambda keys: "key")


# --- Due accounts -------------------------------------------------------------

def test_a_message_marks_the_account_and_the_review_waits_for_quiet(db):
    memory_review.mark_due(db, UID, now=NOW)
    service, _ = review(db, [])
    assert service.due(NOW) == []
    assert service.due(NOW + memory_review.IDLE) == [UID]
    stored = db.collection(memory_review.COLLECTION).document(UID).get().to_dict()
    # Times only: nothing of the chats or the memory.
    assert set(stored) == {"last_turn_at", "review_after"}


def test_a_failed_mark_never_fails_the_message():
    class Broken:
        def collection(self, name):
            raise RuntimeError("firestore down")

    memory_review.mark_due(Broken(), UID, now=NOW)


# --- One review ---------------------------------------------------------------

def test_the_review_reads_the_days_chats_and_saves_one_change_with_undo(db):
    set_profile(db, auto_memory=True, role="Builds consens.io")
    add_items(db, "Plans a marathon training camp in October 2026.", "Prefers short answers.")
    memory_review.mark_due(db, UID, now=NOW - memory_review.IDLE)
    chat(db, "c1")
    turn(db, "c1", "t1", "Ich möchte neben der Arbeit promovieren, KI und Wirtschaft. Komme aus Hannover.",
         at=NOW - timedelta(hours=9), answer="Gute Idee. Soll ich dir nächstes Mal Lehrstühle raussuchen?")
    turn(db, "c1", "t2", "ja gerne" + agent_memory.QUOTE_TYPED_MARKER + "Soll ich dir Lehrstühle raussuchen?”",
         at=NOW - timedelta(hours=8))
    turn(db, "c1", "t3", "still running", at=NOW - timedelta(hours=7), status="pending")
    turn(db, "c1", "t4", "Watch task: check the weather", at=NOW - timedelta(hours=6), watch_run={"id": "w"})
    turn(db, "c1", "t0", "a question from last month", at=NOW - timedelta(days=30))
    chat(db, "google", google_data=True)
    turn(db, "google", "g1", "What is in my inbox from my doctor?", at=NOW - timedelta(hours=8))
    chat(db, "temp", temporary=True)
    turn(db, "temp", "x1", "Something private", at=NOW - timedelta(hours=8))
    chat(db, "gone", status="deleting")
    turn(db, "gone", "d1", "Deleted chat question", at=NOW - timedelta(hours=8))
    chat(db, "compare", execution_mode="consensus")
    turn(db, "compare", "k1", "A Compare question", at=NOW - timedelta(hours=8))
    # Sent before the user let the agent update the memory.
    turn(db, "c1", "t5", "Said while it was off", at=NOW - timedelta(hours=10), auto=False)

    service, prompts = review(db, [{"observations": ["OBSERVED: plans a PhD next to work, from Hannover"],
                                    "changes": [
        {"op": "add", "id": "", "text": "Will neben der Arbeit in KI/Wirtschaft promovieren; kommt aus Hannover."},
        {"op": "delete", "id": "m000000", "text": ""},
        {"op": "delete", "id": "m999999", "text": ""},
    ]}])
    assert service.run() == {"reviewed": 0, "changed": 1, "skipped": 0, "failed": 0, "retry": 0}

    prompt = prompts[0]
    assert "promovieren" in prompt and "Hannover" in prompt and "Lehrstühle" in prompt
    # The user's words, not the answer passage they quoted, and the end of each answer.
    assert ("User: ja gerne\n(The user quoted the assistant's earlier answer: “Soll ich dir Lehrstühle"
            in prompt)
    assert "Assistant (end of the answer): Gute Idee." in prompt
    # Tidying the saved memories is its own step, not part of the comparison.
    assert "look over the saved memories themselves" in prompt and "one change per saved memory" in prompt
    for left_out in ("still running", "Watch task", "last month", "inbox", "Something private", "Deleted chat",
                     "Compare question", "while it was off"):
        assert left_out not in prompt
    assert "m000001" in prompt and "Builds consens.io" in prompt and f"Today is {memory_review._local_day(NOW).isoformat()}." in prompt

    repository = FirestoreAgentMemoryRepository(db)
    items, revision, last = repository.get_with_review(UID)
    assert [item["text"] for item in items] == [
        "Prefers short answers.", "Will neben der Arbeit in KI/Wirtschaft promovieren; kommt aus Hannover."]
    assert all(item["origin"] == "agent" for item in items)
    assert last == {"change_id": last["change_id"], "at": NOW.isoformat(), "added": 1, "updated": 0,
                    "deleted": 1, "sorted": 0, "undone": False}

    record = queued(db)
    assert record["reviewed_at"] == NOW and record["review_after"] is None and record["lease_id"] is None
    # The message still running is read again next time: read up to its start.
    assert record["reviewed_through"] == NOW - timedelta(hours=7) and record["attempts"] == 0
    assert record["last_result"] == {"status": "applied", "added": 1, "updated": 0, "deleted": 1, "sorted": 0,
                                     "messages": 2}
    # The observations only help the model decide: kept nowhere.
    assert not any("OBSERVED" in json.dumps(data, default=str) for data in db.documents.values())

    repository.undo(UID, last["change_id"])
    items, _, last = repository.get_with_review(UID)
    assert [item["text"] for item in items] == [
        "Prefers short answers.", "Plans a marathon training camp in October 2026."]
    assert last["undone"] is True


def test_without_the_opt_in_the_review_reads_nothing_and_its_record_goes(db):
    set_profile(db, auto_memory=False)
    memory_review.mark_due(db, UID, now=NOW - memory_review.IDLE)
    chat(db, "c1")
    turn(db, "c1", "t1", "I live in Hannover.", at=NOW - timedelta(hours=5))
    service, prompts = review(db, [])
    assert service.run()["reviewed"] == 1 and prompts == []
    # The next message that may update the memory brings it back; also what
    # cleans up a mark that landed after the account's deletion.
    assert queued(db) is None


def test_turning_the_opt_in_off_and_on_again_keeps_what_was_reviewed(db):
    set_profile(db, auto_memory=True)
    memory_review.mark_due(db, UID, now=NOW - memory_review.IDLE)
    chat(db, "c1")
    turn(db, "c1", "t1", "I live in Hannover.", at=NOW - timedelta(hours=5))
    service, prompts = review(db, [])
    service.run()
    assert "Hannover" in prompts[0]
    # A message, then the opt-in goes off before its review came.
    off = NOW + timedelta(days=1)
    turn(db, "c1", "t2", "I run marathons.", at=off - timedelta(hours=4))
    chat(db, "c1", updated=off - timedelta(hours=4))
    memory_review.mark_due(db, UID, now=off - memory_review.IDLE)
    set_profile(db, auto_memory=False)
    service, prompts = review(db, [], clock=lambda: off)
    assert service.run()["reviewed"] == 1 and prompts == []
    assert queued(db)["reviewed_through"] == NOW and queued(db)["review_after"] is None
    # On again: the next review reads on from the last one, not the whole
    # LOOKBACK the user's earlier days were already reviewed in.
    on = off + timedelta(days=1)
    set_profile(db, auto_memory=True)
    turn(db, "c1", "t3", "I moved to Berlin.", at=on - timedelta(hours=4))
    chat(db, "c1", updated=on - timedelta(hours=4))
    memory_review.mark_due(db, UID, now=on - memory_review.IDLE)
    service, prompts = review(db, [], clock=lambda: on)
    service.run()
    assert "Berlin" in prompts[0] and "marathons" in prompts[0] and "Hannover" not in prompts[0]


def test_the_review_runs_at_most_once_a_day(db):
    set_profile(db, auto_memory=True)
    db.collection(memory_review.COLLECTION).document(UID).set({"reviewed_at": NOW, "reviewed_through": NOW})
    later = NOW + timedelta(hours=5)
    memory_review.mark_due(db, UID, now=later - memory_review.IDLE)
    chat(db, "c1", updated=later - timedelta(hours=4))
    turn(db, "c1", "t1", "I live in Hannover.", at=later - timedelta(hours=4))
    service, prompts = review(db, [], clock=lambda: later)
    assert service.run()["skipped"] == 1 and prompts == []
    # Reviewed five hours ago: the next one waits for its day.
    assert queued(db)["review_after"] == NOW + memory_review.INTERVAL


def test_a_message_during_the_review_keeps_its_own_due_time(db):
    set_profile(db, auto_memory=True)
    memory_review.mark_due(db, UID, now=NOW - memory_review.IDLE)
    chat(db, "c1")
    turn(db, "c1", "t1", "I live in Hannover.", at=NOW - timedelta(hours=5))
    service, _ = review(db, [])

    def query(model, keys, **kwargs):
        memory_review.mark_due(db, UID, now=NOW + timedelta(minutes=1))
        return '{"changes": []}'

    service.query_fn = query
    service.run()
    record = queued(db)
    assert record["review_after"] == NOW + timedelta(minutes=1) + memory_review.IDLE
    assert record["reviewed_at"] == NOW


def test_a_held_lease_keeps_a_second_process_out(db):
    set_profile(db, auto_memory=True)
    memory_review.mark_due(db, UID, now=NOW - memory_review.IDLE)
    db.collection(memory_review.COLLECTION).document(UID).set(
        {"lease_until": NOW + timedelta(minutes=5), "lease_id": "other"}, merge=True)
    service, prompts = review(db, [])
    assert service.run()["skipped"] == 1 and prompts == []


def test_a_failed_review_keeps_its_messages_and_comes_again_then_gives_up(db):
    set_profile(db, auto_memory=True)
    add_items(db, "Prefers short answers.")
    memory_review.mark_due(db, UID, now=NOW - memory_review.IDLE)
    chat(db, "c1")
    turn(db, "c1", "t1", "I live in Hannover.", at=NOW - timedelta(hours=5))
    clock = {"now": NOW}
    service, _ = review(db, [], clock=lambda: clock["now"])
    calls = []

    def broken(*args, **kwargs):
        calls.append(kwargs["prompt"])
        raise RuntimeError("provider down")

    service.query_fn = broken
    assert service.run()["retry"] == 1
    record = queued(db)
    assert record["last_result"]["status"] == "failed" and record["lease_id"] is None
    assert record["attempts"] == 1 and record["review_after"] == NOW + memory_review.RETRY_AFTER
    assert "reviewed_at" not in record and "reviewed_through" not in record
    assert [item["text"] for item in FirestoreAgentMemoryRepository(db).get(UID)[0]] == ["Prefers short answers."]
    # Not yet due again; then the same messages again.
    clock["now"] = NOW + timedelta(hours=1)
    assert service.run()["retry"] == 0 and len(calls) == 1
    clock["now"] = NOW + memory_review.RETRY_AFTER
    assert service.run()["retry"] == 1 and "I live in Hannover." in calls[1]
    # The third failure in a row gives the window up (no backlog).
    clock["now"] = NOW + 2 * memory_review.RETRY_AFTER
    assert service.run()["reviewed"] == 1 and len(calls) == 3
    record = queued(db)
    assert record["attempts"] == 0 and record["review_after"] is None
    assert record["reviewed_through"] == NOW + 2 * memory_review.RETRY_AFTER


def test_a_reply_cut_off_mid_json_is_a_failure_not_a_quiet_day(db):
    set_profile(db, auto_memory=True)
    memory_review.mark_due(db, UID, now=NOW - memory_review.IDLE)
    chat(db, "c1")
    turn(db, "c1", "t1", "I live in Hannover.", at=NOW - timedelta(hours=5))
    service, _ = review(db, [])
    service.query_fn = lambda *args, **kwargs: '{"changes": [{"op": "add", "id": "", "text": "Lives in Hann'
    assert service.run()["retry"] == 1
    assert queued(db)["last_result"] == {"status": "unreadable", "added": 0, "updated": 0, "deleted": 0,
                                         "sorted": 0, "messages": 1}


def test_the_users_own_edit_during_the_call_wins_and_the_review_comes_again(db):
    set_profile(db, auto_memory=True)
    items = add_items(db, "Lives in Hanover.")
    memory_review.mark_due(db, UID, now=NOW - memory_review.IDLE)
    chat(db, "c1")
    turn(db, "c1", "t1", "I moved to Berlin.", at=NOW - timedelta(hours=5))
    service, _ = review(db, [])
    repository = FirestoreAgentMemoryRepository(db)

    def query(*args, **kwargs):
        repository.apply(UID, [{"op": "update", "id": items[0]["id"], "text": "Lives in Berlin since November."}],
                         origin="user")
        return json.dumps({"changes": [{"op": "update", "id": items[0]["id"], "text": "Lives in Berlin."}]})

    service.query_fn = query
    assert service.run()["retry"] == 1
    assert [item["text"] for item in repository.get(UID)[0]] == ["Lives in Berlin since November."]
    assert queued(db)["last_result"]["status"] == "revision_conflict"


def test_a_message_still_running_at_the_review_is_read_the_next_time(db):
    set_profile(db, auto_memory=True)
    memory_review.mark_due(db, UID, now=NOW - memory_review.IDLE)
    chat(db, "c1")
    turn(db, "c1", "t1", "I live in Hannover.", at=NOW - timedelta(hours=5))
    turn(db, "c1", "t2", "I run marathons.", at=NOW - timedelta(hours=4), status="pending")
    service, prompts = review(db, [])
    service.run()
    assert "marathons" not in prompts[0] and queued(db)["reviewed_through"] == NOW - timedelta(hours=4)
    later = NOW + memory_review.INTERVAL + timedelta(hours=1)
    turn(db, "c1", "t2", "I run marathons.", at=NOW - timedelta(hours=4))
    chat(db, "c1", updated=NOW - timedelta(hours=3))
    memory_review.mark_due(db, UID, now=later - memory_review.IDLE)
    service, prompts = review(db, [], clock=lambda: later)
    service.run()
    assert "marathons" in prompts[0] and "Hannover" not in prompts[0]


def test_a_message_pending_for_a_day_died_and_holds_no_review_back(db):
    """A run that ended without its end (a crash before the drain) leaves its
    turn pending until the chat's next message retires it."""
    set_profile(db, auto_memory=True)
    memory_review.mark_due(db, UID, now=NOW - memory_review.IDLE)
    chat(db, "c1")
    turn(db, "c1", "t0", "Started and never finished.", at=NOW - timedelta(days=2), status="pending")
    turn(db, "c1", "t1", "I live in Hannover.", at=NOW - timedelta(hours=5))
    service, prompts = review(db, [])
    service.run()
    assert "Hannover" in prompts[0] and "never finished" not in prompts[0]
    assert queued(db)["reviewed_through"] == NOW


def test_a_claim_from_an_aborted_transaction_attempt_is_not_kept(db):
    """Firestore runs the transaction's function again after an aborted
    commit; another process took the lease in between."""
    memory_review.mark_due(db, UID, now=NOW - memory_review.IDLE)
    ref = db.collection(memory_review.COLLECTION).document(UID)

    class Retrying:
        def __init__(self, inner):
            self.inner = inner

        def _transaction(self, operation):
            from test_chat_history import FakeTransaction
            operation(FakeTransaction(db))  # aborted: nothing committed
            ref.set({"lease_until": NOW + timedelta(minutes=5), "lease_id": "other"}, merge=True)
            return db.run_transaction(operation)

    service, prompts = review(db, [])
    service.repository = Retrying(service.repository)
    assert service._claim(UID, NOW) is None and queued(db)["lease_id"] == "other"


def test_dates_are_the_users_day_in_the_reference_timezone(db, monkeypatch):
    """The agent dates a message in the reference timezone when the browser
    names none: "tomorrow" sent at 00:10 in Berlin means the day after the
    Berlin date, which UTC still calls the day before."""
    from app.services import prompt_config
    monkeypatch.setattr(prompt_config, "get_config", lambda: {"reference_timezone": "Europe/Berlin"})
    day = (NOW - timedelta(days=1)).date()
    late = datetime(day.year, day.month, day.day, 23, 30, tzinfo=timezone.utc)
    berlin_day = (day + timedelta(days=1)).isoformat()
    set_profile(db, auto_memory=True)
    memory_review.mark_due(db, UID, now=late - memory_review.IDLE)
    chat(db, "c1", updated=late - timedelta(minutes=20))
    turn(db, "c1", "t1", "Ich habe morgen Prüfung.", at=late - timedelta(minutes=20))
    service, prompts = review(db, [], clock=lambda: late)
    service.run()
    assert f"[{berlin_day}] User: Ich habe morgen Prüfung." in prompts[0]
    assert f"Today is {berlin_day}." in prompts[0]


def test_never_further_back_than_the_lookback_and_the_newest_messages_first(db, monkeypatch):
    set_profile(db, auto_memory=True)
    chat(db, "c1")
    turn(db, "c1", "old", "a question from three weeks ago", at=NOW - timedelta(days=21))
    for hour in range(6):
        turn(db, "c1", f"t{hour}", f"question {hour} " + "x" * 300, at=NOW - timedelta(hours=10 - hour))
    monkeypatch.setattr(memory_review, "CHATS_CHARS", 1_200)
    chats, _ = memory_review.collect_chats(ChatStore(db), UID, NOW - memory_review.LOOKBACK, NOW)
    questions = [turn["question"][:10] for turn in chats[0]["turns"]]
    assert questions == ["question 3", "question 4", "question 5"]


# --- The reply ----------------------------------------------------------------

def test_unusable_changes_are_dropped_and_a_full_memory_makes_room_first(monkeypatch):
    monkeypatch.setattr(memory_review, "MAX_ITEMS", 2)
    items = [{"id": "m000001", "text": "A"}, {"id": "m000002", "text": "B"}]
    reply = json.dumps({"changes": [
        {"op": "add", "id": "x", "text": "New one"},
        {"op": "add", "id": "", "text": "Second new one"},
        {"op": "delete", "id": "m000001", "text": "ignored"},
        {"op": "delete", "id": "m000001", "text": ""},
        {"op": "update", "id": "m000002", "text": "B, sharper"},
        {"op": "launch", "id": "", "text": "?"},
        "not a change",
    ]})
    assert memory_review.changes(reply, items) == [
        {"op": "delete", "id": "m000001", "text": ""},
        {"op": "update", "id": "m000002", "text": "B, sharper"},
        {"op": "add", "id": "", "text": "New one", "group": None},
    ]
    assert memory_review.changes("not json", items) == []
    assert memory_review.changes('{"changes": "none"}', items) == []


@pytest.mark.parametrize("refused", [
    {"op": "update", "id": "m000001", "text": "A and B " * 100},
    {"op": "update", "id": "m000009", "text": "A and B"},
    {"op": "add", "id": "", "text": "Password: hunter22"},
    {"op": "add", "id": "", "text": "A and B " * 100},
    {"op": "update", "id": "m000002", "text": "A and B"},
])
def test_a_merge_whose_text_is_dropped_deletes_nothing(refused):
    """The deleted memory's words were to live on in the text that is gone."""
    items = [{"id": f"m00000{n}", "text": text} for n, text in enumerate("ABC", 1)]
    sharper = {"op": "update", "id": "m000003", "text": "C, sharper"}
    delete = {"op": "delete", "id": "m000002", "text": ""}
    for order in ([delete, sharper, refused], [refused, sharper, delete]) if refused["id"] != "m000002" else ([delete, sharper, refused],):
        assert memory_review.changes(json.dumps({"changes": order}), items) == [sharper]


def test_a_merge_cut_off_by_the_most_changes_deletes_nothing(monkeypatch):
    monkeypatch.setattr(memory_review, "MAX_CHANGES", 1)
    items = [{"id": "m000001", "text": "A"}, {"id": "m000002", "text": "B"}]
    reply = json.dumps({"changes": [{"op": "delete", "id": "m000002", "text": ""},
                                    {"op": "update", "id": "m000001", "text": "A and B"}]})
    assert memory_review.changes(reply, items) == []


def test_sorting_into_groups_is_no_change_and_does_not_use_up_the_reviews_changes(monkeypatch):
    monkeypatch.setattr(memory_review, "MAX_CHANGES", 1)
    items = [{"id": "m000001", "text": "A", "group": None}, {"id": "m000002", "text": "B", "group": "role"},
             {"id": "m000003", "text": "C", "group": None}]
    reply = json.dumps({"changes": [{"op": "update", "id": "m000003", "text": "C, sharper", "group": "focus"}],
                        "groups": [{"id": "m000001", "group": "style"}, {"id": "m000002", "group": "role"},
                                   {"id": "m000003", "group": "role"}, {"id": "m999999", "group": "role"},
                                   {"id": "m000001", "group": "focus"}, {"id": "m000002", "group": "hobbies"},
                                   "not a grouping"]})
    assert memory_review.changes(reply, items) == [
        {"op": "update", "id": "m000003", "text": "C, sharper", "group": "focus"},
        {"op": "update", "id": "m000001", "text": "", "group": "style"},
    ]


# --- Settings -----------------------------------------------------------------

@pytest.fixture
def items_api(monkeypatch, db):
    limiter.reset()
    monkeypatch.setattr(users_router, "agent_memory_repository", FirestoreAgentMemoryRepository(db))
    monkeypatch.setattr(users_router, "user_memory_repository", user_memory.FirestoreUserMemoryRepository(db))
    monkeypatch.setattr(users_router, "verify_user_token", lambda token, **kw: UID)
    monkeypatch.setattr(users_router, "get_user_tier", lambda uid: "free")
    app = FastAPI()
    app.state.limiter = limiter
    app.include_router(users_router.router)
    return TestClient(app)


def test_settings_name_the_latest_review_and_undo_it(items_api, db):
    assert items_api.get("/api/my/memory", headers=AUTH).json()["last_review"] is None
    set_profile(db, auto_memory=True)
    repository = FirestoreAgentMemoryRepository(db)
    repository.apply(UID, [{"op": "add", "id": "", "text": "Prefers tea."}], origin="user")
    applied = repository.apply(UID, [{"op": "add", "id": "", "text": "Lives in Hannover."},
                                     {"op": "add", "id": "", "text": "Runs marathons."}],
                               origin="agent", source=memory_review.SOURCE)
    listing = items_api.get("/api/my/memory", headers=AUTH).json()
    assert listing["last_review"]["change_id"] == applied["change_id"]
    assert listing["last_review"]["added"] == 2 and listing["last_review"]["undone"] is False
    # Counts only: the review's texts stay in the list itself.
    assert "Hannover" not in json.dumps(listing["last_review"])
    undone = items_api.post(f"/api/my/memory/changes/{applied['change_id']}/undo", headers=AUTH).json()
    assert [item["text"] for item in undone["items"]] == ["Prefers tea."]
    assert undone["last_review"]["undone"] is True


def test_the_agent_is_told_what_memory_is_for_not_what_to_leave_out():
    prompt = agent_memory.AUDIT_MEMORY_WRITE_PROMPT
    assert "personal" in prompt and "working on" in prompt and "same step as your answer" in prompt
    assert "merely ask" not in prompt and "need not mention it" in prompt
    # Apply silently, name rarely (Max).
    use = " ".join(agent_memory.AUDIT_MEMORY_USE_PROMPT.split())
    assert "apply it without saying why" in use and "never build a bridge" in use
    assert "one short clause" in use and "the question and the evidence decide" in use


def test_the_review_model_is_in_the_agent_catalog_with_its_effort():
    """A model the catalog no longer holds would fail every review quietly
    (retries, then the window is given up)."""
    from app.services.llm import agent_client
    metadata = agent_client.agent_model_metadata.snapshot().get(memory_review.MODEL)
    assert metadata, memory_review.MODEL
    assert memory_review.EFFORT in metadata["reasoning"]["supported_efforts"]
    assert metadata["top_provider"]["max_completion_tokens"] >= memory_review.MAX_TOKENS


def test_an_openrouter_model_goes_out_with_schema_and_effort(monkeypatch):
    from app.services.llm import consensus_engine
    sent = {}

    def call(provider, api_model, model_ref, api_keys, **kwargs):
        sent.update(provider=provider, api_model=api_model, model_ref=model_ref, **kwargs)
        return '{"observations": [], "changes": []}'

    monkeypatch.setattr(consensus_engine, "_call_engine_text", call)
    consensus_engine.query_openrouter_json("openai/gpt-6.1-terra", {}, system="s", prompt="p", max_tokens=10,
                                           json_schema=memory_review.SCHEMA, effort="medium")
    assert (sent["provider"], sent["api_model"], sent["model_ref"]) == ("openai", "openai/gpt-6.1-terra",
                                                                         "gpt-6.1-terra")
    assert sent["json_mode"] is True and sent["json_schema"] == memory_review.SCHEMA and sent["effort"] == "medium"
    with pytest.raises(Exception):
        consensus_engine.query_openrouter_json("terra", {}, system="s", prompt="p", max_tokens=10,
                                               json_schema={}, effort="medium")


# --- Groups ---------------------------------------------------------------------

def test_the_review_gives_its_adds_a_group_and_sorts_memories_without_one(db):
    set_profile(db, auto_memory=True)
    add_items(db, "Prefers short answers.")
    memory_review.mark_due(db, UID, now=NOW - memory_review.IDLE)
    memory_review.mark_sort_due(db, UID, now=NOW - timedelta(minutes=5))
    chat(db, "c1")
    turn(db, "c1", "t1", "Ich komme aus Hannover.", at=NOW - timedelta(hours=5))
    service, prompts = review(db, [{"observations": [], "changes": [
        {"op": "add", "id": "", "text": "Kommt aus Hannover.", "group": "role"}],
        "groups": [{"id": "m000000", "group": "style"}]}])
    assert service.due(NOW) == [UID]
    assert service.run()["changed"] == 1
    assert "Other (no group yet):\n- m000000" in prompts[0] and '"groups"' in prompts[0]
    items = FirestoreAgentMemoryRepository(db).get(UID)[0]
    assert [(item["text"], item["group"]) for item in items] == [
        ("Prefers short answers.", "style"), ("Kommt aus Hannover.", "role")]
    record = queued(db)
    assert record["last_result"] == {"status": "applied", "added": 1, "updated": 0, "deleted": 0, "sorted": 1,
                                     "messages": 1}
    # The review sorted too: no sorting of its own comes after it.
    assert record["sort_after"] is None and record["sorted_at"] == NOW


def sorter(replies, calls):
    def query(model, keys, *, system, prompt, max_tokens, json_schema, effort):
        calls.append(prompt)
        assert (model, effort) == (memory_review.SORT_MODEL, memory_review.SORT_EFFORT) == ("openai/gpt-6-luna", "low")
        assert json_schema == memory_review.SORT_SCHEMA and max_tokens == memory_review.SORT_MAX_TOKENS
        reply = replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return json.dumps(reply)
    return query


def test_memories_without_a_group_are_sorted_in_one_small_call_without_chats(db):
    set_profile(db, auto_memory=True)
    add_items(db, "Prefers short answers.", "Works as a nurse.")
    repository = FirestoreAgentMemoryRepository(db)
    repository.apply(UID, [{"op": "add", "id": "", "text": "Runs marathons.", "group": "focus"}], origin="user")
    chat(db, "c1")
    turn(db, "c1", "t1", "Ich komme aus Hannover.", at=NOW - timedelta(hours=5))
    memory_review.mark_sort_due(db, UID, now=NOW)
    calls = []
    service = memory_review.MemoryReview(db, store=ChatStore(db), clock=lambda: NOW, api_keys={"openrouter": "key"},
                                         query_fn=sorter([{"groups": [{"id": "m000000", "group": "style"},
                                                                      {"id": "m000001", "group": "role"}]}], calls))
    assert service.due(NOW) == [UID]
    assert service.run() == {"reviewed": 0, "changed": 1, "skipped": 0, "failed": 0, "retry": 0}
    # Only the memories without a group, no chats.
    assert "m000000: Prefers short answers." in calls[0] and "Runs marathons" not in calls[0]
    assert "Hannover" not in calls[0]
    assert [(item["text"], item["group"], item["origin"]) for item in repository.get(UID)[0]] == [
        ("Prefers short answers.", "style", "agent"), ("Works as a nurse.", "role", "agent"),
        ("Runs marathons.", "focus", "user")]
    record = queued(db)
    assert record["sort_after"] is None and record["sorted_at"] == NOW and record["lease_id"] is None
    assert record["last_sort"] == {"status": "applied", "sorted": 2} and "reviewed_at" not in record
    # Settings' line about the latest review names what it changed, not a sorting.
    assert repository.get_with_review(UID)[2] is None
    assert repository.list_changes(UID)[0]["source"] == "review"
    # Opened again the same day: nothing more to do until the next review.
    memory_review.mark_sort_due(db, UID, now=NOW + timedelta(hours=1))
    assert queued(db)["sort_after"] is None and service.due(NOW + timedelta(hours=1)) == []


def test_a_failed_sorting_comes_again_then_gives_up(db):
    set_profile(db, auto_memory=True)
    add_items(db, "Prefers short answers.")
    memory_review.mark_sort_due(db, UID, now=NOW)
    clock, calls = {"now": NOW}, []
    service = memory_review.MemoryReview(db, store=ChatStore(db), clock=lambda: clock["now"],
                                         api_keys={"openrouter": "key"},
                                         query_fn=sorter([RuntimeError("down")] * 3, calls))
    assert service.run()["retry"] == 1
    record = queued(db)
    assert record["sort_attempts"] == 1 and record["sort_after"] == NOW + memory_review.RETRY_AFTER
    assert record["last_sort"]["status"] == "failed"
    clock["now"] = NOW + memory_review.RETRY_AFTER
    assert service.run()["retry"] == 1
    clock["now"] = NOW + 2 * memory_review.RETRY_AFTER
    assert service.run()["reviewed"] == 1 and len(calls) == 3
    assert queued(db)["sort_after"] is None and queued(db)["sort_attempts"] == 0


def test_without_the_opt_in_nothing_is_sorted_and_no_model_reads_the_memory(db, items_api):
    set_profile(db, auto_memory=False)
    add_items(db, "Prefers short answers.")
    items_api.get("/api/my/memory", headers=AUTH)
    assert queued(db) is None
    # Switched off after Settings marked the sorting: no call, the record goes.
    memory_review.mark_sort_due(db, UID, now=NOW)
    calls = []
    service = memory_review.MemoryReview(db, store=ChatStore(db), clock=lambda: NOW, api_keys={"openrouter": "key"},
                                         query_fn=sorter([], calls))
    assert service.run()["reviewed"] == 1 and calls == [] and queued(db) is None


def test_settings_mark_memories_without_a_group_for_sorting(db, items_api):
    set_profile(db, auto_memory=True)
    FirestoreAgentMemoryRepository(db).apply(
        UID, [{"op": "add", "id": "", "text": "Runs marathons.", "group": "focus"}], origin="user")
    items_api.get("/api/my/memory", headers=AUTH)
    assert queued(db) is None
    add_items(db, "Prefers short answers.")
    items_api.get("/api/my/memory", headers=AUTH)
    assert queued(db)["sort_after"] is not None


def test_a_mock_run_sorts_deterministically():
    from app.services.llm import mock_llm
    prompt = memory_review.sort_prompt([{"id": "m000001", "text": "Note: tea"}, {"id": "m000002", "text": "B"}])
    assert json.loads(mock_llm._mock_engine_output(prompt, True)) == {"groups": [
        {"id": "m000001", "group": "focus"}, {"id": "m000002", "group": "focus"}]}


def test_the_sorting_model_is_in_the_agent_catalog_with_its_effort():
    from app.services.llm import agent_client
    metadata = agent_client.agent_model_metadata.snapshot().get(memory_review.SORT_MODEL)
    assert metadata, memory_review.SORT_MODEL
    assert memory_review.SORT_EFFORT in metadata["reasoning"]["supported_efforts"]
    assert metadata["top_provider"]["max_completion_tokens"] >= memory_review.SORT_MAX_TOKENS
