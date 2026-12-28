"""The texts of all of an account's chats, in few documents (chat_text_search.py).

A search reads everything that is kept for it. One small document per chat
would make that a read per chat, so what has been lying a while is put together
in packs of up to PACK_BYTES, ``users/{uid}/chat_texts/pack-{…}`` with
``turns.{part}``: 1,000 chats are about ten reads then.

``caught_up`` is where the account's own agent asks (account_chats.py). It
brings in what the texts lack: chats from before they were kept, entries
without a chat, chats that came from elsewhere. It goes through the sidebar's
entries once, from the oldest on, and remembers how far it is
(``chat_texts/state``): each later time only what was used since. A chat that
cannot be read holds up no other: it is tried again after AGAIN. Nothing runs
for an account that never asks, and no model is involved.

A chat that is deleted, or gets Google data, while it is being packed: the
transaction that writes the pack reads the chat, and what goes takes its text
out of the packs afterwards (chat_text_search.delete_for_chat).
"""
from __future__ import annotations

from concurrent.futures import Future, ThreadPoolExecutor
from concurrent.futures import TimeoutError as Unfinished
from datetime import datetime, timedelta, timezone
import logging
import re
import threading
import time
import uuid

from firebase_admin import firestore
from google.cloud.firestore_v1.base_query import FieldFilter
from google.cloud.firestore_v1.field_path import FieldPath

from app.core.observability import safe_exception
from app.services import chat_text_search as texts, persistence_guard
from app.services.chat_export import bookmark_turns

STATE = "state"
# A document holds 1 MiB with the names of its fields; one part can be large.
PACK_BYTES = 700_000
PACK_PARTS = 400
# From so many loose documents on the older ones are packed.
LOOSE_MOST = 60
LOOSE_KEPT = 10
# So few that came in at once stay loose until then.
PACK_LEAST = 20
# Entries looked at in one go, and how many of them hold their texts
# themselves (up to 750 kB) at a time.
PAGE = 100
SAVED_AT_ONCE = 10
READERS = 8
WAIT_SECONDS = 20
# So many searches of one account wait for a sweep, each of them in a thread of the server.
WAITERS = 3
# When one that could not be read is tried again, the last for good.
AGAIN = (timedelta(minutes=1), timedelta(hours=1), timedelta(days=1))
# After a sweep that failed as a whole, for the database is away. So it is
# where more than this many of a page and half of it cannot be read.
PAUSE_SECONDS = 30
FAILURES = 4
# After so many sweeps that ended like this it is the chats, not the database:
# each is then left by itself, and what comes after them is read.
OUTAGES = 3
# What the texts lack: nothing, what the next search has, and what it has not either.
ALL, LATER, SOME = "", "later", "some"
_CHAT_ID = re.compile(r"[0-9a-f]{32}")
_ENTRY_FIELDS = ("chat_id", "title", "query", "timestamp", texts.INDEXED_FIELD)
_FIRST = datetime(1970, 1, 1, tzinfo=timezone.utc)

_sweeps = ThreadPoolExecutor(max_workers=4, thread_name_prefix="chat-text-sweep")
_reads = ThreadPoolExecutor(max_workers=READERS, thread_name_prefix="chat-text-read")
_lock = threading.Lock()
_running: dict[str, Future] = {}
_waiting: dict[str, int] = {}
_paused: dict[str, float] = {}


def caught_up(db, uid, *, wait=WAIT_SECONDS):
    """``(ALL, LATER or SOME, the texts)``: the second as
    chat_text_search._held returns them, None where they are still to be read.
    A sweep that takes longer than ``wait`` goes on by itself; whoever asks
    again finds more."""
    with _lock:
        sweep = _running.get(uid)
        paused = _paused.get(uid, 0) > time.monotonic()
    if sweep is None:
        if paused:
            return LATER, None
        try:
            state = _state(db, uid)
            page = _page(db, uid, state)
            held = texts._held(db, uid)
        except Exception as exc:
            return _failed(uid, exc)
        if not page and not _due(state) and len(held["loose"]) <= LOOSE_MOST:
            return _lacks(state, held), held
        with _lock:
            sweep = _running.get(uid)
            if sweep is None:
                sweep = _running[uid] = _sweeps.submit(_sweep, db, uid, state, page, held)
    with _lock:
        if _waiting.get(uid, 0) >= WAITERS:
            return LATER, None
        _waiting[uid] = _waiting.get(uid, 0) + 1
    try:
        return sweep.result(timeout=wait)
    except Unfinished:
        return LATER, None
    finally:
        with _lock:
            _waiting[uid] -= 1
            if not _waiting[uid]:
                del _waiting[uid]


def _failed(uid, exc):
    logging.warning("Chat texts not caught up category=%s", safe_exception(exc))
    with _lock:
        now = time.monotonic()
        for old in [old for old, until in _paused.items() if until <= now]:
            del _paused[old]
        _paused[uid] = now + PAUSE_SECONDS
    return LATER, None


def _due(state) -> list:
    now = datetime.now(timezone.utc)
    return [entry_id for entry_id, one in state["left"].items() if one["at"] + AGAIN[min(one["tries"], len(AGAIN)) - 1] <= now]


def _lacks(state, held) -> str:
    if any(one["tries"] == 1 for one in state["left"].values()):
        return LATER
    return SOME if state["left"] or held["cut"] else ALL


def _sweep(db, uid, state, page, held):
    try:
        if (now := _state(db, uid)) != state:
            # Another one ended since that was read.
            state, page, held = now, _page(db, uid, now), texts._held(db, uid)
        _catch_up(db, uid, state, page, held)
        _pack_loose(db, uid, held)
        return _lacks(state, held), held
    except Exception as exc:
        return _failed(uid, exc)
    finally:
        with _lock:
            _running.pop(uid, None)


def _state(db, uid) -> dict:
    """``after``: up to which entry all is in the texts. ``left``: the entries
    before it that could not be read, with how often and when that was tried.
    ``outages``: how many sweeps in a row gave up on the page after it."""
    kept = texts._texts(db, uid).document(STATE).get().to_dict() or {}
    left = kept.get("left") if isinstance(kept.get("left"), dict) else {}
    return {"after": (kept["until"], kept["until_id"]) if isinstance(kept.get("until"), datetime) else None,
            "left": dict(left), "outages": int(kept.get("outages") or 0)}


def _page(db, uid, state) -> list:
    # Only what has a time: Firestore compares within one type.
    query = (texts._entries(db, uid).where(filter=FieldFilter("timestamp", ">=", _FIRST)).select(_ENTRY_FIELDS)
             .order_by("timestamp").order_by(FieldPath.document_id()))
    if state["after"]:
        query = query.start_after({"timestamp": state["after"][0], FieldPath.document_id(): state["after"][1]})
    return [(snapshot.id, snapshot.to_dict() or {}) for snapshot in query.limit(PAGE).stream()]


def _catch_up(db, uid, state, page, held) -> None:
    parts = texts.in_order(held)
    known = {texts.key_of(part) for part in parts if part["title"]}
    whole = {texts.key_of(part) for part in parts if part["whole"]}
    again = _due(state)
    if again:
        entries = db.get_all([texts._entries(db, uid).document(entry_id) for entry_id in again], field_paths=_ENTRY_FIELDS)
        _keep(db, uid, _missing(db, uid, [(one.id, one.to_dict() or {}) for one in entries if one.exists], known, whole), state, held, again)
    while page:
        state["after"] = (page[-1][1]["timestamp"], page[-1][0])
        _keep(db, uid, _missing(db, uid, page, known, whole), state, held)
        page = _page(db, uid, state) if len(page) == PAGE else []


def _missing(db, uid, page, known, whole):
    """The rows of ``page`` the texts lack: (the entry, key, {part: row}), None
    for the last two where it could not be read."""
    unread, saved = [], []
    for entry_id, entry in page:
        chat_id = str(entry.get("chat_id") or "")
        if not _CHAT_ID.fullmatch(chat_id):
            saved.append(entry_id)
        elif chat_id in whole:
            continue
        elif entry.get(texts.INDEXED_FIELD) != texts.INDEX_VERSION:
            unread.append((entry_id, chat_id, True))
        elif chat_id not in known:
            # Its words are there, written before the name stood with them.
            unread.append((entry_id, chat_id, False))

    def tried(entry_id, read):
        try:
            return entry_id, *read()
        except Exception as exc:
            logging.warning("Chat text not read category=%s", safe_exception(exc))
            return entry_id, None, None

    def chat(one):
        entry_id, chat_id, with_words = one
        return tried(entry_id, lambda: (chat_id, _chat_rows(db, uid, chat_id, entry_id) if with_words else {
            f"{chat_id}-0": {"chat_id": chat_id, "bookmark_id": entry_id, "turns": {}}}))

    yield from _reads.map(chat, unread)
    for start in range(0, len(saved), SAVED_AT_ONCE):
        refs = [texts._entries(db, uid).document(entry_id) for entry_id in saved[start:start + SAVED_AT_ONCE]]
        for snapshot in db.get_all(refs):
            if snapshot.exists:
                yield tried(snapshot.id, lambda: _saved_rows(snapshot.id, snapshot.to_dict() or {}))


def _chat_rows(db, uid, chat_id, entry_id) -> dict:
    from app.services.chat_store import ChatStore
    chat = ChatStore(db)._chat_ref(uid, chat_id).get(field_paths=["status", "temporary", "google_data"])
    if not texts.is_live((chat.to_dict() or {}) if chat.exists else {}):
        return {}
    rows = {f"{chat_id}-0": {"chat_id": chat_id, "bookmark_id": entry_id, "whole": True, "turns": {}}}
    for turns in texts.whole_chat(db, uid, chat_id):
        for turn in turns:
            packed = texts._packed(turn)
            if packed is not None:
                part = f"{chat_id}-{max(0, int(turn.get('position') or 1) - 1) // texts.TURNS_PER_PART}"
                rows.setdefault(part, {"chat_id": chat_id, "bookmark_id": entry_id, "turns": {}})["turns"][str(turn["id"])] = packed
    for row in rows.values():
        while texts._size(row) > PACK_BYTES:
            row["turns"].popitem()
    return rows


def saved_answer(entry) -> str:
    """All that was answered in an entry without a chat, as one text."""
    [turn] = bookmark_turns(entry)
    said = [("", turn["consensus"])] if turn["consensus"] else []
    said += [(answer["model_label"] or provider, answer["answer"]) for provider, answer in turn["model_answers"].items() if answer["answer"]]
    return "\n\n".join(f"### {name}\n\n{text}" if name else str(text) for name, text in said)


def _saved_rows(entry_id, entry):
    row = {"chat_id": "", "bookmark_id": entry_id, "title": str(entry.get("title") or entry.get("query") or "")[:200],
           "started": entry.get("timestamp"), "used": entry.get("timestamp"), "turns": {}}
    packed = texts._packed({"position": 1, "question": entry.get("query"), "consensus": saved_answer(entry)})
    if packed is not None:
        row["turns"]["saved"] = packed
    return texts.key_of(row), {f"{texts.key_of(row)}-0": row}


def _keep(db, uid, found, state, held, again=()) -> None:
    """Write what was ``found``, as much as fits at a time, and with the last
    of it the ``state``. ``again``: the entries that were tried before."""
    batch, size, count, seen, failed = {}, 0, 0, set(), set()
    for entry_id, key, rows in found:
        seen.add(entry_id)
        if key is None:
            failed.add(entry_id)
            continue
        for part_id, row in rows.items():
            weight = texts._size(row)
            if batch and (size + weight > PACK_BYTES or count >= PACK_PARTS):
                _write(db, uid, batch, held)
                batch, size, count = {}, 0, 0
            batch.setdefault(key, {})[part_id] = row
            size, count = size + weight, count + 1
    if not again and len(failed) > max(FAILURES, len(seen) / 2) and state["outages"] < OUTAGES:
        _count_outage(db, uid, state["outages"] + 1)
        raise RuntimeError("The chats cannot be read")
    for entry_id in {*again, *seen}:
        before = state["left"].pop(entry_id, {"tries": 0})
        if entry_id in failed:
            state["left"][entry_id] = {"tries": before["tries"] + 1, "at": datetime.now(timezone.utc)}
    _write(db, uid, batch, held, state)


def _count_outage(db, uid, outages) -> None:
    from app.services.chat_store import ChatStore

    def write(tx):
        persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        tx.set(texts._texts(db, uid).document(STATE), {"outages": outages}, merge=True)
    ChatStore(db)._transaction(write)


def forget_entry(db, uid, entry_id) -> None:
    """The id of an old entry is made from its question, so it goes with it."""
    ref = texts._texts(db, uid).document(STATE)
    kept, changes = ref.get().to_dict() or {}, {}
    if kept.get("until_id") == entry_id:
        # The first id there is: what has the same time is looked at again.
        changes["until_id"] = "0"
    if entry_id in (kept.get("left") or {}):
        changes[FieldPath("left", entry_id).to_api_repr()] = firestore.DELETE_FIELD
    if changes:
        ref.update(changes)


def _write(db, uid, batch, held, state=None) -> None:
    """``batch``: {key: {part: row}}."""
    from app.services.chat_store import ChatStore
    store, kept = ChatStore(db), texts._texts(db, uid)
    keys = list(batch)

    def write(tx):
        persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        refs = {key: texts._entries(db, uid).document(key[len(texts.SAVED):]) if key.startswith(texts.SAVED)
                else store._chat_ref(uid, key) for key in keys}
        now = {} if not refs else {snapshot.reference.path: snapshot for snapshot in db.get_all(
            list(refs.values()), field_paths=["status", "temporary", "google_data", "title", "created_at", "updated_at", "chat_id"], transaction=tx)}
        rows = {}
        for key in keys:
            snapshot = now[refs[key].path]
            chat = (snapshot.to_dict() or {}) if snapshot.exists else {}
            if key.startswith(texts.SAVED):
                rows.update(batch[key] if snapshot.exists and not chat.get("chat_id") else {})
            elif texts.is_live(chat):
                rows.update({part_id: {**row, **texts.about(chat)} for part_id, row in batch[key].items()})
        if len(rows) >= PACK_LEAST or sum(map(texts._size, rows.values())) > PACK_BYTES // 2:
            tx.set(kept.document(f"pack-{uuid.uuid4().hex}"), _pack(rows))
        else:
            for part_id, row in rows.items():
                # A merge with an empty map would empty the one that is there.
                row = {name: value for name, value in row.items() if name != "turns" or value}
                tx.set(kept.document(part_id), {**row, "updated_at": firestore.SERVER_TIMESTAMP}, merge=True)
        if state and state["after"]:
            tx.set(kept.document(STATE), {"until": state["after"][0], "until_id": state["after"][1], "left": state["left"]})
        return rows

    with texts._lock:
        seen = texts._changes
    rows = store._transaction(write)
    if rows:
        texts._hold(uid, seen, rows, held)


def _pack(rows) -> dict:
    return {"pack": True, "chat_ids": sorted({texts.key_of(row) for row in rows.values()}), "turns": rows,
            "updated_at": firestore.SERVER_TIMESTAMP}


def _pack_loose(db, uid, held) -> None:
    """Put the older loose documents together once there are many of them."""
    from app.services.chat_store import ChatStore
    with texts._lock:
        loose = list(held["loose"])
        sizes = {part_id: texts._size(held["parts"].get(part_id)) for part_id in loose}
    if len(loose) <= LOOSE_MOST:
        return
    store, kept, group, size = ChatStore(db), texts._texts(db, uid), [], 0

    def move(part_ids):
        def write(tx):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
            found = [snapshot for snapshot in db.get_all([kept.document(part_id) for part_id in part_ids], transaction=tx) if snapshot.exists]
            rows = {}
            for snapshot in found:
                row = texts.loose_row(snapshot.to_dict() or {})
                rows[snapshot.id] = {name: value for name, value in row.items() if name != "updated_at"}
                rows[snapshot.id]["chat_id"] = str(row.get("chat_id") or "")
            if rows:
                tx.set(kept.document(f"pack-{uuid.uuid4().hex}"), _pack(rows))
                for snapshot in found:
                    tx.delete(snapshot.reference)
        store._transaction(write)

    for part_id in loose[LOOSE_KEPT:]:
        if group and (size + sizes[part_id] > PACK_BYTES or len(group) >= PACK_PARTS):
            move(group)
            group, size = [], 0
        group.append(part_id)
        size += sizes[part_id]
    move(group)
    with texts._lock:
        held["loose"] = loose[:LOOSE_KEPT]
