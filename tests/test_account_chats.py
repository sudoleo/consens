"""The user's earlier chats over the whole account (account_chats.py): found by
their words and by time however old they are, read as they stand now, and what
a search costs. The texts they are found by are put together in packs
(chat_text_packs.py). No model calls."""
from datetime import date, datetime, timedelta, timezone

import pytest

from app.services import account_chats, chat_store, chat_text_packs, chat_text_search
from app.services.agent_runs import AgentRunStore
from test_agent_runs import UID, store  # noqa: F401  (fixture)

NOW = datetime(2026, 6, 1, 12, tzinfo=timezone.utc)
FORECAST = "I expect the **ECB rate** to stand at 1.75 percent by the end of 2026."


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    class Now:
        def submit(self, work):
            work()
    monkeypatch.setattr(chat_text_search, "_writes", Now())
    monkeypatch.setenv("CHAT_CURSOR_SECRET", "test-chat-cursor-secret-32-bytes")
    again()
    yield
    again()


def again():
    """As after ten minutes, or in a new process."""
    chat_text_search._cache.clear()
    chat_text_search._written.clear()
    chat_text_packs._paused.clear()


def owner(store, uid=UID):
    return store.db.documents, ("users", uid)


def chat(store, number, *said, days=0, uid=UID, title=None, entry=True, **fields):
    """A chat as the store keeps it, last used ``days`` ago; not in the texts yet."""
    documents, user = owner(store, uid)
    chat_id, at = f"{number:032x}", NOW - timedelta(days=days)
    documents[(*user, "chats", chat_id)] = {
        "status": "active", "title": title or f"Chat {number}", "turn_count": len(said), "execution_mode": "agent",
        "latest_question": said[-1][0], "created_at": at, "updated_at": at, **fields}
    for position, (question, answer) in enumerate(said, 1):
        documents[(*user, "chats", chat_id, "turns", f"{position:032x}")] = {
            "position": position, "status": "completed", "question": question, "assistant_response": answer,
            "execution_mode": "agent", "created_at": at}
    if entry:
        documents[(*user, "bookmarks", f"b_{number}")] = {
            "chat_id": chat_id, "title": title or f"Chat {number}", "query": said[-1][0], "timestamp": at}
    return chat_id


def saved(store, name, question, *, days=0, uid=UID, consensus="", **answers):
    """An entry from before chats were saved: its texts stand in itself."""
    documents, user = owner(store, uid)
    documents[(*user, "bookmarks", name)] = {
        "query": question, "title": question, "timestamp": NOW - timedelta(days=days),
        "responses": {**answers, "consensus": consensus}}
    return f"saved_{name}"


def many(store, count, **options):
    return [chat(store, number, (f"Question {number}", f"Answer about topic{number}."), days=count - number, **options)
            for number in range(1, count + 1)]


def find(store, query="", uid=UID, **options):
    return account_chats.find(store.db, uid, query, **options)


def ids(found):
    return [one["chat_id"] for one in found["chats"]]


def texts_of(store, uid=UID):
    return {path[-1]: data for path, data in store.db.documents.items() if path[:-1] == ("users", uid, "chat_texts")}


def packs(store):
    return {name: data for name, data in texts_of(store).items() if data.get("pack")}


def held_words(store):
    return {part for data in packs(store).values() for part in data["turns"]} | set(texts_of(store))


def cost(store, work):
    store.db.read_log.clear()
    store.db.query_reads = 0
    result = work()
    return result, len(store.db.read_log) + store.db.query_reads


def test_a_forecast_in_the_middle_of_a_year_old_chat_is_found_and_read(store):
    many(store, 250)
    old = chat(store, 900, ("Hello", "Hi."), ("What will the ECB do?", FORECAST), ("Thanks", "You are welcome."),
               days=370, title="Rates")
    found = find(store, "ecb percent 2026")
    assert ids(found) == [old] and not found["missing"] and found["chats"][0]["whole"]
    [hit] = found["chats"]
    assert hit["started"] == NOW - timedelta(days=370) and hit["first_question"] == "Hello" and hit["messages"] == 3
    assert hit["found"]["message"] == 2 and hit["found"]["in"] == "answer" and "ECB rate" in hit["found"]["text"]
    told, [turn] = account_chats.read(store, UID, old, message=2)
    assert told["title"] == "Rates" and turn["assistant_response"] == FORECAST
    _, turns = account_chats.read(store, UID, old, last=2)
    assert [turn["position"] for turn in turns] == [2, 3]
    assert account_chats.read(store, UID, old, message=9)[1] == []


def test_an_entry_from_before_chats_were_saved_is_found_by_every_answer_in_it_and_read(store):
    key = saved(store, "x1", "Where will gold stand?", days=400, consensus="Around 3,000.", Anthropic="Perhaps 2,900 euros.")
    assert ids(find(store, "gold 2,900")) == [key]
    told, [turn] = account_chats.read(store, UID, key)
    assert told["started"] == NOW - timedelta(days=400) and turn["question"] == "Where will gold stand?"
    assert "Around 3,000." in turn["consensus"] and "Perhaps 2,900 euros." in turn["consensus"]
    # The sidebar opens a hit at a message of a chat, which this has not.
    assert chat_text_search.search(store.db, UID, "gold") == []


def test_the_period_and_the_order(store):
    new, mid, old = (chat(store, n, ("Bikes", f"Bike {n}"), days=days) for n, days in ((1, 5), (2, 100), (3, 400)))
    assert ids(find(store, "bikes")) == [new, mid, old]
    assert ids(find(store, "bikes", until=date(2025, 6, 1))) == [old]
    assert ids(find(store, since=date(2026, 1, 1))) == [new, mid]
    assert ids(find(store, skip=1, most=1)) == [mid] and find(store, most=1)["total"] == 3
    assert ids(find(store, "bikes", leave_out=new)) == [mid, old]
    # Begun before and still in use: it belongs to both times.
    store.db.documents[("users", UID, "chats", old)]["updated_at"] = NOW
    store.db.documents[("users", UID, "bookmarks", "b_3")]["timestamp"] = NOW
    store.db.documents[("users", UID, "chats", old)]["turn_count"] = 1
    chat_text_search.index_turns(store.db, UID, old, "b_3", store.list_turn_details(UID, old)["turns"])
    assert old in ids(find(store, since=date(2026, 5, 1))) and old in ids(find(store, until=date(2025, 6, 1)))


@pytest.mark.parametrize("fields", [{"temporary": True}, {"google_data": True}, {"status": "deleting"}],
                         ids=["temporary", "google", "deleted"])
def test_what_keeps_to_itself_is_neither_found_nor_read_nor_kept(store, fields):
    many(store, 25)
    hidden = chat(store, 700, ("Secret plan", "zebra"), **fields)
    assert find(store, "zebra")["chats"] == [] and find(store, "secret")["total"] == 0
    assert not any(hidden in part for part in held_words(store))
    with pytest.raises(account_chats.NoChat):
        account_chats.read(store, UID, hidden)


@pytest.mark.parametrize("fields", [{"temporary": True}, {"google_data": True}, {"status": "deleting"}],
                         ids=["temporary", "google", "deleted"])
def test_a_chat_that_became_one_since_its_text_was_kept_is_not_named(store, fields):
    chat_id = chat(store, 700, ("Secret plan", "zebra"))
    assert ids(find(store, "zebra")) == [chat_id]
    store.db.documents[("users", UID, "chats", chat_id)].update(fields)
    assert find(store, "zebra")["chats"] == []


def test_no_account_sees_the_chats_of_another(store):
    theirs = chat(store, 1, ("Their secret", "zebra"), uid="someone-else")
    entry = saved(store, "x1", "Their old secret zebra", uid="someone-else")
    mine = chat(store, 2, ("My animal", "zebra"))
    assert ids(find(store, "zebra")) == [mine]
    assert ids(find(store, "zebra", uid="someone-else")) == [entry, theirs] or set(
        ids(find(store, "zebra", uid="someone-else"))) == {entry, theirs}
    for key in (theirs, entry):
        with pytest.raises(account_chats.NoChat):
            account_chats.read(store, UID, key)
    for key in ("../someone-else/chats/" + theirs, "saved_../x", "saved_", "", "saved_a/b"):
        with pytest.raises(account_chats.NoChat):
            account_chats.read(store, UID, key)


def test_the_entry_of_a_chat_is_no_way_around_the_chat(store):
    """The sidebar's entry of a chat holds a copy of its last answer."""
    chat(store, 700, ("Secret plan", "zebra"), google_data=True)
    store.db.documents[("users", UID, "bookmarks", "b_700")]["responses"] = {"consensus": "zebra"}
    with pytest.raises(account_chats.NoChat):
        account_chats.read(store, UID, "saved_b_700")
    with pytest.raises(account_chats.NoChat):
        account_chats.saved_message(store, UID, "saved_b_700")
    assert find(store, "zebra")["chats"] == []


@pytest.mark.parametrize("count, first, later", [(200, 900, 25), (1_000, 4_200, 35), (2_000, 8_400, 45)])
def test_what_a_search_reads(store, count, first, later):
    """Once per account everything is read; after that a search reads the packs
    and what it names, not a document per chat."""
    many(store, count)
    found, reads = cost(store, lambda: find(store, "answer"))
    assert found["total"] == count and not found["missing"] and reads <= first
    again()
    found, reads = cost(store, lambda: find(store, "topic7"))
    assert found["total"] == sum(str(number).startswith("7") for number in range(1, count + 1)) and reads <= later
    # While the texts are held only what is named is looked at again.
    _, reads = cost(store, lambda: find(store, "topic7"))
    assert reads <= 25


def test_new_answers_stay_few_documents(store):
    many(store, 30)
    find(store)
    for number in range(100, 100 + chat_text_packs.LOOSE_MOST + 1):
        chat_id = chat(store, number, (f"Question {number}", f"Answer about topic{number}."))
        chat_text_search.index_turns(store.db, UID, chat_id, f"b_{number}", store.list_turn_details(UID, chat_id)["turns"])
    again()
    assert find(store)["total"] == 91
    loose = [name for name in texts_of(store) if not name.startswith("pack-") and name != "state"]
    assert len(packs(store)) == 2 and len(loose) == chat_text_packs.LOOSE_KEPT
    again()
    for number in (5, 100, 160):
        assert ids(find(store, f"topic{number}"))[0] == f"{number:032x}"


def test_a_packed_chat_that_goes_on_is_found_by_its_old_and_its_new_words(store):
    chats = many(store, 30)
    find(store)
    documents, user = owner(store)
    documents[(*user, "chats", chats[3], "turns", f"{2:032x}")] = {
        "position": 2, "status": "completed", "question": "And now?", "assistant_response": "Now a giraffe.", "execution_mode": "agent"}
    chat_text_search.index_turns(store.db, UID, chats[3], "b_4", store.list_turn_details(UID, chats[3])["turns"][1:])
    for _ in range(2):
        assert ids(find(store, "giraffe")) == [chats[3]] == ids(find(store, "topic4"))
        again()


def test_a_new_name_is_found_and_the_old_one_is_not(store):
    chats = many(store, 30, title="Holiday")
    key = saved(store, "x1", "Old one")
    find(store)
    store.db.documents[("users", UID, "chats", chats[3])]["title"] = "Penguins"
    chat_text_search.rename(store.db, UID, "b_4", chats[3], "Penguins")
    store.db.documents[("users", UID, "bookmarks", "x1")]["title"] = "Walrus"
    chat_text_search.rename(store.db, UID, "x1", "", "Walrus")
    # The background write for a previous name may finish last.
    chat_text_search.rename(store.db, UID, "x1", "", "Turtle")
    for _ in range(2):
        assert ids(find(store, "penguins")) == [chats[3]] and ids(find(store, "walrus")) == [key]
        assert not ids(find(store, "turtle"))
        assert find(store, "holiday")["total"] == 29
        assert ids(find(store, "topic4"))[-1] == chats[3]
        again()


def test_a_deleted_chat_leaves_its_pack_and_the_others_stay(store):
    chats = many(store, 30)
    key = saved(store, "x1", "Old zebra")
    find(store)
    assert any(f"{chats[3]}-0" in data["turns"] for data in packs(store).values())
    store.delete_chat(UID, chats[3])
    chat_text_search.delete_for_chat(store.db, UID, key)
    for data in packs(store).values():
        assert not {chats[3], key} & set(data["chat_ids"])
        assert not any(part.startswith((chats[3], key)) for part in data["turns"])
    del store.db.documents[("users", UID, "bookmarks", "x1")]
    for _ in range(2):
        assert find(store, "zebra")["chats"] == [] and chats[3] not in ids(find(store, "topic4"))
        assert ids(find(store, "topic5"))[-1] == chats[4]
        again()


def test_the_google_mark_takes_a_chat_out_of_its_pack(store):
    chats = many(store, 30)
    find(store)
    store.db.run_transaction(lambda tx: chat_text_search.remove_on_google_mark(store.db, UID, chats[3], tx, 1))
    assert not any(chats[3] in part for part in held_words(store))
    assert any(chats[4] in part for part in held_words(store))


def test_nothing_is_left_of_a_deleted_account(store):
    many(store, 30)
    find(store)
    chat_text_search.delete_for_account(store.db, UID)
    assert texts_of(store) == {}


def test_an_old_chat_deleted_while_it_is_packed_does_not_come_back(store, monkeypatch):
    chats = many(store, 30)
    write = AgentRunStore._transaction

    def first_delete(self, work):
        monkeypatch.setattr(chat_store.ChatStore, "_transaction", write)
        store.db.documents[("users", UID, "chats", chats[3])]["status"] = "deleting"
        return write(self, work)
    monkeypatch.setattr(chat_store.ChatStore, "_transaction", first_delete)
    find(store)
    assert packs(store) and not any(chats[3] in part for part in held_words(store))


def later(store, **time):
    """As if the entries that could not be read were tried so long ago."""
    state = store.db.documents[("users", UID, "chat_texts", "state")]
    state["left"] = {key: {**one, "at": one["at"] - timedelta(**time)} for key, one in state["left"].items()}


def test_a_chat_that_cannot_be_read_holds_up_no_other_and_is_tried_ever_more_rarely(store, monkeypatch):
    many(store, 250)
    rows, read, failing = chat_text_packs._chat_rows, [], {f"{180:032x}"}

    def broken(db, uid, chat_id, entry_id):
        read.append(chat_id)
        if chat_id in failing:
            raise RuntimeError("cannot be read")
        return rows(db, uid, chat_id, entry_id)
    monkeypatch.setattr(chat_text_packs, "_chat_rows", broken)
    found = find(store, "answer", most=1)
    assert found["missing"] == "later" and found["total"] == 249 and len(read) == 250
    find(store)
    assert len(read) == 250
    later(store, minutes=2)
    # It is not said that all was looked through, nor that asking again helps.
    assert find(store)["missing"] == "some" and len(read) == 251
    later(store, minutes=2)
    assert find(store)["missing"] == "some" and len(read) == 251
    later(store, hours=1)
    find(store)
    later(store, hours=2)
    find(store)
    assert len(read) == 252
    later(store, days=1)
    failing.clear()
    found = find(store, "answer")
    assert not found["missing"] and found["total"] == 250 and len(read) == 253


def test_chats_that_cannot_be_read_for_a_moment_are_all_there_afterwards(store, monkeypatch):
    many(store, 30)
    rows = chat_text_packs._chat_rows
    monkeypatch.setattr(chat_text_packs, "_chat_rows", lambda *_: 1 / 0)
    assert [find(store)["missing"] for _ in range(4)] == ["later"] * 4
    monkeypatch.setattr(chat_text_packs, "_chat_rows", rows)
    again()
    found = find(store)
    assert not found["missing"] and found["total"] == 30


def test_chats_that_can_never_be_read_do_not_keep_back_the_newer_ones(store, monkeypatch):
    many(store, 130)
    rows, broken = chat_text_packs._chat_rows, {f"{number:032x}" for number in range(1, 131)}
    monkeypatch.setattr(chat_text_packs, "_chat_rows", lambda db, uid, chat_id, entry_id:
                        1 / 0 if chat_id in broken else rows(db, uid, chat_id, entry_id))
    broken -= set(sorted(broken)[60:])
    for _ in range(chat_text_packs.OUTAGES):
        assert find(store)["missing"] == "later"
        again()
    assert find(store, "answer")["total"] == 70
    state = store.db.documents[("users", UID, "chat_texts", "state")]
    assert len(state["left"]) == 60 and not state.get("outages")


def test_what_a_first_search_brings_in_it_finds_though_another_account_writes_meanwhile(store, monkeypatch):
    many(store, 30)
    hold = chat_text_search._hold

    def meanwhile(*args):
        chat_text_search.forget_chat("somebody-else", "x")
        hold(*args)
    monkeypatch.setattr(chat_text_search, "_hold", meanwhile)
    found = find(store, "answer")
    assert not found["missing"] and found["total"] == 30


def test_the_id_of_a_deleted_entry_does_not_stay_behind(store):
    many(store, 2)
    find(store)
    state = store.db.documents[("users", UID, "chat_texts", "state")]
    last = state["until_id"]
    state["left"] = {last: {"tries": 1, "at": datetime.now(timezone.utc)}, "other": {"tries": 1, "at": datetime.now(timezone.utc)}}
    chat_text_packs.forget_entry(store.db, UID, last)
    state = store.db.documents[("users", UID, "chat_texts", "state")]
    assert state["until_id"] != last and list(state["left"]) == ["other"]
    again()
    assert find(store)["total"] == 2


def test_a_chat_deleted_while_its_words_are_learned_does_not_come_back_to_the_sidebar(store, monkeypatch):
    [chat_id] = many(store, 1)
    chat_text_search._held(store.db, UID)
    hold = chat_text_search._hold

    def deleted_right_after(*args):
        hold(*args)
        chat_text_search.delete_for_chat(store.db, UID, chat_id)
    monkeypatch.setattr(chat_text_search, "_hold", deleted_right_after)
    find(store)
    assert chat_text_search.search(store.db, UID, "topic1") == [] and not any(chat_id in part for part in held_words(store))


def test_while_the_database_is_away_nobody_asks_it_again_and_again(store, monkeypatch):
    many(store, 3)
    asked = []

    def away(*_):
        asked.append(1)
        raise RuntimeError("away")
    write = chat_text_packs._write
    monkeypatch.setattr(chat_text_packs, "_write", away)
    assert [find(store)["missing"] for _ in range(3)] == ["later"] * 3 and len(asked) == 1
    monkeypatch.setattr(chat_text_packs, "_write", write)
    again()
    assert find(store)["total"] == 3


@pytest.mark.parametrize("limit", ["CACHE_BYTES", "MAX_BYTES"])
def test_an_account_too_large_to_be_held_is_packed_and_read_once_for_a_search(store, monkeypatch, limit):
    many(store, 30)
    find(store)
    for number in range(100, 180):
        chat_id = chat(store, number, (f"Question {number}", f"Answer about topic{number}."))
        chat_text_search.index_turns(store.db, UID, chat_id, f"b_{number}", store.list_turn_details(UID, chat_id)["turns"])
    again()
    monkeypatch.setattr(chat_text_search, limit, 1 if limit == "CACHE_BYTES" else 2_500)
    read, reads = chat_text_search._read, []
    monkeypatch.setattr(chat_text_search, "_read", lambda *args: reads.append(1) or read(*args))
    found = find(store, "answer")
    assert len(reads) <= 2
    # What was not read is not said to be not there.
    assert found["missing"] == ("" if limit == "CACHE_BYTES" else "some") and (found["total"] == 110) is (limit == "CACHE_BYTES")
    if limit == "CACHE_BYTES":
        assert len(packs(store)) == 2
        reads.clear()
        assert find(store, "topic5")["total"] == 1 and len(reads) == 1


def test_a_search_of_what_is_new_but_known_already_writes_only_how_far_it_is(store):
    many(store, 30)
    find(store)
    chat_id = chat(store, 200, ("New", "giraffe"), days=-1)
    chat_text_search.index_turns(store.db, UID, chat_id, "b_200", store.list_turn_details(UID, chat_id)["turns"])
    store.db.documents[("users", UID, "bookmarks", "b_200")][chat_text_search.INDEXED_FIELD] = chat_text_search.INDEX_VERSION
    store.db.write_log.clear()
    assert ids(find(store, "giraffe")) == [chat_id]
    assert [path[-1] for _, path in store.db.write_log] == ["state"]


def test_the_last_day_there_is_means_no_end(store):
    many(store, 2)
    assert find(store, until=date.max)["total"] == 2 and find(store, since=date.min)["total"] == 2


def test_an_entry_without_a_time_is_passed_over(store):
    many(store, 3)
    store.db.documents[("users", UID, "bookmarks", "b_none")] = {"query": "Old", "timestamp": None}
    found = find(store)
    assert not found["missing"] and found["total"] == 3


def test_an_answer_waits_only_so_long_for_the_first_sweep(store, monkeypatch):
    import threading
    gate = threading.Event()
    many(store, 3)
    catch_up = chat_text_packs._catch_up
    monkeypatch.setattr(chat_text_packs, "_catch_up", lambda *args: gate.wait(5) and catch_up(*args))
    assert chat_text_packs.caught_up(store.db, UID, wait=0.01) == ("later", None)
    gate.set()
    assert chat_text_packs.caught_up(store.db, UID, wait=5)[0] == ""
    assert find(store)["total"] == 3


def test_a_long_chat_fits(store):
    long = chat(store, 1, *[(f"Question {n}", f"Word{n}") for n in range(1, 121)])
    assert find(store, "word119")["chats"][0]["found"]["message"] == 119
    assert ids(find(store, "word1")) == [long]
    assert chat_text_search.MAX_TURNS_PER_CHAT == chat_store.MAX_TURNS_PER_CHAT


def test_a_big_account_is_put_into_documents_firestore_takes(store):
    import random
    letters = random.Random(1)
    for number in range(1, 61):
        chat(store, number, ("Long", " ".join(f"{letters.getrandbits(60):x}" for _ in range(2_400))), days=number)
    assert find(store, "long")["total"] == 60
    assert len(packs(store)) >= 2
    for data in packs(store).values():
        assert sum(chat_text_search._size(row) for row in data["turns"].values()) <= chat_text_packs.PACK_BYTES


def test_a_message_that_was_asked_again_is_not_told_twice(store):
    chat_id = chat(store, 1, *[(f"Question {n}", f"Answer {n}") for n in range(1, 8)])
    store.db.documents[("users", UID, "chats", chat_id, "turns", f"{6:032x}")]["replaced_by"] = f"{7:032x}"
    assert [turn["position"] for turn in account_chats.read(store, UID, chat_id, last=3)[1]] == [4, 5, 7]
    assert account_chats.read(store, UID, chat_id, message=6)[1] == []
