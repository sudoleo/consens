"""The texts of all of an account's chats, in few documents (chat_text_search.py).

A search reads everything that is kept for it. One small document per chat
would make that a read per chat, so what has been lying a while is put together
in packs of up to PACK_BYTES, ``users/{uid}/chat_texts/pack-{…}`` with
``turns.{part}``: 1,000 chats are about ten reads then.

``caught_up`` is where the account's own agent asks (account_chats.py). It
brings in what the texts lack: chats from before they were kept, entries
without a chat, chats that came from elsewhere. It goes through the sidebar's
entries once, from the oldest on, and remembers how far it is
(``chat_texts/state``): each later time only what was used since. Nothing runs
for an account that never asks, and no model is involved.

A chat that is deleted, or gets Google data, while it is being packed: the
transaction that writes the pack reads the chat, and what goes takes its text
out of the packs afterwards (chat_text_search.delete_for_chat).
"""
from __future__ import annotations

from concurrent.futures import Future, ThreadPoolExecutor
from concurrent.futures import TimeoutError as Unfinished
from datetime import datetime
import logging
import re
import threading
import uuid

from firebase_admin import firestore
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
_CHAT_ID = re.compile(r"[0-9a-f]{32}")
_ENTRY_FIELDS = ("chat_id", "title", "query", "timestamp", texts.INDEXED_FIELD)

_sweeps = ThreadPoolExecutor(max_workers=2, thread_name_prefix="chat-text-sweep")
_reads = ThreadPoolExecutor(max_workers=READERS, thread_name_prefix="chat-text-read")
_lock = threading.Lock()
_running: dict[str, Future] = {}


def caught_up(db, uid, *, wait=WAIT_SECONDS) -> bool:
    """Whether the texts are all there now. One that takes longer than
    ``wait`` goes on by itself; whoever asks again finds more."""
    with _lock:
        sweep = _running.get(uid)
        if sweep is None:
            sweep = _running[uid] = _sweeps.submit(_sweep, db, uid)
    try:
        return sweep.result(timeout=wait)
    except Unfinished:
        return False


def _sweep(db, uid) -> bool:
    try:
        _catch_up(db, uid)
        _pack_loose(db, uid)
        return True
    except Exception as exc:
        logging.warning("Chat texts not caught up category=%s", safe_exception(exc))
        return False
    finally:
        with _lock:
            _running.pop(uid, None)


def _catch_up(db, uid) -> None:
    state = texts._texts(db, uid).document(STATE).get().to_dict() or {}
    after = (state["until"], state["until_id"]) if isinstance(state.get("until"), datetime) else None
    known = None
    while True:
        query = texts._entries(db, uid).select(_ENTRY_FIELDS).order_by("timestamp").order_by(FieldPath.document_id())
        if after:
            query = query.start_after({"timestamp": after[0], FieldPath.document_id(): after[1]})
        page = [(snapshot.id, snapshot.to_dict() or {}) for snapshot in query.limit(PAGE).stream()]
        # What is no time sorts behind all times and could not be gone on from.
        page = [(entry_id, entry) for entry_id, entry in page if isinstance(entry.get("timestamp"), datetime)]
        if not page:
            return
        if known is None:
            parts = texts._parts(db, uid)
            known = {texts.key_of(part) for part in parts if part["title"]}
            whole = {texts.key_of(part) for part in parts if part["whole"]}
        after = (page[-1][1]["timestamp"], page[-1][0])
        _keep(db, uid, _missing(db, uid, page, known, whole), after)
        if len(page) < PAGE:
            return


def _missing(db, uid, page, known, whole):
    """The rows of ``page`` the texts lack: (key, {part: row})."""
    unread, saved = [], []
    for entry_id, entry in page:
        chat_id = str(entry.get("chat_id") or "")
        if not _CHAT_ID.fullmatch(chat_id):
            saved.append(entry_id)
        elif chat_id in whole:
            continue
        elif entry.get(texts.INDEXED_FIELD) != texts.INDEX_VERSION:
            unread.append((chat_id, entry_id, True))
        elif chat_id not in known:
            # Its words are there, written before the name stood with them.
            unread.append((chat_id, entry_id, False))

    def chat(one):
        chat_id, entry_id, with_words = one
        return chat_id, _chat_rows(db, uid, chat_id, entry_id) if with_words else {
            f"{chat_id}-0": {"chat_id": chat_id, "bookmark_id": entry_id, "turns": {}}}

    yield from _reads.map(chat, unread)
    for start in range(0, len(saved), SAVED_AT_ONCE):
        refs = [texts._entries(db, uid).document(entry_id) for entry_id in saved[start:start + SAVED_AT_ONCE]]
        for snapshot in db.get_all(refs):
            if snapshot.exists:
                yield _saved_rows(snapshot.id, snapshot.to_dict() or {})


def _chat_rows(db, uid, chat_id, entry_id) -> dict:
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


def _keep(db, uid, found, after) -> None:
    """Write what was ``found``, as much as fits at a time, and with the last
    of it how far the entries are read (``after``)."""
    batch, size, count = {}, 0, 0
    for key, rows in found:
        for part_id, row in rows.items():
            weight = texts._size(row)
            if batch and (size + weight > PACK_BYTES or count >= PACK_PARTS):
                _write(db, uid, batch)
                batch, size, count = {}, 0, 0
            batch.setdefault(key, {})[part_id] = row
            size, count = size + weight, count + 1
    _write(db, uid, batch, after)


def _write(db, uid, batch, after=None) -> None:
    """``batch``: {key: {part: row}}."""
    from app.services.chat_store import ChatStore
    store, kept = ChatStore(db), texts._texts(db, uid)
    keys = list(batch)

    def write(tx):
        persistence_guard.ensure_account_write_allowed(uid=uid, db=db, transaction=tx)
        refs = {key: texts._entries(db, uid).document(key[len(texts.SAVED):]) if key.startswith(texts.SAVED)
                else store._chat_ref(uid, key) for key in keys}
        now = {snapshot.reference.path: snapshot for snapshot in db.get_all(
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
        if after:
            tx.set(kept.document(STATE), {"until": after[0], "until_id": after[1]})
        return rows

    with texts._lock:
        seen = texts._changes
    rows = store._transaction(write)
    if rows:
        texts._hold(uid, seen, rows)


def _pack(rows) -> dict:
    return {"pack": True, "chat_ids": sorted({texts.key_of(row) for row in rows.values()}), "turns": rows,
            "updated_at": firestore.SERVER_TIMESTAMP}


def _pack_loose(db, uid) -> None:
    """Put the older loose documents together once there are many of them."""
    from app.services.chat_store import ChatStore
    texts._parts(db, uid)
    with texts._lock:
        held = texts._cache.get(uid)
        loose = list(held["loose"]) if held else []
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
        if texts._cache.get(uid) is held:
            held["loose"] = loose[:LOOSE_KEPT]
