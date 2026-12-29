"""The words of a chat, kept small, so the sidebar's search finds them.

Firestore has no text search, and reading every message of an account for
each search would cost thousands of reads. So the question and the answer's
plain text of each message also stand, compressed, in
``users/{uid}/chat_texts/{chat_id}-{part}`` (TURNS_PER_PART messages each): a
search reads one small document per chat, once per CACHE_SECONDS. Beside them
lie packs, each with the texts of many chats in one document
(chat_text_packs.py): what is not in a pack is loose.

It is written after the answer is saved (``later``). A chat from before it
existed comes in when it is opened (bookmarks.py load_bookmark_conversation) or
when the account's agent looks for earlier chats (chat_text_packs.caught_up):
never by a job over all accounts.

Neither a temporary chat nor one with Google data is in it: the first leaves
nothing behind, the content of the second stays in its own messages. A chat
that becomes one loses its text with the Google marker. The text goes with its
chat (ChatStore._purge_chat) and with the account.
"""
from __future__ import annotations

from collections import OrderedDict
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime, timezone
import json
import logging
import re
import threading
import time
import zlib

from firebase_admin import firestore
from google.cloud.firestore_v1.base_query import FieldFilter
from google.cloud.firestore_v1.field_path import FieldPath

from app.core.observability import safe_exception
from app.services import persistence_guard
from app.services.public_markdown import markdown_to_plaintext

COLLECTION = "chat_texts"
# On a chat's sidebar entry: every message of it is in here.
INDEXED_FIELD = "text_indexed"
INDEX_VERSION = 1
TURNS_PER_PART = 20
# An entry of the sidebar without a chat holds its texts itself (compared
# answers, and everything from before chats were saved). It goes by this and
# its id where a chat goes by its own.
SAVED = "saved_"
QUESTION_CHARS = 8_000
ANSWER_CHARS = 40_000
# The newest documents a search reads, loose ones and packs, and how much of
# them. The oldest of an account beyond that are not found.
MAX_DOCUMENTS = 600
MAX_BYTES = 32 * 1024 * 1024
RESULTS = 100
# chat_store.MAX_TURNS_PER_CHAT, which imports this module.
MAX_TURNS_PER_CHAT = 500
MIN_QUERY_CHARS = 3
MAX_QUERY_CHARS = 200
BEFORE_CHARS = 32
AFTER_CHARS = 90
# One process serves the app: what it writes and deletes it also changes here.
# Only what another one writes, as during a deploy, waits this long.
CACHE_SECONDS = 3600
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


def key_of(part):
    """What the texts of one chat, or of one entry without a chat, go by."""
    return part["chat_id"] or f"{SAVED}{part['bookmark_id']}"


def is_live(chat) -> bool:
    """Whether another chat may be told of this one at all."""
    return chat.get("status") == "active" and not chat.get("temporary") and not chat.get("google_data")


def about(chat) -> dict:
    """What stands with a chat's texts, from its document."""
    return {"title": str(chat.get("title") or ""), "started": chat.get("created_at"), "used": chat.get("updated_at")}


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
        if not is_live(chat):
            return None
        rows = {part: {"chat_id": chat_id, "bookmark_id": bookmark_id, **about(chat), "turns": texts}
                for part, texts in parts.items()}
        for part, row in rows.items():
            tx.set(_texts(db, uid).document(part), {**row, "updated_at": firestore.SERVER_TIMESTAMP}, merge=True)
        return rows

    with _lock:
        seen = _changes
    rows = store._transaction(write)
    if rows is None:
        delete_for_chat(db, uid, chat_id)
        return False
    _hold(uid, seen, rows)
    return True


def _hold(uid, seen, rows, held=None) -> None:
    """The cache learns what was just written, and so does ``held``, which one
    search goes on with, in the cache or not: that search asks each chat it
    names whether it is still there. ``seen``: _changes before that."""
    global _changes
    with _lock:
        _changes += 1
        kept = _cache.get(uid)
        if kept and seen != _changes - 1:
            # Commit order need not match lock order. In particular a
            # deletion may have already purged the just-written words.
            _cache.pop(uid)
        elif kept:
            _learn(kept, rows)
            _trim_cache()
        if held is not None and held is not _cache.get(uid):
            _learn(held, rows)


def _learn(held, rows) -> None:
    """Under _lock. The same rows a second time change nothing."""
    for part_id, row in rows.items():
        before = _size(held["parts"].get(part_id))
        _take(held["parts"], part_id, row, newer=True)
        held["size"] += _size(held["parts"][part_id]) - before
    for key, title in {key_of(row): row["title"] for row in rows.values() if row.get("title")}.items():
        _name(held["parts"], key, title)


def _size(part) -> int:
    return sum(map(len, part["turns"].values())) if part else 0


def _take(parts, part_id, row, *, newer=False) -> None:
    """Put ``row`` with what is known of this part already; of a message in
    both the ``newer`` one stands."""
    row = {"chat_id": str(row.get("chat_id") or ""), "bookmark_id": str(row.get("bookmark_id") or ""),
           "title": str(row.get("title") or ""), "started": row.get("started"), "used": row.get("used"),
           "whole": row.get("whole") is True, "turns": row["turns"] if isinstance(row.get("turns"), dict) else {}}
    known = parts.get(part_id)
    if known is None:
        parts[part_id] = row
        return
    first, second = (row, known) if newer else (known, row)
    parts[part_id] = {**{name: first[name] or second[name] for name in row}, "turns": {**second["turns"], **first["turns"]},
                      "used": max(filter(None, (first["used"], second["used"])), default=None)}


def _name(parts, key, title) -> None:
    for part in parts.values():
        if key_of(part) == key:
            part["title"] = title


def rename(db, uid, bookmark_id, chat_id, title) -> None:
    """Beside the request: a search goes by the name the chat has now."""
    from app.services.chat_store import ChatStore
    store = ChatStore(db)
    row = {"chat_id": chat_id, "bookmark_id": bookmark_id, "title": title}

    def write(tx):
        persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        if chat_id:
            chat = store._chat_ref(uid, chat_id).get(transaction=tx).to_dict() or {}
            if not is_live(chat) or chat.get("title") != title:
                return None
        else:
            current = _entries(db, uid).document(bookmark_id).get(transaction=tx).to_dict() or {}
            if current.get("title") != title:
                return None
        tx.set(_texts(db, uid).document(f"{key_of(row)}-0"), {**row, "updated_at": firestore.SERVER_TIMESTAMP}, merge=True)
        return {f"{key_of(row)}-0": row}

    def run():
        try:
            with _lock:
                seen = _changes
            rows = store._transaction(write)
            if rows:
                _hold(uid, seen, rows)
        except Exception as exc:
            logging.warning("Chat name not indexed category=%s", safe_exception(exc))
    _writes.submit(run)


def _entries(db, uid):
    return db.collection("users").document(uid).collection("bookmarks")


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


def whole_chat(db, uid, chat_id):
    """Every finished message of a chat, page by page."""
    from app.services.chat_store import ChatStore, turn_detail
    store, cursor = ChatStore(db), ""
    while True:
        page = store._list_turn_snapshots(
            uid, chat_id, limit=TURNS_PER_PART * 2, cursor=cursor, checked=True,
            fields=("question", "consensus", "assistant_response", "execution_mode", "status"))
        turns = [turn_detail(snapshot.id, snapshot.to_dict(), {}) for snapshot in page["snapshots"]]
        yield [turn for turn in turns if turn.get("status") in {"completed", "failed"}]
        cursor = page["next_cursor"] or ""
        if not cursor:
            return


def later_whole(db, uid, chat_id, bookmark_id, entry_ref):
    """Read and index every message of a chat beside the request, once at a
    time: whoever opens it has only its last page read."""
    with _lock:
        if (uid, chat_id) in _indexing:
            return
        _indexing.add((uid, chat_id))

    def run():
        try:
            for turns in whole_chat(db, uid, chat_id):
                if turns and not index_turns(db, uid, chat_id, bookmark_id, turns):
                    break
            entry_ref.update({INDEXED_FIELD: INDEX_VERSION})
        except Exception as exc:
            logging.warning("Chat text not indexed category=%s", safe_exception(exc))
        finally:
            with _lock:
                _indexing.discard((uid, chat_id))
    _writes.submit(run)


def _unpack(key) -> dict:
    """The change that takes a chat out of a pack."""
    parts = MAX_TURNS_PER_CHAT // TURNS_PER_PART if not key.startswith(SAVED) else 1
    return {"chat_ids": firestore.ArrayRemove([key]),
            **{FieldPath("turns", f"{key}-{part}").to_api_repr(): firestore.DELETE_FIELD for part in range(parts)}}


def _packs_with(db, uid, key):
    return _texts(db, uid).where(filter=FieldFilter("chat_ids", "array_contains", key)).select(["chat_ids"])


def remove_on_google_mark(db, uid, chat_id, tx, turn_count):
    # The marker can outlive a failed request that never saves an answer.
    # Part ids follow the chat's turn count, read in the same transaction.
    packs = [snapshot.reference for snapshot in _packs_with(db, uid, chat_id).stream(transaction=tx)]
    # One more than the count needs: the name can stand where no message does.
    for position in range(0, turn_count + 1, TURNS_PER_PART):
        tx.delete(_texts(db, uid).document(f"{chat_id}-{position // TURNS_PER_PART}"))
    for ref in packs:
        tx.update(ref, _unpack(chat_id))


def delete_for_chat(db, uid, key) -> None:
    """``key``: a chat's id, or that of an entry without one (key_of)."""
    chat_id, bookmark_id = ("", key[len(SAVED):]) if key.startswith(SAVED) else (key, "")
    # First the loose ones: what is packed meanwhile is found in its pack.
    if chat_id:
        for snapshot in _texts(db, uid).where(filter=FieldFilter("chat_id", "==", chat_id)).stream():
            snapshot.reference.delete()
    elif bookmark_id:
        _texts(db, uid).document(f"{key}-0").delete()
    for snapshot in _packs_with(db, uid, key).stream():
        snapshot.reference.update(_unpack(key))
    forget_chat(uid, key)


def forget_chat(uid, key):
    global _changes
    with _lock:
        _changes += 1
        held = _cache.get(uid)
        if held:
            for part in [name for name, data in held["parts"].items() if key_of(data) == key]:
                held["size"] -= _size(held["parts"].pop(part))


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


def in_order(held) -> list[dict]:
    """The parts of what ``_held`` returned, the last used chat first."""
    with _lock:
        return sorted(held["parts"].values(), key=lambda part: moment(part["used"]), reverse=True)


def _parts(db, uid):
    return in_order(_held(db, uid))


def _held(db, uid) -> dict:
    """The account's texts: ``parts`` by their id, which of them are ``loose``
    documents, their ``size``, and whether there is more than was read
    (``cut``). What is too large to keep is read by each search, once."""
    with _lock:
        held = _cache.get(uid)
        if held and held["until"] > time.monotonic():
            _cache.move_to_end(uid)
            return held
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
    parts, names, loose, count, weight = {}, {}, [], 0, 0
    query = _texts(db, uid).order_by("updated_at", direction=firestore.Query.DESCENDING).limit(MAX_DOCUMENTS)
    for snapshot in query.stream():
        data = snapshot.to_dict() or {}
        if data.get("pack") is True:
            rows = data.get("turns") if isinstance(data.get("turns"), dict) else {}
        else:
            loose.append(snapshot.id)
            rows = {snapshot.id: loose_row(data)}
        for part_id, row in rows.items():
            _take(parts, part_id, row)
            weight += _size(parts[part_id])
            if row.get("title"):
                names.setdefault(key_of(parts[part_id]), str(row["title"]))
        count += 1
        if weight > MAX_BYTES:
            break
    for part in parts.values():
        part["title"] = names.get(key_of(part), "")
    held = {"until": time.monotonic() + CACHE_SECONDS, "parts": parts, "size": sum(map(_size, parts.values())), "loose": loose,
            "cut": count >= MAX_DOCUMENTS or weight > MAX_BYTES}
    with _lock:
        # Something was written or deleted while this was read: used once, not kept.
        if seen == _changes and held["size"] <= CACHE_BYTES:
            _cache[uid] = held
            _cache.move_to_end(uid)
            _trim_cache()
    return held


def loose_row(data) -> dict:
    # One written before its chat's times stood with it has only its own.
    return {**data, "used": data.get("used") or data.get("updated_at")}


def moment(value) -> datetime:
    return value if isinstance(value, datetime) else datetime.min.replace(tzinfo=timezone.utc)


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
        if not part["chat_id"]:
            # The sidebar opens a hit at its message, and an entry without a chat has none.
            continue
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
