"""The sidebar's search through the words of the chats (chat_text_search.py):
what is kept, what a search finds and shows, and that the text goes with its
chat. No model calls."""
import pytest

from app.api.routers import bookmarks as bookmark_routes
from app.services import chat_text_search
from test_agent_runs import AUTH, UID, api, store  # noqa: F401  (fixtures)
from test_chat_branches import answered, chat


@pytest.fixture(autouse=True)
def at_once(monkeypatch):
    """The background write runs before the call returns; nothing is held over."""
    class Now:
        def submit(self, work):
            work()
    monkeypatch.setattr(chat_text_search, "_writes", Now())
    chat_text_search._cache.clear()
    chat_text_search._written.clear()
    yield
    chat_text_search._cache.clear()
    chat_text_search._written.clear()


def turns(store, chat_id):
    return store.list_turn_details(UID, chat_id)["turns"]


def index(store, chat_id, bookmark_id="b_one", only=None):
    return chat_text_search.index_turns(store.db, UID, chat_id, bookmark_id,
                                        [turn for turn in turns(store, chat_id) if only is None or turn["id"] == only])


def find(store, query):
    return chat_text_search.search(store.db, UID, query)


def kept(store):
    return [path for path in store.db.documents if len(path) == 4 and path[2] == chat_text_search.COLLECTION]


def test_a_word_of_an_answer_finds_its_chat_and_message_with_the_words_around_it(store):
    rome, said = chat(store, ("Three days in Rome", "Start at the **Colosseum**."),
                      ("And food?", "Eat in [Trastevere](https://example.org/x), away from the big squares."))
    other, _ = chat(store, ("Tax return", "Until the end of July."))
    index(store, rome)
    index(store, other, "b_two")
    [hit] = find(store, "TRASTEVERE, away")
    assert (hit["bookmark_id"], hit["chat_id"], hit["turn_id"], hit["place"]) == ("b_one", rome, said[1], "answer")
    assert (hit["before"], hit["match"]) == ("Eat in ", "Trastevere, away") and hit["after"].startswith(" from the")
    # The link's address is no word of the answer; a question counts too.
    assert find(store, "example.org") == []
    assert find(store, "tax return")[0]["place"] == "question"


def test_every_word_must_stand_in_the_same_message_and_the_words_as_typed_win(store):
    chat_id, said = chat(store, ("One", "The night train to Vienna."), ("Two", "The train leaves at night."),
                         ("Three", "A bus."))
    index(store, chat_id)
    assert find(store, "night train")[0]["turn_id"] == said[0]
    assert find(store, "night leaves")[0]["turn_id"] == said[1]
    assert find(store, "vienna bus") == []
    # Of equal messages the newest; two letters find nothing.
    assert find(store, "train")[0]["turn_id"] == said[1]
    assert find(store, "tr") == []


def test_a_long_excerpt_starts_at_a_word_and_says_it_was_cut(store):
    chat_id, _ = chat(store, ("Q", "word " * 60 + "needle " + "tail " * 60))
    index(store, chat_id)
    [hit] = find(store, "needle")
    assert hit["before"].startswith("…word ") and hit["after"].endswith("…")
    assert len(hit["before"]) <= chat_text_search.BEFORE_CHARS + 1


def test_a_long_chat_is_kept_in_parts(store):
    chat_id = store.create_chat(UID, execution_mode="agent")["id"]
    said = [answered(store, chat_id, f"Question {number}", f"answer{number:03}") for number in range(1, 23)]
    index(store, chat_id)
    assert len(kept(store)) == 2
    assert find(store, "answer001")[0]["turn_id"] == said[0]
    assert find(store, "answer022")[0]["turn_id"] == said[21]
    assert len(find(store, "answer0")) == 1


def test_a_new_message_is_found_without_reading_the_account_again(store, monkeypatch):
    chat_id, said = chat(store, ("One", "First words"))
    index(store, chat_id)
    assert find(store, "first words")
    reads = []
    original = chat_text_search._texts
    monkeypatch.setattr(chat_text_search, "_texts", lambda *args: reads.append(1) or original(*args))
    newest = answered(store, chat_id, "Two", "Second words")
    index(store, chat_id, only=newest)
    reads.clear()
    assert find(store, "second words")[0]["turn_id"] == newest and find(store, "first words")
    assert reads == []


@pytest.mark.parametrize("field", ["temporary", "google_data"])
def test_a_chat_that_keeps_to_itself_is_not_searched_and_loses_what_was_kept(store, field):
    chat_id, _ = chat(store, ("One", "Private words"))
    assert index(store, chat_id) is True and find(store, "private words")
    store._chat_ref(UID, chat_id).update({field: True})
    assert index(store, chat_id) is False
    assert kept(store) == [] and find(store, "private words") == []


def test_the_text_goes_with_its_chat_and_none_comes_after(store):
    chat_id, _ = chat(store, ("One", "Gone words"))
    other, _ = chat(store, ("Two", "Kept words"))
    late = turns(store, chat_id)
    index(store, chat_id)
    index(store, other, "b_two")
    assert find(store, "gone words")
    store.request_chat_deletion(UID, chat_id)
    store.run_chat_deletion(UID, chat_id)
    assert find(store, "gone words") == [] and find(store, "kept words")
    assert chat_text_search.index_turns(store.db, UID, chat_id, "b_one", late) is False
    assert len(kept(store)) == 1
    store.delete_all_chats(UID)
    assert kept(store) == [] and find(store, "kept words") == []


# --- Its routes --------------------------------------------------------------------


@pytest.fixture
def client(api, monkeypatch):  # noqa: F811
    http, saved, _ = api
    http.app.include_router(bookmark_routes.router)
    monkeypatch.setattr(bookmark_routes, "db_firestore", saved.db)
    monkeypatch.setattr(bookmark_routes, "verify_user_token", lambda token: UID)
    return http, saved


def test_earlier_rename_finishing_last_keeps_the_later_title_everywhere(client, monkeypatch):
    http, saved = client
    chat_id, _ = chat(saved, ("First", "An answer"))
    entry = saved.db.collection("users").document(UID).collection("bookmarks").document("b_one")
    entry.set({"chat_id": chat_id, "query": "First", "mode": "Agent"})
    index(saved, chat_id)
    write = bookmark_routes.persistence_guard.write_bookmark

    def rename(title):
        response = http.patch("/bookmarks/b_one/title", headers=AUTH, json={"title": title})
        assert response.status_code == 200
        return response.json()["bookmark"]["title"]

    def interleaved(**kwargs):
        result = write(**kwargs)
        if kwargs["patch"]["title"] == "Alpha":
            assert rename("Beta") == "Beta"
        return result

    monkeypatch.setattr(bookmark_routes.persistence_guard, "write_bookmark", interleaved)
    returned = rename("Alpha")
    assert entry.get().to_dict()["title"] == "Beta"
    assert saved.get_chat(UID, chat_id)["title"] == "Beta"
    assert saved.db.documents[("users", UID, chat_text_search.COLLECTION, f"{chat_id}-0")]["title"] == "Beta"
    assert returned == "Beta"


def test_opening_an_older_chat_makes_it_searchable_once(client, monkeypatch):
    monkeypatch.setenv("CHAT_CURSOR_SECRET", "a-secret-for-this-test")
    http, saved = client
    chat_id, _ = chat(saved, ("One", "Older words"), ("Two", "More"))
    entry = saved.db.collection("users").document(UID).collection("bookmarks").document("b_old")
    entry.set({"chat_id": chat_id, "execution_mode": "agent", "mode": "Agent"})
    ask = lambda: http.post("/bookmarks/search", json={"query": "older words"}, headers=AUTH)  # noqa: E731
    assert ask().json()["results"] == []
    # Not whole before its last page was read.
    first = http.get("/bookmarks/b_old/conversation?limit=1", headers=AUTH).json()
    assert first["has_more"] is True and chat_text_search.INDEXED_FIELD not in entry.get().to_dict()
    http.get(f"/bookmarks/b_old/conversation?limit=1&cursor={first['next_cursor']}", headers=AUTH)
    assert entry.get().to_dict()[chat_text_search.INDEXED_FIELD] == chat_text_search.INDEX_VERSION
    assert [hit["bookmark_id"] for hit in ask().json()["results"]] == ["b_old"]
    monkeypatch.setattr(chat_text_search, "later", lambda *args, **kwargs: pytest.fail("indexed again"))
    assert http.get("/bookmarks/b_old/conversation", headers=AUTH).status_code == 200


def test_the_last_page_of_an_older_chat_makes_all_of_it_searchable(client, monkeypatch):
    monkeypatch.setenv("CHAT_CURSOR_SECRET", "a-secret-for-this-test")
    http, saved = client
    chat_id, _ = chat(saved, ("One", "Older words"), ("Two", "Between"), ("Three", "Newest"))
    entry = saved.db.collection("users").document(UID).collection("bookmarks").document("b_old")
    entry.set({"chat_id": chat_id, "execution_mode": "agent", "mode": "Agent"})
    last = http.get("/bookmarks/b_old/conversation?limit=1&order=newest", headers=AUTH).json()
    assert [turn["question"] for turn in last["turns"]] == ["Three"] and last["order"] == "newest"
    assert entry.get().to_dict()[chat_text_search.INDEXED_FIELD] == chat_text_search.INDEX_VERSION
    found = http.post("/bookmarks/search", json={"query": "older words"}, headers=AUTH).json()["results"]
    assert [hit["bookmark_id"] for hit in found] == ["b_old"]


def test_a_conversation_comes_from_its_end_page_by_page(client, monkeypatch):
    monkeypatch.setenv("CHAT_CURSOR_SECRET", "a-secret-for-this-test")
    http, saved = client
    chat_id, _ = chat(saved, *((f"Q{i}", f"A{i}") for i in range(1, 8)))
    entry = saved.db.collection("users").document(UID).collection("bookmarks").document("b_long")
    entry.set({"chat_id": chat_id, "execution_mode": "agent", "mode": "Agent"})
    pages, cursor = [], ""
    while True:
        page = http.get(f"/bookmarks/b_long/conversation?limit=3&order=newest&cursor={cursor}", headers=AUTH).json()
        pages.append([turn["question"] for turn in page["turns"]])
        cursor = page["next_cursor"]
        if not page["has_more"]:
            break
    assert pages == [["Q5", "Q6", "Q7"], ["Q2", "Q3", "Q4"], ["Q1"]] and cursor is None
    # Without the word the order of before, which older pages of the app read.
    first = http.get("/bookmarks/b_long/conversation?limit=3", headers=AUTH).json()
    assert [turn["question"] for turn in first["turns"]] == ["Q1", "Q2", "Q3"] and "order" not in first


def test_a_search_needs_an_account_and_words(client):
    http, _ = client
    assert http.post("/bookmarks/search", json={"query": "words"}).status_code == 401
    assert http.post("/bookmarks/search", json={"query": ""}, headers=AUTH).status_code == 422


def test_an_answer_is_searchable_once_it_is_saved(client):
    http, saved = client
    sent = {"question": "Which train?", "chat_id": saved.create_chat(UID, execution_mode="agent")["id"],
            "client_request_id": "one", "bookmark_id": "b_new"}
    response = http.post("/agent", json=sent, headers=AUTH)
    assert response.status_code == 200, response.text
    entry = saved.db.collection("users").document(UID).collection("bookmarks").document("b_new").get().to_dict()
    assert entry[chat_text_search.INDEXED_FIELD] == chat_text_search.INDEX_VERSION
    assert find(saved, "which train")[0]["bookmark_id"] == "b_new"


@pytest.mark.parametrize("removed", ["chat", "account", "google"])
def test_a_write_finishing_after_removal_does_not_restore_cached_words(store, monkeypatch, removed):
    from app.services.chat_store import ChatStore
    chat_id, _ = chat(store, ("One", "Private words"))
    assert find(store, "private") == []
    transaction = ChatStore._transaction

    def remove_after_commit(self, work):
        result = transaction(self, work)
        monkeypatch.setattr(ChatStore, "_transaction", transaction)
        if removed == "chat":
            store.delete_chat(UID, chat_id)
        elif removed == "account":
            store.delete_all_chats(UID)
        else:
            store._chat_ref(UID, chat_id).update({"google_data": True})
            chat_text_search.delete_for_chat(store.db, UID, chat_id)
        return result

    monkeypatch.setattr(ChatStore, "_transaction", remove_after_commit)
    index(store, chat_id)
    assert kept(store) == [] and find(store, "private") == []


def test_cache_limits_also_apply_to_new_messages(store, monkeypatch):
    first, _ = chat(store, ("One", "First words"))
    second, _ = chat(store, ("Two", "More words"))
    index(store, first)
    assert find(store, "first")
    index(store, second, "b_two")
    assert find(store, "first") and find(store, "more")
    monkeypatch.setattr(chat_text_search, "CACHE_BYTES", 1)
    index(store, second, "b_two")
    assert UID not in chat_text_search._cache


def test_the_excerpt_matches_the_original_letters_after_case_expansion(store):
    chat_id, _ = chat(store, ("One", "İstanbul, schöne Straße am Fluss."))
    index(store, chat_id)
    [hit] = find(store, "SCHÖNE")
    assert (hit["place"], hit["before"], hit["match"]) == ("answer", "İstanbul, ", "schöne")
    assert find(store, "STRASSE")[0]["match"] == "Straße"


def test_google_mark_removes_prior_words_even_when_no_answer_follows(client, monkeypatch):
    from app.api.routers import agent
    from app.services.agent_files import AgentFiles
    http, saved = client
    chat_id, _ = chat(saved, ("One", "Earlier words"))
    index(saved, chat_id)
    assert find(saved, "earlier")
    monkeypatch.setattr(AgentFiles, "get", lambda *args: {"kind": "drive_file"})

    def busy():
        raise agent.AgentCapacityExceeded("busy")

    monkeypatch.setattr(agent.agent_capacity, "acquire", busy)
    sent = {"question": "Read this", "chat_id": chat_id, "client_request_id": "drive",
            "bookmark_id": "b_one", "file_ids": ["f" * 32], "google_data_consent": True}
    response = http.post("/agent", json=sent, headers=AUTH)
    assert response.status_code == 503 and saved._chat_ref(UID, chat_id).get().to_dict()["google_data"]
    assert kept(saved) == [] and find(saved, "earlier") == []


def test_literal_symbols_and_umlauts_at_the_end_of_a_long_answer(store):
    text = "a" * (chat_text_search.ANSWER_CHARS - 14) + " C++ ÖL <3 📎" + " " * 20 + "outside"
    chat_id, _ = chat(store, ("Symbols?", text))
    index(store, chat_id)
    [hit] = find(store, "c++ öl")
    assert hit["match"] == "C++ ÖL"
    assert find(store, "outside") == []
    assert find(store, "ßa") == []


def test_searches_at_the_same_time_read_the_account_once(store, monkeypatch):
    """Whoever types on asks again before the first search has read everything."""
    import threading
    from concurrent.futures import ThreadPoolExecutor
    chat_id, _ = chat(store, ("Three days in Rome", "Start at the Colosseum."))
    index(store, chat_id)
    chat_text_search._cache.clear()
    texts, reads, go = chat_text_search._texts, [], threading.Event()

    def slow(db, uid):
        reads.append(uid)
        go.wait(5)
        return texts(db, uid)

    monkeypatch.setattr(chat_text_search, "_texts", slow)
    with ThreadPoolExecutor(5) as pool:
        asked = [pool.submit(find, store, query) for query in ("col", "colo", "colos", "colosse", "colosseum")]
        threading.Timer(0.3, go.set).start()
        assert [len(item.result(10)) for item in asked] == [1] * 5
    assert len(reads) == 1


def test_a_search_after_a_deletion_does_not_wait_for_what_was_read_before(store, monkeypatch):
    import threading
    from concurrent.futures import ThreadPoolExecutor
    chat_id, _ = chat(store, ("Three days in Rome", "Start at the Colosseum."))
    index(store, chat_id)
    chat_text_search._cache.clear()
    texts, begun, go = chat_text_search._texts, threading.Event(), threading.Event()
    held = list(texts(store.db, UID).stream())

    class Old:
        def __getattr__(self, name):
            return lambda *args, **more: self

        def stream(self):
            begun.set()
            go.wait(5)
            return iter(held)

    with ThreadPoolExecutor(1) as pool:
        monkeypatch.setattr(chat_text_search, "_texts", lambda db, uid: Old())
        before = pool.submit(find, store, "colosseum")
        assert begun.wait(5)
        monkeypatch.setattr(chat_text_search, "_texts", texts)
        chat_text_search.delete_for_chat(store.db, UID, chat_id)
        assert find(store, "colosseum") == []
        go.set()
        before.result(5)
    assert find(store, "colosseum") == []


def test_a_search_that_failed_does_not_stand_in_the_way_of_the_next(store, monkeypatch):
    chat_id, _ = chat(store, ("Three days in Rome", "Start at the Colosseum."))
    index(store, chat_id)
    chat_text_search._cache.clear()
    with monkeypatch.context() as broken:
        broken.setattr(chat_text_search, "_texts", lambda db, uid: 1 / 0)
        with pytest.raises(ZeroDivisionError):
            find(store, "colosseum")
    assert len(find(store, "colosseum")) == 1


def test_equal_ids_in_two_accounts_are_kept_for_each(store):
    # The browser picks a new chat's id and its request's.
    chat_id, _ = chat(store, ("Rome", "Start at the Colosseum."))
    store._chats_ref("someone-else").document(chat_id).set(store._chat_ref(UID, chat_id).get().to_dict())
    for uid in (UID, "someone-else"):
        chat_text_search.later(store.db, uid, chat_id, "b_one", turns(store, chat_id))
    assert {path[1] for path in kept(store)} == {UID, "someone-else"}


def test_full_result_list_only_opens_more_messages_of_chats_already_in_it(monkeypatch):
    def part(chat_id, position, answer):
        packed = chat_text_search._packed({"position": position, "consensus": answer})
        return {"chat_id": chat_id, "bookmark_id": chat_id, "turns": {str(position): packed}}

    parts = [
        part("first", 21, "night and train"),
        part("other", 1, "night train"),
        part("first", 1, "night train"),
    ]
    monkeypatch.setattr(chat_text_search, "RESULTS", 1)
    monkeypatch.setattr(chat_text_search, "_parts", lambda *_: parts)
    opened = []
    decompress = chat_text_search.zlib.decompress
    monkeypatch.setattr(chat_text_search.zlib, "decompress", lambda data: opened.append(data) or decompress(data))
    [hit] = chat_text_search.search(None, UID, "night train")
    assert (hit["chat_id"], hit["turn_id"]) == ("first", "1")
    assert len(opened) == 2
