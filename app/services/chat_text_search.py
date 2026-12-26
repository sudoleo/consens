"""The words of a chat, kept small, so the sidebar's search finds them.

Firestore has no text search, and reading every message of an account for
each search would cost thousands of reads. So the question and the answer's
plain text of each message also stand, compressed, in
``users/{uid}/chat_texts/{chat_id}-{part}`` (TURNS_PER_PART messages each): a
search reads one small document per chat, once per CACHE_SECONDS.

It is written after the answer is saved (``later``), and for a chat from
before it existed when that chat is opened (bookmarks.py
load_bookmark_conversation): never by a job of its own.

Neither a temporary chat nor one with Google data is in it: the first leaves
nothing behind, the content of the second stays in its own messages. A chat
that becomes one loses its text with the Google marker. The text goes with its
chat (ChatStore._purge_chat) and with the account.
"""
from __future__ import annotations

from collections import OrderedDict
from concurrent.futures import Future, ThreadPoolExecutor
import json
import logging
import re
import threading
import time
import zlib

from firebase_admin import firestore
from google.cloud.firestore_v1.base_query import FieldFilter

from app.core.observability import safe_exception
from app.services import persistence_guard
from app.services.public_markdown import markdown_to_plaintext

COLLECTION = "chat_texts"
# On a chat's sidebar entry: every message of it is in here.
INDEXED_FIELD = "text_indexed"
INDEX_VERSION = 1
TURNS_PER_PART = 20
QUESTION_CHARS = 8_000
ANSWER_CHARS = 40_000
# The newest parts a search looks through; it reads each of them.
MAX_PARTS = 600
RESULTS = 100
MIN_QUERY_CHARS = 3
MAX_QUERY_CHARS = 200
BEFORE_CHARS = 32
AFTER_CHARS = 90
# One process serves the app: what it writes and deletes it also changes here.
CACHE_SECONDS = 600
CACHE_ACCOUNTS = 24
CACHE_BYTES = 24 * 1024 * 1024

_writes = ThreadPoolExecutor(max_workers=2, thread_name_prefix="chat-text")
_lock = threading.Lock()
_cache: OrderedDict[str, dict] = OrderedDict()
_changes = 0
# The reads under way, each by its account and what _changes was at its start.
_reading: dict[tuple[str, int], Future] = {}
# What was last written of a message: its text comes twice, when the answer
# stands and when its review has ended.
_written: OrderedDict[tuple, int] = OrderedDict()
WRITTEN_KEPT = 2_000


def _texts(db, uid):
    return db.collection("users").document(uid).collection(COLLECTION)


def _packed(turn):
    question = re.sub(r"\s+", " ", str(turn.get("question") or "")).strip()[:QUESTION_CHARS]
    answer = markdown_to_plaintext(str(turn.get("consensus") or "")[:ANSWER_CHARS])
    if not question and not answer:
        return None
    text = json.dumps([int(turn.get("position") or 0), question, answer], ensure_ascii=False)
    return zlib.compress(text.encode("utf-8"), 6)


def index_turns(db, uid, chat_id, bookmark_id, turns) -> bool:
    """Write the text of ``turns`` (chat_store.turn_detail). False for a chat
    that is not searched, whose text goes if there is any."""
    from app.services.chat_store import ChatStore
    parts: dict[str, dict] = {}
    for turn in turns:
        packed = _packed(turn)
        if packed is not None:
            part = f"{chat_id}-{max(0, int(turn.get('position') or 1) - 1) // TURNS_PER_PART}"
            parts.setdefault(part, {})[str(turn["id"])] = packed
    store = ChatStore(db)

    def write(tx):
        # Never after the account or the chat was deleted: nothing would
        # remove the text again.
        persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        chat = store._chat_ref(uid, chat_id).get(transaction=tx).to_dict() or {}
        if chat.get("status") != "active" or chat.get("temporary") or chat.get("google_data"):
            return False
        for part, texts in parts.items():
            tx.set(_texts(db, uid).document(part), {
                "chat_id": chat_id, "bookmark_id": bookmark_id, "turns": texts,
                "updated_at": firestore.SERVER_TIMESTAMP}, merge=True)
        return True

    global _changes
    with _lock:
        seen = _changes
    if not store._transaction(write):
        delete_for_chat(db, uid, chat_id)
        return False
    with _lock:
        _changes += 1
        held = _cache.get(uid)
        if not held:
            return True
        if seen != _changes - 1:
            # Commit order need not match lock order. In particular a
            # deletion may have already purged the just-written words.
            _cache.pop(uid)
            return True
        for part, texts in parts.items():
            previous = held["parts"].get(part, {}).get("turns", {})
            held["size"] += sum(len(text) - len(previous.get(key, b"")) for key, text in texts.items())
            held["parts"][part] = {"chat_id": chat_id, "bookmark_id": bookmark_id, "turns": {**previous, **texts}}
            held["parts"].move_to_end(part, last=False)
        while len(held["parts"]) > MAX_PARTS:
            _, dropped = held["parts"].popitem()
            held["size"] -= sum(map(len, dropped["turns"].values()))
        _trim_cache()
    return True


def later(db, uid, chat_id, bookmark_id, turns, *, whole=None):
    """index_turns beside the request. ``whole``: the sidebar entry to mark,
    when ``turns`` end the chat and its earlier ones are in already."""
    fresh = []
    with _lock:
        for turn in turns:
            key = (uid, chat_id, str(turn.get("id")))
            size = hash((turn.get("question"), turn.get("consensus")))
            if _written.get(key) == size:
                continue
            fresh.append(turn)
    if not fresh and whole is None:
        return

    def run():
        try:
            if fresh:
                index_turns(db, uid, chat_id, bookmark_id, fresh)
            with _lock:
                for turn in fresh:
                    _written[(uid, chat_id, str(turn.get("id")))] = hash((turn.get("question"), turn.get("consensus")))
                while len(_written) > WRITTEN_KEPT:
                    _written.popitem(last=False)
            if whole is not None:
                whole.update({INDEXED_FIELD: INDEX_VERSION})
        except Exception as exc:
            # The answer is saved; only the search misses this message.
            logging.warning("Chat text not indexed category=%s", safe_exception(exc))
    _writes.submit(run)


_indexing: set[tuple[str, str]] = set()


def later_whole(db, uid, chat_id, bookmark_id, entry_ref):
    """Read and index every message of a chat beside the request, once at a
    time: whoever opens it has only its last page read."""
    from app.services.chat_store import ChatStore, turn_detail
    with _lock:
        if (uid, chat_id) in _indexing:
            return
        _indexing.add((uid, chat_id))

    def run():
        try:
            store, cursor = ChatStore(db), ""
            while True:
                page = store._list_turn_snapshots(
                    uid, chat_id, limit=TURNS_PER_PART * 2, cursor=cursor,
                    fields=("question", "consensus", "assistant_response", "execution_mode", "status"))
                turns = [turn_detail(snapshot.id, snapshot.to_dict(), {}) for snapshot in page["snapshots"]]
                turns = [turn for turn in turns if turn.get("status") in {"completed", "failed"}]
                if turns and not index_turns(db, uid, chat_id, bookmark_id, turns):
                    break
                cursor = page["next_cursor"] or ""
                if not cursor:
                    break
            entry_ref.update({INDEXED_FIELD: INDEX_VERSION})
        except Exception as exc:
            logging.warning("Chat text not indexed category=%s", safe_exception(exc))
        finally:
            with _lock:
                _indexing.discard((uid, chat_id))
    _writes.submit(run)


def remove_on_google_mark(db, uid, chat_id, tx, turn_count):
    # The marker can outlive a failed request that never saves an answer.
    # Part ids follow the chat's turn count, read in the same transaction.
    for position in range(0, turn_count, TURNS_PER_PART):
        tx.delete(_texts(db, uid).document(f"{chat_id}-{position // TURNS_PER_PART}"))


def delete_for_chat(db, uid, chat_id) -> None:
    for snapshot in _texts(db, uid).where(filter=FieldFilter("chat_id", "==", chat_id)).stream():
        snapshot.reference.delete()
    forget_chat(uid, chat_id)


def forget_chat(uid, chat_id):
    global _changes
    with _lock:
        _changes += 1
        held = _cache.get(uid)
        if held:
            for part in [name for name, data in held["parts"].items() if data["chat_id"] == chat_id]:
                held["size"] -= sum(map(len, held["parts"].pop(part)["turns"].values()))


def delete_for_account(db, uid) -> None:
    for snapshot in _texts(db, uid).stream():
        snapshot.reference.delete()
    global _changes
    with _lock:
        _changes += 1
        _cache.pop(uid, None)


def _trim_cache():
    while len(_cache) > CACHE_ACCOUNTS or sum(entry["size"] for entry in _cache.values()) > CACHE_BYTES:
        _cache.popitem(last=False)


def _parts(db, uid):
    """The account's texts, the last used chat first."""
    with _lock:
        held = _cache.get(uid)
        if held and held["until"] > time.monotonic():
            _cache.move_to_end(uid)
            return list(held["parts"].values())
        seen = _changes
        # Whoever types on asks again while the first search still reads.
        # Not after a deletion: that read may hold what is gone by now.
        flight = _reading.get((uid, seen))
        mine = flight is None
        if mine:
            flight = _reading[(uid, seen)] = Future()
    if not mine:
        return flight.result()
    try:
        flight.set_result(_read(db, uid, seen))
    except BaseException as exc:
        flight.set_exception(exc)
        raise
    finally:
        with _lock:
            del _reading[(uid, seen)]
    return flight.result()


def _read(db, uid, seen):
    parts = OrderedDict()
    query = _texts(db, uid).order_by("updated_at", direction=firestore.Query.DESCENDING).limit(MAX_PARTS)
    for snapshot in query.stream():
        data = snapshot.to_dict() or {}
        parts[snapshot.id] = {"chat_id": str(data.get("chat_id") or ""), "bookmark_id": str(data.get("bookmark_id") or ""),
                              "turns": data.get("turns") if isinstance(data.get("turns"), dict) else {}}
    size = sum(len(text) for part in parts.values() for text in part["turns"].values())
    with _lock:
        # Something was written or deleted while this was read: used once, not kept.
        if seen == _changes and size <= CACHE_BYTES:
            _cache[uid] = {"until": time.monotonic() + CACHE_SECONDS, "parts": parts, "size": size}
            _cache.move_to_end(uid)
            _trim_cache()
        return list(parts.values())


def _excerpt(text, at, length):
    start, end = max(0, at - BEFORE_CHARS), min(len(text), at + length + AFTER_CHARS)
    if start:
        # From the next whole word on.
        space = text.find(" ", start, at)
        start = space + 1 if space >= 0 else start
    return {"before": ("…" if start else "") + text[start:at], "match": text[at:at + length],
            "after": text[at + length:end] + ("…" if end < len(text) else "")}


def _original_span(text, at, end):
    # A folded letter can cover two positions (Straße -> strasse).
    offset = 0
    start = None
    for index, letter in enumerate(text):
        offset += len(letter.casefold())
        if start is None and offset > at:
            start = index
        if offset >= end:
            return start, index + 1


def _hit(turn_id, position, question, answer, phrase, words):
    lowered = {"question": question.casefold(), "answer": answer.casefold()}
    if not all(word in lowered["question"] or word in lowered["answer"] for word in words):
        return None
    # The words as typed, one after another, before the words apart.
    for rank, wanted in ((1, [phrase]), (0, sorted(words, key=len, reverse=True))):
        for word in wanted:
            for place, text in (("answer", answer), ("question", question)):
                at = lowered[place].find(word)
                if at < 0:
                    continue
                end = at + len(word)
                if len(lowered[place]) != len(text):
                    at, end = _original_span(text, at, end)
                return (rank, position), {"turn_id": turn_id, "place": place, **_excerpt(text, at, end - at)}
    return (0, position), {"turn_id": turn_id, "place": "question", "before": "", "match": "", "after": question[:AFTER_CHARS]}


def search(db, uid, query) -> list[dict]:
    """The chats with a message that holds every word of ``query``, the last
    used first: each with its best such message and the words around them."""
    phrase = re.sub(r"\s+", " ", str(query or "")).strip()[:MAX_QUERY_CHARS].rstrip()
    if len(phrase) < MIN_QUERY_CHARS:
        return []
    phrase = phrase.casefold()
    words = phrase.split(" ")
    best: OrderedDict[str, tuple] = OrderedDict()
    for part in _parts(db, uid):
        # The first hit fixes a chat's place. Only another part of a chat
        # already in the full list can still improve the answer we show.
        key = part["chat_id"]
        if len(best) >= RESULTS and key not in best:
            continue
        for turn_id, packed in part["turns"].items():
            try:
                position, question, answer = json.loads(zlib.decompress(packed))
            except (TypeError, ValueError, zlib.error):
                continue
            hit = _hit(turn_id, position, question, answer, phrase, words)
            if hit and (key not in best or hit[0] > best[key][0]):
                best[key] = (hit[0], {"bookmark_id": part["bookmark_id"], "chat_id": key, **hit[1]})
    return [found for _, found in best.values()]
