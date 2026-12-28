"""The user's earlier chats, for the AI that answers them: found over the whole
account by words and by time, and read. For consens' own agent
(agent_chat_search.py) and for a chat on the user's computer
(connect_chats.py), so both find the same.

Everything the sidebar lists is searched: chats, and the entries without one
(chat_text_search.SAVED). Never a temporary chat or one with Google data
(their content was consented to and routed for that chat alone): neither is in
the texts, and each chat that is named or read is looked at again as it stands
now. The path is the UID's. Nothing here writes to a chat.

What one search reads: the packs and the loose texts of the account (at most
every ten minutes, chat_text_search.CACHE_SECONDS), what was used since the
last one, and one document per chat it names.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import json
import re
import zlib

from firebase_admin import firestore
from google.cloud.firestore_v1.base_query import FieldFilter

from app.services import chat_text_packs, chat_text_search as texts

QUERY_CHARS = 200
WORDS_MOST = 12
KEY_RE = re.compile(rf"[0-9a-f]{{32}}|{texts.SAVED}[A-Za-z0-9_]{{1,100}}")
_PUNCTUATION = "\"'`.,;:!?()[]{}<>„“”‚‘’«»…"
_CHAT_FIELDS = ["status", "temporary", "google_data", "title", "turn_count", "latest_question", "created_at", "updated_at"]
_SAVED_FIELDS = ["title", "query", "timestamp", "chat_id"]
TURN_FIELDS = ("status", "question", "assistant_response", "consensus", "consensus_model", "execution_mode",
               "agent_settings", "agent_review", "created_at")
FINISHED = {"completed", "succeeded"}
# Read beyond the last messages, for those of them that were asked again.
SPARE = 3


class NoChat(ValueError):
    """There is no such chat for this account, or it keeps to itself."""


class GoogleChat(NoChat):
    pass


def words_of(query) -> list[str]:
    said = re.sub(r"\s+", " ", str(query or ""))[:QUERY_CHARS].casefold().split(" ")
    return list(dict.fromkeys(filter(None, (word.strip(_PUNCTUATION) for word in said))))[:WORDS_MOST]


def day(value) -> date | None:
    """``YYYY-MM-DD``, None where nothing is said. Raises ValueError."""
    value = str(value or "").strip()
    return date.fromisoformat(value) if value else None


def find(db, uid, query="", *, since=None, until=None, skip=0, most=10, leave_out="") -> dict:
    """``{"chats", "total", "missing"}``: the chats used between the days
    ``since`` and ``until`` whose words fit, last used first. Every word stands
    in one message of a chat or in its name (``whole``); only where no chat has
    that, those with some of them, the most first. ``missing``: which chats
    could not be searched (chat_text_packs.caught_up)."""
    missing, held = chat_text_packs.caught_up(db, uid)
    words = words_of(query)
    phrase = " ".join(words)
    chats: dict[str, list] = {}
    for part in texts.in_order(held or texts._held(db, uid)):
        chats.setdefault(texts.key_of(part), []).append(part)
    chats.pop(leave_out, None)
    first = datetime.combine(since, datetime.min.time(), timezone.utc) if since else None
    # The last day there is means no end.
    end = datetime.combine(until + timedelta(days=1), datetime.min.time(), timezone.utc) if until and until < date.max else None
    found = []
    for key, parts in chats.items():
        used = max(texts.moment(part["used"]) for part in parts)
        started = min((texts.moment(part["started"]) for part in parts if part["started"]), default=used)
        if (first and used < first) or (end and started >= end):
            continue
        hit = _best(parts, phrase, words) if words else (True, 0, None)
        if hit:
            found.append((*hit, used, key))
    if any(whole for whole, *_ in found):
        found = [one for one in found if one[0]]
    found.sort(key=lambda one: (one[1], one[3]), reverse=True)
    page = found[skip:skip + most]
    now = _as_it_stands(db, uid, [key for *_, key in page])
    named = []
    for whole, count, place, _, key in page:
        if key in now:
            named.append({**now[key], "whole": whole, "words": count, "first_question": _first_question(chats[key]),
                          **({"found": place} if place else {})})
    return {"chats": named, "total": len(found), "missing": missing}


def _messages(parts):
    for part in parts:
        for turn_id, packed in part["turns"].items():
            try:
                position, question, answer = json.loads(zlib.decompress(packed))
            except (TypeError, ValueError, zlib.error):
                continue
            yield turn_id, position, question, answer


def _best(parts, phrase, words):
    """``(whole, how many of the words, where)`` or None. Of a chat that has
    them all together every one counts the same."""
    title = next((part["title"] for part in parts if part["title"]), "").casefold()
    named = {word for word in words if word in title}
    seen, best = set(named), None
    for turn_id, position, question, answer in _messages(parts):
        said = f"{question}\n{answer}".casefold()
        here = {word for word in words if word in said}
        if not here:
            continue
        seen |= here
        rank = (len(here | named) == len(words), phrase in said, len(here), position)
        if best is None or rank > best[0]:
            best = rank, (turn_id, position, question, answer, here)
    if not seen:
        return None
    whole = len(named) == len(words) or (best is not None and best[0][0])
    place = None
    if best:
        turn_id, position, question, answer, here = best[1]
        _, hit = texts._hit(turn_id, position, question, answer, phrase, [word for word in words if word in here])
        place = {"message": position, "in": hit["place"], "text": hit["before"] + hit["match"] + hit["after"]}
    return whole, 0 if whole else len(seen), place


def _first_question(parts) -> str:
    return next((question for _, position, question, _ in _messages(parts) if position == 1), "")


def _as_it_stands(db, uid, keys) -> dict:
    """What is still there of ``keys`` and may be told, by its key."""
    from app.services.chat_store import ChatStore
    store, told = ChatStore(db), {}
    chats = [key for key in keys if not key.startswith(texts.SAVED)]
    if chats:
        for snapshot in db.get_all([store._chat_ref(uid, key) for key in chats], field_paths=_CHAT_FIELDS):
            chat = (snapshot.to_dict() or {}) if snapshot.exists else {}
            if texts.is_live(chat):
                told[snapshot.id] = _chat_told(snapshot.id, chat)
    saved = [texts._entries(db, uid).document(key[len(texts.SAVED):]) for key in keys if key.startswith(texts.SAVED)]
    if saved:
        for snapshot in db.get_all(saved, field_paths=_SAVED_FIELDS):
            entry = (snapshot.to_dict() or {}) if snapshot.exists else {}
            if snapshot.exists and not entry.get("chat_id"):
                # One of a chat has a copy of its last answer, and the chat decides who hears of that.
                key = f"{texts.SAVED}{snapshot.id}"
                told[key] = _saved_told(key, entry)
    return told


def _chat_told(key, chat) -> dict:
    return {"chat_id": key, "title": str(chat.get("title") or ""), "started": chat.get("created_at"),
            "last_used": chat.get("updated_at"), "messages": int(chat.get("turn_count") or 0),
            "latest_question": str(chat.get("latest_question") or "")}


def _saved_told(key, entry) -> dict:
    return {"chat_id": key, "title": str(entry.get("title") or entry.get("query") or ""), "started": entry.get("timestamp"),
            "last_used": entry.get("timestamp"), "messages": 1, "latest_question": str(entry.get("query") or "")}


def look(store, uid, key) -> dict:
    """The chat behind ``key`` as it stands now. Raises NoChat."""
    if not KEY_RE.fullmatch(key):
        raise NoChat("No such chat")
    if key.startswith(texts.SAVED):
        told = _as_it_stands(store.db, uid, [key]).get(key)
        if told is None:
            raise NoChat("No such chat")
        return told
    snapshot = store._chat_ref(uid, key).get()
    chat = (snapshot.to_dict() or {}) if snapshot.exists else {}
    if chat.get("google_data") and chat.get("status") == "active" and not chat.get("temporary"):
        raise GoogleChat("Google data")
    if not texts.is_live(chat):
        raise NoChat("No such chat")
    return _chat_told(key, chat)


def saved_message(store, uid, key) -> dict:
    """The one message of an entry without a chat, as a turn."""
    snapshot = texts._entries(store.db, uid).document(key[len(texts.SAVED):]).get()
    entry = (snapshot.to_dict() or {}) if snapshot.exists else {}
    if not entry or entry.get("chat_id"):
        raise NoChat("No such chat")
    return {"position": 1, "status": "completed", "question": entry.get("query"),
            "consensus": chat_text_packs.saved_answer(entry), "created_at": entry.get("timestamp")}


def read(store, uid, key, *, message=None, last=5) -> tuple[dict, list[dict]]:
    """The chat and its message number ``message``, else its ``last`` ones."""
    chat = look(store, uid, key)
    if key.startswith(texts.SAVED):
        return chat, [saved_message(store, uid, key)] if message in (None, 1) else []
    kept = store._chat_ref(uid, key).collection("turns")
    query = (kept.order_by("position", direction=firestore.Query.DESCENDING) if message is None
             else kept.where(filter=FieldFilter("position", "==", message)))
    found = [snapshot.to_dict() or {} for snapshot in query.select([*TURN_FIELDS, "position", "replaced_by"]).limit(last + SPARE).stream()]
    # A failed message that was asked again is no part of the chat any more (chat_store.create_turn).
    return chat, [turn for turn in found if not turn.get("replaced_by")][:last][::-1]
