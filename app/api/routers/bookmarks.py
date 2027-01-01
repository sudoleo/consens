from __future__ import annotations

import re
import base64
import hashlib
import hmac
import json
import logging
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Annotated, Literal
from firebase_admin import firestore
from google.cloud.firestore_v1.base_query import FieldFilter
from google.cloud.firestore_v1.field_path import FieldPath
from fastapi import APIRouter, BackgroundTasks, Request, Response, Body, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictStr

from app.core import config as cfg
from app.core.observability import safe_exception
from app.core.rate_limit import (
    ApiUidRateLimitExceeded,
    api_uid_limiter,
    limiter,
)
from app.core.storage_patience import carried
from app.core.security import (
    verify_user_token, extract_id_token, db_firestore,
    AuthenticationUnavailable, auth_unavailable_error,
    TierStatusUnavailable,
)
from app.core import security
from app.core.i18n_middleware import request_language
from app.services.llm.attachments import normalize_attachment_meta
from app.services import account_changes, agent_memory, agent_questions, chat_export, chat_inbox, chat_projects, chat_text_packs, chat_text_search, connect_share, live_board, persistence_guard, push, share_snapshots
from app.services.chat_store import (
    CONSENSUS_MAX_LENGTH,
    TURN_PAGE_SIZE,
    TURN_PAGE_SIZE_MAX,
    ChatCursorUnavailable,
    ChatNotFound,
    ChatStore,
    InvalidChatCursor,
    derive_title,
    format_cursor_timestamp,
    parse_cursor_timestamp,
)
from app.services.chat_titles import generate_names
from app.services import starter_questions

router = APIRouter()
BOOKMARK_PAGE_SIZE = 35
BOOKMARK_PAGE_SIZE_MAX = 50
BOOKMARK_ID_RE = re.compile(r"[A-Za-z0-9_]{1,100}")
CHAT_ID_RE = re.compile(r"[0-9a-f]{32}")
BookmarkModelName = Literal.__getitem__(tuple(cfg.PROVIDER_LABEL_BY_ID.values()))

# Bookmark-Persistenz ist ein interner Fan-out des Produkt-Flows: Ein
# Compare-Lauf schreibt je nach Preset bis zu sechs Modell-Snapshots. Das vorgelagerte slowapi-Limit bleibt als
# grosszuegiger Schutz gegen unautorisierte Request-Fluten bestehen; nach der
# Token-Pruefung begrenzt dieses Budget den tatsaechlichen Kontoinhaber. So
# sperren weder ein gemeinsamer Proxy/NAT noch andere Nutzer einen laufenden
# Daily-, Open-Models- oder High-Quality-Save mitten im Snapshot.
BOOKMARK_UID_RATE_LIMITS = {
    "model_save": 120,
}
# Titel laufen auf dem Projekt-Key ohne Tokenbuchung. Der Browser fragt einmal
# pro Bookmark und Sitzung; ein leeres Modellergebnis lässt erneutes Fragen zu,
# darum die Grenze pro Konto und Stunde.
BOOKMARK_TITLES_PER_HOUR = 30
# Predicted example questions run the same way. The browser asks only when
# its newest chats changed (composer-starters.js); the cap stops a loop.
STARTER_PREDICTIONS_PER_HOUR = 12


class BookmarkModelRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id_token: StrictStr = Field(min_length=1, max_length=20_000)
    question: StrictStr = Field(min_length=1, max_length=8_000)
    response: StrictStr = Field(min_length=1, max_length=40_000)
    modelName: BookmarkModelName
    modelLabel: StrictStr | None = Field(default=None, max_length=80)
    # New runs always send "Standard". "Deep Think" stays accepted so older
    # bookmarks can still be re-saved; the value changes nothing.
    mode: Literal["Standard", "Deep Think"]
    bookmarkId: StrictStr | None = Field(default=None, max_length=100)
    previousQuestion: StrictStr = Field(default="", max_length=4_000)
    chatId: StrictStr | None = Field(default=None, max_length=32)
    turnId: StrictStr | None = Field(default=None, max_length=32)
    # A direct-comparison run passes its complete accumulated evidence list.
    # Request and bookmark byte budgets bound storage without dropping sources.
    sources: list[dict] | None = None
    attachments: list[dict] | None = Field(default=None, max_length=10)


class BookmarkDeleteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id_token: StrictStr = Field(min_length=1, max_length=20_000)
    bookmarkId: StrictStr = Field(min_length=1, max_length=100)
    # The chat of a message stopped a moment ago (static/firebase.js
    # deleteBookmark): used only while its entry is not saved yet.
    chatId: StrictStr | None = Field(default=None, max_length=32)


def _clean_previous_question(value):
    return str(value or "").strip()[:cfg.get_followup_question_char_limit()]


def _enforce_bookmark_uid_rate_limit(uid: str, operation: str) -> None:
    limit = BOOKMARK_UID_RATE_LIMITS[operation]
    try:
        api_uid_limiter.check(uid, f"bookmark:{operation}", limit)
    except ApiUidRateLimitExceeded as exc:
        raise HTTPException(
            status_code=429,
            detail="Too many bookmark saves. Please slow down.",
            headers=exc.headers,
        ) from exc


def _bookmark_display_question(data):
    return str(data.get("query") or "").strip()


def _bookmark_title(data):
    """The name shown in the sidebar: the conversation's opening question.

    `query` is the LATEST question of the bookmark and has to stay that way —
    share, restore and follow-up context all read it. Older bookmarks have no
    stored title yet, so the latest question remains the fallback name.
    """
    return str(data.get("title") or "").strip() or _bookmark_display_question(data)


def _bookmark_share_version(data) -> str:
    def canonical_value(value):
        if isinstance(value, float) and value.is_integer():
            return int(value)
        if isinstance(value, list):
            return [canonical_value(item) for item in value]
        if isinstance(value, dict):
            return {str(key): canonical_value(item) for key, item in value.items()}
        return value

    responses = data.get("responses")
    responses = responses if isinstance(responses, dict) else {}
    parts = [
        str(data.get("query") or ""),
        str(responses.get("consensus") or ""),
        str(data.get("chat_id") or ""),
        str(data.get("turn_id") or ""),
        str(data.get("share_result_id") or ""),
        json.dumps(
            canonical_value(responses.get("differences_data")),
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ),
    ]
    canonical = json.dumps(parts, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _stable_bookmark_title(uid, question, previous_question, chat_binding):
    """Return the title to merge, or "" when the existing one must survive.

    A follow-up must never rename its bookmark, so only the opening turn
    writes the title. A chat-bound follow-up is the one exception: the chat
    document already keeps the first question, which repairs bookmarks that
    were written before titles existed.
    """
    if not previous_question:
        return derive_title(question)
    if not chat_binding:
        return ""
    try:
        chat = _chat_store().get_chat(uid, chat_binding["chat_id"])
    except Exception:
        return ""
    return str(chat.get("title") or "").strip()


def _bookmark_document_id(question, requested_id=""):
    requested_id = str(requested_id or "").strip()
    if requested_id:
        if not BOOKMARK_ID_RE.fullmatch(requested_id):
            raise HTTPException(status_code=400, detail="Invalid bookmark id.")
        return requested_id
    raw_id = base64.b64encode(str(question).encode()).decode()
    return re.sub(r"[^a-zA-Z0-9]", "_", raw_id)[:50]


def _temporary_chat(uid: str, chat_id: str) -> bool:
    """The chat is a temporary one (chat_store.create_chat): nothing of it is
    kept outside it, a bookmark included."""
    try:
        return (_chat_store()._chat_ref(uid, chat_id).get().to_dict() or {}).get("temporary") is True
    except Exception as exc:
        logging.warning("bookmark chat read failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Saving is unavailable right now. Try again.") from exc


def _chat_binding(data):
    chat_id = str(data.get("chatId") or "").strip()
    turn_id = str(data.get("turnId") or "").strip()
    if not chat_id and not turn_id:
        return None
    if not CHAT_ID_RE.fullmatch(chat_id) or not CHAT_ID_RE.fullmatch(turn_id):
        raise HTTPException(status_code=400, detail="Invalid chat bookmark binding.")
    return {"chat_id": chat_id, "turn_id": turn_id}


def _model_provenance(included_models) -> tuple[list[str], dict[str, str]]:
    """Recover canonical providers/labels from a server-owned model list."""
    providers = []
    labels = {}
    for item in included_models if isinstance(included_models, list) else []:
        display, separator, label = str(item).partition(":")
        display = display.strip()
        provider = next(
            (
                name for name in share_snapshots.PROVIDER_ORDER
                if display in {name, share_snapshots.PROVIDER_CITATION_LABELS[name]}
            ),
            None,
        )
        if not provider or provider in providers:
            continue
        providers.append(provider)
        if separator and label.strip():
            labels[provider] = label.strip()
    return providers, labels


def _completed_turn_payload(uid: str, chat_binding: dict | None) -> dict | None:
    """Consensus fields of the owner's completed chat turn, or None."""
    if not chat_binding:
        return None
    try:
        turn = _chat_store().get_turn(
            uid, chat_binding["chat_id"], chat_binding["turn_id"]
        )
    except ChatNotFound:
        return None
    if not turn or turn.get("status") != "completed":
        return None
    if turn.get("execution_mode") == "agent":
        raise HTTPException(status_code=409, detail="Agent answers are not consensus results.")
    answers = turn.get("model_answers")
    clean_answers = {}
    model_labels = {}
    if isinstance(answers, dict):
        clean_answers = {
            provider: (
                str(value.get("answer") or "")
                if isinstance(value, dict) else str(value or "")
            )
            for provider, value in answers.items()
        }
        model_labels = {
            provider: str(value.get("model_label") or "")
            for provider, value in answers.items()
            if isinstance(value, dict) and value.get("model_label")
        }
    return {
        "question": str(turn.get("question") or ""),
        "consensus": str(turn.get("consensus") or ""),
        "differences": str(turn.get("differences") or ""),
        "differences_data": turn.get("differences_data"),
        "sources": turn.get("sources"),
        "model_responses": clean_answers,
        "included_models": turn.get("included_models"),
        "model_labels": model_labels,
        "consensus_model": str(turn.get("consensus_model") or ""),
        "result_id": str(turn.get("result_id") or ""),
    }


def _stored_chat_binding(bookmark: dict) -> dict | None:
    """The chat turn a saved bookmark points at; None for a legacy bookmark."""
    chat_id = str(bookmark.get("chat_id") or "")
    turn_id = str(bookmark.get("turn_id") or "")
    if CHAT_ID_RE.fullmatch(chat_id) and CHAT_ID_RE.fullmatch(turn_id):
        return {"chat_id": chat_id, "turn_id": turn_id}
    return None


def _same_consensus(turn_text, bookmark_text) -> bool:
    """Whether the bookmark's consensus snapshot is the one of this turn.

    The turn stores the text NFKC-normalized, stripped and bounded
    (``chat_store``); the bookmark keeps the engine's text as it came.
    """
    def normalized(value):
        text = unicodedata.normalize("NFKC", str(value or "")).strip()
        return text[:CONSENSUS_MAX_LENGTH].rstrip()

    turn_text = normalized(turn_text)
    return bool(turn_text) and turn_text == normalized(bookmark_text)


def _chat_store():
    return ChatStore(db_firestore)


def _bookmark_uid(request: Request):
    auth_header = request.headers.get("Authorization")
    if not auth_header or not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Authentication failed")
    try:
        return verify_user_token(auth_header.split(" ", 1)[1])
    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except Exception as exc:
        logging.error("bookmark auth failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=401, detail="Authentication failed") from exc


# What the sidebar list projects; see persistence_guard.BOOKMARK_LIST_SUMMARY_FIELD.
_BOOKMARK_LIST_FIELDS = list(account_changes.LIST_FIELDS)

# Pinned chats lead the sidebar list whatever their age, so the first page
# brings them along instead of leaving an old one on a later page. Pinning has
# no cap of its own, so this is the bookmark cap: a smaller one, read in
# document order, would leave out a fresh pin.
MAX_PINNED_BOOKMARKS = persistence_guard.MAX_BOOKMARKS_PER_USER


def _agent_model_label(data):
    """The picker's name for an Agent chat's last model, "" when it is not configured any more."""
    model = data.get("consensus_model") if data.get("mode") == "Agent" else None
    return next((entry.label for entry in cfg.MODEL_CONFIGS.values() if entry.api_model == model), "") if model else ""


def _bookmark_meta(bookmark_id, data, summary=None):
    """Sidebar row; ``summary`` comes from the stored list_summary, else ``data`` is the full document."""
    if summary is None:
        summary = persistence_guard.bookmark_list_summary(data)
    return {
        "id": str(bookmark_id),
        "query": _bookmark_display_question(data),
        "title": _bookmark_title(data),
        # "generated" once chat_titles.py named the conversation; the
        # browser asks for a name only while it is missing.
        # "user" once the person renamed it in the sidebar; either way the
        # browser asks for no generated name any more.
        "title_source": data.get("title_source") if data.get("title_source") in persistence_guard.KEPT_TITLE_SOURCES else "",
        "mode": str(data.get("mode") or ""),
        # Named at the top of the iPhone app while the chat still loads.
        "model_label": _agent_model_label(data),
        "timestamp": data.get("timestamp"),
        # Pinned in the row menu (pin_bookmark): the chat leads the list.
        "pinned": data.get("pinned") is True,
        "pinned_at": data.get("pinned_at") if data.get("pinned") is True else None,
        # The project the chat sits in (move_bookmark_to_project), or None.
        "project_id": data.get(chat_projects.FIELD) if chat_projects.valid_id(data.get(chat_projects.FIELD)) else None,
        # Settled (settle_bookmark): in the archive, not in the list.
        "archived": persistence_guard.is_archived(data),
        "archived_at": data.get(persistence_guard.ARCHIVED_AT_FIELD) if persistence_guard.is_archived(data) else None,
        # Unread, how it begins and when it was read, where there is any of it.
        **chat_inbox.meta(data),
        # What the user has to decide there, each to be tapped under the newest answer.
        **agent_questions.meta(data),
        **summary,
    }


def _bookmark_list_rows(bookmarks_ref, page):
    """Meta rows for projected snapshots; only pre-summary bookmarks are read in full."""
    rows = [(doc.id, doc.to_dict() or {}) for doc in page]
    summaries = {
        bookmark_id: persistence_guard.stored_bookmark_list_summary(data)
        for bookmark_id, data in rows
    }
    missing = [bookmark_id for bookmark_id, summary in summaries.items() if summary is None]
    if missing:
        refs = [bookmarks_ref.document(bookmark_id) for bookmark_id in missing]
        get_all = getattr(db_firestore, "get_all", None)
        snapshots = get_all(refs) if callable(get_all) else (ref.get() for ref in refs)
        for snapshot in snapshots:
            if snapshot.exists:
                summaries[snapshot.id] = persistence_guard.bookmark_list_summary(snapshot.to_dict() or {})
    # A row deleted between both reads shows empty counts until the next load.
    return [
        _bookmark_meta(bookmark_id, data, summaries.get(bookmark_id) or persistence_guard.bookmark_list_summary({}))
        for bookmark_id, data in rows
    ]


def _active(docs):
    """The snapshots the sidebar list shows: a settled chat is in the archive.

    Filtered here, not in the query: ``archived != true`` would also drop
    every bookmark that never had the field, and ``== false`` next to the
    list's order needs a composite index and a backfill.
    """
    return [doc for doc in docs if not persistence_guard.is_archived(doc.to_dict() or {})]


def _pinned_bookmark_rows(bookmarks_ref):
    """The pinned chats, the latest pin first. An equality filter on one
    field: Firestore's automatic single-field index serves it. Ordering by
    ``pinned_at`` would need a composite index, so every pin is read and
    sorted here; a read costs one document per pin."""
    try:
        docs = list(
            bookmarks_ref.select(_BOOKMARK_LIST_FIELDS)
            .where(filter=FieldFilter("pinned", "==", True))
            .limit(MAX_PINNED_BOOKMARKS)
            .stream()
        )
        rows = _bookmark_list_rows(bookmarks_ref, _active(docs))
    except Exception as exc:
        # The list without its pinned chats on top beats no list at all;
        # they still come with their own page.
        logging.warning("Pinned bookmarks unavailable category=%s", safe_exception(exc))
        return []
    earliest = datetime.min.replace(tzinfo=timezone.utc)
    return sorted(rows, key=lambda row: row.get("pinned_at") or earliest, reverse=True)


_EARLIEST = datetime.min.replace(tzinfo=timezone.utc)


def _sort_time(value):
    """A stored time for a sort in Python; anything unreadable sorts last."""
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return _EARLIEST
    if not isinstance(value, datetime):
        return _EARLIEST
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _account_projects(uid):
    """The account's projects for the first page, and which chats of the
    user's own computers stand in them; None where nobody can say. The list
    without them beats no list, and a page keeps those it knows."""
    try:
        return chat_projects.overview(db_firestore, uid)
    except Exception as exc:
        logging.warning("Projects unavailable category=%s", safe_exception(exc))
        return None


def _inbox_rows(uid, bookmarks_ref):
    """The chats with an answer nobody has read and those at work, whatever
    their age: the inbox must not wait for the page they are on. A read costs
    one document each. Reminders include those already due until the person
    opens them. Each filter uses an automatic single-field index."""
    try:
        docs = list(
            bookmarks_ref.select(_BOOKMARK_LIST_FIELDS)
            .where(filter=FieldFilter(persistence_guard.NEWS_FIELD, "in", [chat_inbox.DONE, chat_inbox.FAILED]))
            .limit(chat_inbox.MAX_NEWS)
            .stream()
        )
        known = {doc.id for doc in docs}
        reminders = (bookmarks_ref.select(_BOOKMARK_LIST_FIELDS)
                     .where(filter=FieldFilter(persistence_guard.SNOOZE_FIELD, ">=", 1))
                     .limit(persistence_guard.MAX_BOOKMARKS_PER_USER).stream())
        for doc in reminders:
            if doc.id not in known:
                docs.append(doc)
                known.add(doc.id)
        # What waits for the user does so however long ago it was asked.
        asking = (bookmarks_ref.select(_BOOKMARK_LIST_FIELDS)
                  .where(filter=FieldFilter(agent_questions.OPEN_FIELD, "==", True))
                  .limit(chat_inbox.MAX_NEWS).stream())
        for doc in asking:
            if doc.id not in known:
                docs.append(doc)
                known.add(doc.id)
        at_work = [bookmarks_ref.document(run["id"]) for run in account_changes.changes.runs(uid) if run["id"] not in known]
        if at_work:
            docs.extend(doc for doc in db_firestore.get_all(at_work, field_paths=_BOOKMARK_LIST_FIELDS) if doc.exists)
        return _bookmark_list_rows(bookmarks_ref, _active(docs))
    except Exception as exc:
        logging.warning("Inbox rows unavailable category=%s", safe_exception(exc))
        return []


# The pinned chats and the projects, read beside the first page: one after
# another, three Firestore round trips held the list back at every start.
_FIRST_PAGE_READS = ThreadPoolExecutor(max_workers=8, thread_name_prefix="bookmark-list-read")


def _first_page_reads(uid, bookmarks_ref, inbox=False):
    """Futures of what only the first page brings. Neither read raises: the
    list comes without what could not be read."""
    return {
        # A pinned chat may come again with its own page, the browser keeps
        # one row per chat.
        "pinned": _FIRST_PAGE_READS.submit(carried(_pinned_bookmark_rows), bookmarks_ref),
        # Their chats come per project (load_project_bookmarks); the ids of
        # those on the user's own computers come along (plan_chats).
        "projects": _FIRST_PAGE_READS.submit(carried(_account_projects), uid),
        **({"inbox": _FIRST_PAGE_READS.submit(carried(_inbox_rows), uid, bookmarks_ref)} if inbox else {}),
    }


def _encode_bookmark_cursor(boundary):
    """Where the next page starts: the last row's sort values, not its document.

    A cursor that only named the document failed with 400 once that bookmark
    was deleted, and restarted the list at the top once an Agent turn moved it
    up. The values stay valid whatever happens to the row itself.
    """
    raw = json.dumps({
        "t": format_cursor_timestamp((boundary.to_dict() or {}).get("timestamp")),
        "id": str(boundary.id),
    }, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _decode_bookmark_cursor(cursor):
    try:
        raw = base64.urlsafe_b64decode(str(cursor) + "=" * (-len(str(cursor)) % 4))
        payload = json.loads(raw.decode("utf-8"))
        bookmark_id = str(payload.get("id") or "")
        timestamp = parse_cursor_timestamp(payload.get("t"))
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid bookmark cursor") from exc
    if not BOOKMARK_ID_RE.fullmatch(bookmark_id):
        raise HTTPException(status_code=400, detail="Invalid bookmark cursor")
    return timestamp, bookmark_id


def sanitize_attachment_meta(raw):
    """Wie normalize_attachment_meta, aber mit einem dritten Zustand.

    None heißt "das Feld war nicht dabei" – dann bleiben die gespeicherten
    Anhänge beim Merge unangetastet. Die eigentliche Normalisierung (inkl. der
    MIME-Aliasse für .md/.csv) liegt bei den Anhängen selbst.
    """
    if raw is None:
        return None
    return normalize_attachment_meta(raw)

@router.get("/bookmarks")
@limiter.limit("20/minute")
def load_bookmarks(
    request: Request,
    cursor: str = Query(default="", max_length=256),
    limit: int = Query(default=BOOKMARK_PAGE_SIZE, ge=1, le=BOOKMARK_PAGE_SIZE_MAX),
):
    uid = _bookmark_uid(request)
    try:
        bookmarks_ref = db_firestore.collection("users").document(uid).collection("bookmarks")
        # The document ID breaks timestamp ties, so the cursor values name
        # exactly one position. Same order as the implicit one: no extra index.
        query_ref = bookmarks_ref.select(_BOOKMARK_LIST_FIELDS).order_by(
            "timestamp", direction=firestore.Query.DESCENDING
        ).order_by(FieldPath.document_id(), direction=firestore.Query.DESCENDING)
        if cursor:
            timestamp, cursor_id = _decode_bookmark_cursor(cursor)
            query_ref = query_ref.start_after({
                "timestamp": timestamp,
                FieldPath.document_id(): cursor_id,
            })
        # Taken before the reads: what changes during them is told afterwards.
        position = {} if cursor else {"changes": account_changes.changes.cursor()}
        inbox = chat_inbox.open_to(uid)
        reads = {} if cursor else _first_page_reads(uid, bookmarks_ref, inbox)
        docs = list(query_ref.limit(limit + 1).stream())
        has_more = len(docs) > limit
        page = docs[:limit]
        # A page may come back thinner than ``limit`` (or empty) where chats
        # were settled; the cursor still names the page's last row, so the
        # next page starts after them. The browser loads on (firebase.js
        # BOOKMARK_MIN_NEW_ROWS).
        bookmarks = _bookmark_list_rows(bookmarks_ref, _active(page))
        # The inbox has every chat on its page All chats: those of this page
        # that were settled are read already.
        settled = _bookmark_list_rows(
            bookmarks_ref, [doc for doc in page if persistence_guard.is_archived(doc.to_dict() or {})]) if inbox else []
        next_cursor = _encode_bookmark_cursor(page[-1]) if has_more and page else None
        first = {name: read.result() for name, read in reads.items()}
        if overview := first.pop("projects", None):
            first["projects"], first["plan_chats"] = overview
        return {
            "status": "success",
            "bookmarks": bookmarks,
            "next_cursor": next_cursor,
            "page_through": format_cursor_timestamp((page[-1].to_dict() or {}).get("timestamp")) if next_cursor else None,
            "has_more": has_more,
            "pinned": [],
            **({"settled": settled} if inbox else {}),
            **position,
            **first,
        }
    except HTTPException:
        raise
    except Exception as exc:
        logging.error("Error loading bookmarks category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Error loading bookmarks")


class ChatSearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    query: StrictStr = Field(min_length=1, max_length=chat_text_search.MAX_QUERY_CHARS)


# POST: what a person searches for belongs in no access log.
@router.post("/bookmarks/search")
@limiter.limit("60/minute")
def search_bookmarks(request: Request, payload: ChatSearchRequest):
    """The chats whose messages hold the words, with where they stand. Names
    and latest questions are the browser's to search (app-init.js)."""
    uid = _bookmark_uid(request)
    try:
        return {"status": "success", "results": chat_text_search.search(db_firestore, uid, payload.query)}
    except Exception as exc:
        logging.error("Error searching chats category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Your chats can’t be searched right now.") from exc


# Declared before /bookmarks/{bookmark_id}, which would take "archived" as an
# ID. No real one is: the browser mints "b_…" IDs, and a legacy ID is the
# base64 of a question, which never spells "archived" (not valid UTF-8).
@router.get("/bookmarks/archived")
@limiter.limit("20/minute")
def load_archived_bookmarks(request: Request):
    """Every settled chat, the latest settled first: the archive the account
    menu opens (chat-archive.js). An equality filter on one field, served by
    Firestore's automatic single-field index; ordering by ``archived_at``
    would need a composite index, so it is sorted here, like the pins."""
    uid = _bookmark_uid(request)
    try:
        bookmarks_ref = db_firestore.collection("users").document(uid).collection("bookmarks")
        docs = list(
            bookmarks_ref.select(_BOOKMARK_LIST_FIELDS)
            .where(filter=FieldFilter(persistence_guard.ARCHIVED_FIELD, "==", True))
            .limit(persistence_guard.MAX_BOOKMARKS_PER_USER)
            .stream()
        )
        rows = _bookmark_list_rows(bookmarks_ref, docs)
    except Exception as exc:
        logging.error("Error loading archived bookmarks category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Error loading bookmarks") from exc
    return {
        "status": "success",
        "bookmarks": sorted(rows, key=lambda row: _sort_time(row.get("archived_at")), reverse=True),
    }


@router.get("/bookmarks/archived/count")
@limiter.limit("30/minute")
def count_archived_bookmarks(request: Request):
    """How many settled chats there are (static/js/archive-count.js). An
    aggregation over the index: Firestore bills one read per thousand
    entries. Where it fails there is no number: counting documents instead
    would cost a read for each."""
    uid = _bookmark_uid(request)
    try:
        found = (
            db_firestore.collection("users").document(uid).collection("bookmarks")
            .where(filter=FieldFilter(persistence_guard.ARCHIVED_FIELD, "==", True))
            .count()
            .get()
        )
        return {"status": "success", "count": int(found[0][0].value)}
    except Exception as exc:
        logging.error("Error counting archived bookmarks category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Error loading bookmarks") from exc


@router.get("/bookmarks/{bookmark_id}")
@limiter.limit("30/minute")
def load_bookmark_detail(request: Request, bookmark_id: str):
    uid = _bookmark_uid(request)
    if not BOOKMARK_ID_RE.fullmatch(bookmark_id):
        raise HTTPException(status_code=404, detail="Bookmark not found")
    try:
        snap = (
            db_firestore.collection("users").document(uid)
            .collection("bookmarks").document(bookmark_id).get()
        )
    except Exception as exc:
        logging.error(
            "Error loading bookmark detail category=%s", safe_exception(exc)
        )
        raise HTTPException(status_code=500, detail="Error loading bookmark") from exc
    if not snap.exists:
        raise HTTPException(status_code=404, detail="Bookmark not found")
    bookmark = snap.to_dict() or {}
    bookmark["id"] = snap.id
    return {"status": "success", "bookmark": bookmark}


def _consented(uid: str) -> bool:
    """The account's chats go to a model only with its consent
    (app/services/ai_consent.py). These routes are asked on their own, not on
    Send, so without it (or while the account is unreadable) they answer
    without the model instead of refusing."""
    try:
        return security.has_ai_consent(uid)
    except TierStatusUnavailable:
        return False


@router.post("/bookmarks/{bookmark_id}/title")
@limiter.limit("20/minute")
# Sync like the other bookmark routes: the LLM call and the Firestore writes
# block, so FastAPI runs this in the threadpool.
def name_bookmark(request: Request, bookmark_id: str):
    """Give a saved conversation a short topic title, once.

    The browser asks after the first save of a conversation. The opening
    question (``title``, else ``query``) is named by one cheap structured
    call. The bookmark holds the name that the chat may copy. Any failure keeps the
    question as the name: this route never errors a saved run.
    """
    uid = _bookmark_uid(request)
    if not BOOKMARK_ID_RE.fullmatch(bookmark_id):
        raise HTTPException(status_code=404, detail="Bookmark not found")
    doc_ref = (
        db_firestore.collection("users").document(uid)
        .collection("bookmarks").document(bookmark_id)
    )
    try:
        snap = doc_ref.get()
    except Exception as exc:
        logging.error("Error loading bookmark for title category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Error loading bookmark") from exc
    if not snap.exists:
        raise HTTPException(status_code=404, detail="Bookmark not found")
    data = snap.to_dict() or {}
    # Named already, by the model or by the person (rename in the sidebar).
    if data.get("title_source") in persistence_guard.KEPT_TITLE_SOURCES:
        return {"status": "success", "bookmark": _bookmark_meta(bookmark_id, data)}
    if not _consented(uid):
        return {"status": "skipped", "bookmark": _bookmark_meta(bookmark_id, data)}

    try:
        api_uid_limiter.check(
            uid, "bookmark:title", BOOKMARK_TITLES_PER_HOUR, window_seconds=3600
        )
    except ApiUidRateLimitExceeded:
        return {"status": "skipped", "bookmark": _bookmark_meta(bookmark_id, data)}
    title, topic = generate_names(_bookmark_title(data))
    if not title:
        return {"status": "skipped", "bookmark": _bookmark_meta(bookmark_id, data)}
    # Before the title is out: the page calls a new project by it (chat-projects.js nameByTitle) where it still has no name.
    _name_project(uid, doc_ref, data, topic)

    # The model takes seconds; the person may rename the chat meanwhile. The
    # bookmark is written first and only while it still has no name of its
    # own, never over a rename and never onto a deleted bookmark.
    try:
        bookmark = persistence_guard.write_bookmark(
            uid=uid, db=db_firestore, doc_ref=doc_ref,
            current_guard=lambda current: bool(current)
            and current.get("title_source") not in persistence_guard.KEPT_TITLE_SOURCES,
            patch={"title": title, "title_source": "generated"},
        )
    except persistence_guard.PersistenceConflictError:
        return {"status": "skipped", "bookmark": _bookmark_meta(bookmark_id, _current_bookmark(doc_ref, data))}
    except Exception as exc:
        logging.warning("Bookmark title write skipped category=%s", safe_exception(exc))
        return {"status": "skipped", "bookmark": _bookmark_meta(bookmark_id, data)}
    return _publish_title(uid, doc_ref, bookmark)


def _name_project(uid: str, doc_ref, bookmark: dict, topic: str) -> None:
    """A project that began with this chat is called by its topic."""
    project_id = bookmark.get(chat_projects.FIELD)
    if not topic or not chat_projects.valid_id(project_id):
        return
    try:
        chat_projects.name_by_first_chat(db_firestore, uid, project_id, doc_ref.id, topic)
    except Exception as exc:
        logging.warning("Project name skipped category=%s", safe_exception(exc))


def _publish_title(uid: str, doc_ref, bookmark: dict) -> dict:
    bookmark_id, title = doc_ref.id, bookmark["title"]
    chat_id = str(bookmark.get("chat_id") or "")
    if CHAT_ID_RE.fullmatch(chat_id):
        try:
            if not _name_chat_if_current(uid, chat_id, doc_ref, title, bookmark["title_source"]):
                return {"status": "success", "bookmark": _bookmark_meta(bookmark_id, _current_bookmark(doc_ref, bookmark))}
        except Exception as exc:
            # A deleted chat keeps its bookmark name.
            logging.warning("Chat title update skipped category=%s", safe_exception(exc))
    else:
        chat_id = ""
    live_board.named(uid, bookmark_id, title)
    chat_text_search.rename(db_firestore, uid, bookmark_id, chat_id, title)
    return {"status": "success", "bookmark": _bookmark_meta(bookmark_id, bookmark)}


def _current_bookmark(doc_ref, fallback: dict) -> dict:
    try:
        snapshot = doc_ref.get()
        return (snapshot.to_dict() or {}) if snapshot.exists else fallback
    except Exception:
        return fallback


def _name_chat_if_current(uid: str, chat_id: str, doc_ref, title: str, source: str) -> bool:
    """A second rename can reach the bookmark before the first reaches the chat."""
    chat_ref = _chat_store()._chat_ref(uid, chat_id)

    def apply(transaction):
        snapshot = persistence_guard._get(doc_ref, transaction)
        current = (snapshot.to_dict() or {}) if snapshot.exists else {}
        if current.get("chat_id") != chat_id or current.get("title_source") != source or current.get("title") != title:
            return False
        if transaction is None:
            chat_ref.update({"title": title})
        else:
            transaction.update(chat_ref, {"title": title})
        return True

    return bool(persistence_guard._run_transaction(db_firestore, apply))


class BookmarkRenameRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    title: StrictStr = Field(min_length=1, max_length=1_000)


@router.patch("/bookmarks/{bookmark_id}/title")
@limiter.limit("30/minute")
# Sync like the other bookmark routes: the Firestore writes block.
def rename_bookmark(request: Request, bookmark_id: str, payload: BookmarkRenameRequest):
    """The name the person gives a chat (Rename in the sidebar row menu).

    Stored as ``title_source: "user"``: later saves of the chat keep it
    (persistence_guard) and no generated name replaces it. The chat carries
    the same name, which later Agent and follow-up saves copy.
    """
    uid = _bookmark_uid(request)
    if not BOOKMARK_ID_RE.fullmatch(bookmark_id):
        raise HTTPException(status_code=404, detail="Bookmark not found")
    title = derive_title(payload.title)
    if not title:
        raise HTTPException(status_code=400, detail="A chat needs a name.")
    doc_ref = (
        db_firestore.collection("users").document(uid)
        .collection("bookmarks").document(bookmark_id)
    )
    try:
        snap = doc_ref.get()
    except Exception as exc:
        logging.error("Error loading bookmark for rename category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Error loading bookmark") from exc
    if not snap.exists:
        raise HTTPException(status_code=404, detail="Bookmark not found")
    try:
        bookmark = persistence_guard.write_bookmark(
            uid=uid, db=db_firestore, doc_ref=doc_ref,
            # Never recreate a bookmark deleted while it was renamed.
            current_guard=lambda current: bool(current),
            patch={"title": title, "title_source": "user"},
        )
    except persistence_guard.PersistenceConflictError as exc:
        raise HTTPException(status_code=404, detail="Bookmark not found") from exc
    except Exception as exc:
        logging.error("Bookmark rename failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="The chat could not be renamed.") from exc
    return _publish_title(uid, doc_ref, bookmark)


class BookmarkPinRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    pinned: StrictBool


@router.patch("/bookmarks/{bookmark_id}/pin")
@limiter.limit("30/minute")
# Sync like the other bookmark routes: the Firestore writes block.
def pin_bookmark(request: Request, bookmark_id: str, payload: BookmarkPinRequest):
    """Pin a chat to the top of the sidebar list, or let it go back to its date.

    A merge like every save, so later saves of the chat keep the pin.
    """
    uid = _bookmark_uid(request)
    if not BOOKMARK_ID_RE.fullmatch(bookmark_id):
        raise HTTPException(status_code=404, detail="Bookmark not found")
    doc_ref = (
        db_firestore.collection("users").document(uid)
        .collection("bookmarks").document(bookmark_id)
    )
    patch = (
        {"pinned": True, "pinned_at": persistence_guard.utcnow()}
        if payload.pinned else {"pinned": False, "pinned_at": None}
    )
    try:
        bookmark = persistence_guard.write_bookmark(
            uid=uid, db=db_firestore, doc_ref=doc_ref,
            # Never recreate a bookmark deleted while it was pinned.
            current_guard=lambda current: bool(current),
            patch=patch,
        )
    except persistence_guard.PersistenceConflictError as exc:
        raise HTTPException(status_code=404, detail="Bookmark not found") from exc
    except Exception as exc:
        logging.error("Bookmark pin failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="The chat could not be pinned.") from exc
    return {"status": "success", "bookmark": _bookmark_meta(bookmark_id, bookmark)}


class BookmarkArchiveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    archived: StrictBool


@router.patch("/bookmarks/{bookmark_id}/archive")
@limiter.limit("30/minute")
# Sync like the other bookmark routes: the Firestore writes block.
def settle_bookmark(request: Request, bookmark_id: str, payload: BookmarkArchiveRequest):
    """Settle a chat (``archived: true``): it leaves the sidebar list for the
    archive, where it can still be opened and found. ``false`` restores it.

    Nothing else about the chat changes: its pin, project and name stay, so
    a restored chat comes back where it was. A merge like the pin, so the
    next save with new content restores it by itself
    (persistence_guard._reopen_settled).
    """
    uid = _bookmark_uid(request)
    if not BOOKMARK_ID_RE.fullmatch(bookmark_id):
        raise HTTPException(status_code=404, detail="Bookmark not found")
    doc_ref = (
        db_firestore.collection("users").document(uid)
        .collection("bookmarks").document(bookmark_id)
    )
    try:
        bookmark = persistence_guard.write_bookmark(
            uid=uid, db=db_firestore, doc_ref=doc_ref,
            # Never recreate a bookmark deleted meanwhile.
            current_guard=lambda current: bool(current),
            patch=persistence_guard.archive_patch(payload.archived),
        )
    except persistence_guard.PersistenceConflictError as exc:
        raise HTTPException(status_code=404, detail="Bookmark not found") from exc
    except Exception as exc:
        logging.error("Bookmark archive failed category=%s", safe_exception(exc))
        if payload.archived:
            raise HTTPException(status_code=500, detail="The chat could not be settled.") from exc
        raise HTTPException(status_code=500, detail="The chat could not be unarchived.") from exc
    return {"status": "success", "bookmark": _bookmark_meta(bookmark_id, bookmark)}


class BookmarkSnoozeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    # UTC epoch milliseconds, independent of the device opening the chat.
    until: int | None = Field(ge=1, le=253402300799999)
    version: int = Field(ge=0)


@router.patch("/bookmarks/{bookmark_id}/snooze")
@limiter.limit("60/minute")
def snooze_bookmark(request: Request, bookmark_id: str, payload: BookmarkSnoozeRequest):
    uid = _bookmark_uid(request)
    if not BOOKMARK_ID_RE.fullmatch(bookmark_id) or not chat_inbox.open_to(uid):
        raise HTTPException(status_code=404, detail="Bookmark not found")
    if payload.until is not None and payload.until <= persistence_guard.utcnow().timestamp() * 1000:
        raise HTTPException(status_code=422, detail="Choose a future time.")

    def applies(current):
        if not current or persistence_guard.is_archived(current):
            raise HTTPException(status_code=404, detail="Bookmark not found")
        if current.get(persistence_guard.SNOOZE_VERSION, 0) != payload.version:
            return False
        if payload.until is None:
            return True
        if current.get(persistence_guard.NEWS_FIELD) == chat_inbox.FAILED or agent_questions.open_in(current):
            return False
        return not any(run["id"] == bookmark_id and run["state"] == "waiting"
                       for run in account_changes.changes.runs(uid))

    try:
        stored = persistence_guard.write_bookmark(
            uid=uid, db=db_firestore, current_guard=applies,
            doc_ref=db_firestore.collection("users").document(uid).collection("bookmarks").document(bookmark_id),
            patch={persistence_guard.SNOOZE_FIELD: payload.until})
    except persistence_guard.PersistenceConflictError as exc:
        raise HTTPException(status_code=409, detail="This chat has changed.") from exc
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except persistence_guard.PersistenceLimitError as exc:
        raise HTTPException(status_code=413, detail=exc.message) from None
    # The post-commit read may already show another page's change. Its
    # version must never serve as this request's Undo token.
    if stored.get(persistence_guard.SNOOZE_VERSION) != payload.version + 1:
        raise HTTPException(status_code=409, detail="This chat has changed.")
    return {"status": "success", "version": payload.version + 1}


class BookmarkQuestionsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    ids: list[Annotated[str, Field(pattern=r"^[0-9a-f]{8}$")]] = Field(min_length=1, max_length=agent_questions.MOST_OPEN)
    closed: bool


@router.post("/bookmarks/{bookmark_id}/questions")
@limiter.limit("60/minute")
def close_bookmark_questions(request: Request, bookmark_id: str, payload: BookmarkQuestionsRequest):
    """The user closes questions an answer left open, or takes that back
    (agent_questions.py). A chat on their computer says the same there."""
    uid = _bookmark_uid(request)
    if not BOOKMARK_ID_RE.fullmatch(bookmark_id):
        raise HTTPException(status_code=404, detail="Bookmark not found")
    try:
        stored = agent_questions.close(db_firestore, uid, bookmark_id, payload.ids, payload.closed)
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except Exception as exc:
        logging.error("Open questions could not be closed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="The chat could not be changed.") from exc
    if stored is None:
        return JSONResponse({"error": "This chat has changed.", "code": "questions_changed"}, status_code=409)
    return {"status": "success", "bookmark": _bookmark_meta(bookmark_id, stored)}


class BookmarkSeenRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    turn_id: StrictStr = Field(min_length=1, max_length=64)


@router.post("/bookmarks/{bookmark_id}/seen")
@limiter.limit("60/minute")
def read_bookmark(request: Request, bookmark_id: str, payload: BookmarkSeenRequest):
    """The answer of ``turn_id`` stands in front of somebody (static/js/inbox.js):
    the chat is no news any more, on any device. ``seen`` is false where it was
    none, or where a newer answer is."""
    uid = _bookmark_uid(request)
    if not BOOKMARK_ID_RE.fullmatch(bookmark_id):
        raise HTTPException(status_code=404, detail="Bookmark not found")
    try:
        seen = persistence_guard.mark_bookmark_seen(
            uid=uid, db=db_firestore, turn_id=payload.turn_id,
            doc_ref=db_firestore.collection("users").document(uid).collection("bookmarks").document(bookmark_id))
    except Exception as exc:
        logging.error("Bookmark seen failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="The chat could not be changed.") from exc
    return {"status": "success", "seen": seen}


# ---- Several chats at once (static/js/chat-select.js) -------------------------

MAX_BULK_CHATS = 100


class BookmarkBulkRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    action: Literal["archive", "unarchive", "move", "delete"]
    ids: list[StrictStr] = Field(min_length=1, max_length=MAX_BULK_CHATS)
    # move: into this project, None: back among the others.
    project_id: StrictStr | None = None


@router.post("/bookmarks/bulk")
@limiter.limit("30/minute")
def change_bookmarks(request: Request, payload: BookmarkBulkRequest, background: BackgroundTasks):
    """One action on several chats, by the rules of the single routes
    (settle_bookmark, move_bookmark_to_project, delete_bookmark). Says for
    each id what became of it: ``done``, ``missing`` (deleted meanwhile) or
    ``failed`` (as it was); one that fails holds up none of the others."""
    uid = _bookmark_uid(request)
    ids = list(dict.fromkeys(payload.ids))
    known = [bookmark_id for bookmark_id in ids if BOOKMARK_ID_RE.fullmatch(bookmark_id)]
    if payload.action == "delete":
        done, failed = _delete_chats(uid, known, background)
    else:
        done, failed = _mark_chats(uid, known, payload)
    if failed and not done and len(failed) == len(known):
        raise HTTPException(status_code=500, detail="The chats could not be changed.")
    return {"status": "success", "done": done, "failed": failed,
            "missing": [bookmark_id for bookmark_id in ids if bookmark_id not in done and bookmark_id not in failed]}


def _mark_chats(uid, ids, payload):
    project_id = payload.project_id if payload.action == "move" else None
    if project_id is not None:
        _project_id_or_404(project_id)
    if payload.action == "move":
        patch = {chat_projects.FIELD: project_id}
    else:
        patch = persistence_guard.archive_patch(payload.action == "archive")

    def project_exists(transaction):
        if project_id is not None and project_id not in chat_projects.ids_in(db_firestore, uid, transaction):
            raise chat_projects.ProjectNotFound("Project not found")

    entries = db_firestore.collection("users").document(uid).collection("bookmarks")
    done, failed = [], []
    for start in range(0, len(ids), persistence_guard.BOOKMARKS_PER_TRANSACTION):
        batch = ids[start:start + persistence_guard.BOOKMARKS_PER_TRANSACTION]
        try:
            found = persistence_guard.mark_bookmarks(
                uid=uid, db=db_firestore, doc_refs=[entries.document(bookmark_id) for bookmark_id in batch],
                patch=patch, transaction_guard=project_exists)
        except chat_projects.ProjectNotFound as exc:
            raise _project_not_found() from exc
        except persistence_guard.AccountDeletionInProgress:
            raise HTTPException(status_code=403, detail="This account is being deleted.") from None
        except Exception as exc:
            logging.error("Bookmark bulk %s failed category=%s", payload.action, safe_exception(exc))
            failed.extend(batch)
            continue
        done.extend(bookmark_id for bookmark_id in batch if bookmark_id in found)
    return done, failed


def _delete_chats(uid, ids, background):
    store = _chat_store()
    done, failed, chats = [], [], []
    for bookmark_id in ids:
        try:
            chat_id = _delete_chat_entry(uid, bookmark_id, store)
        except HTTPException as exc:
            # The account is being deleted: that takes the rest along.
            if exc.status_code == 403:
                raise
            failed.append(bookmark_id)
            continue
        # Deleted elsewhere already is deleted.
        done.append(bookmark_id)
        if chat_id:
            chats.append(chat_id)

    def purge():
        for chat_id in chats:
            store.run_chat_deletion(uid, chat_id)
    if chats:
        # The cascades follow the answer: each can take seconds, and its
        # durable job is queued (the retention loop finishes what stays).
        background.add_task(purge)
    return done, failed


# ---- Projects (app/services/chat_projects.py) -------------------------------

class ProjectNameRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    name: StrictStr = Field(min_length=1, max_length=1_000)
    # The name is not the person's own (chat_projects.create, rename).
    auto: bool = False


class NewProjectRequest(ProjectNameRequest):
    id: StrictStr | None = None


class ProjectPinRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    pinned: bool


class ProjectInstructionsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    # Trimmed and measured by chat_projects.clean_instructions.
    instructions: StrictStr = Field(max_length=2 * chat_projects.MAX_INSTRUCTIONS_CHARS)


class BookmarkProjectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    project_id: StrictStr | None


def _project_not_found():
    # The code tells the sidebar the project is gone (chat-projects.js gone):
    # the sentence arrives translated, and a move's 404 can also be the chat's.
    return HTTPException(status_code=404, detail={"error": "Project not found", "code": "project_not_found"})


def _project_id_or_404(project_id):
    if not chat_projects.valid_id(project_id):
        raise _project_not_found()
    return project_id


def _project_name(raw):
    name = chat_projects.clean_name(raw)
    if not name:
        raise HTTPException(status_code=400, detail="A project needs a name.")
    return name


@router.get("/projects")
@limiter.limit("30/minute")
def load_projects(request: Request):
    uid = _bookmark_uid(request)
    try:
        return {"status": "success", "projects": chat_projects.list_projects(db_firestore, uid)}
    except Exception as exc:
        logging.error("Error loading projects category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Error loading projects") from exc


@router.post("/projects")
@limiter.limit("30/minute")
def create_project(request: Request, payload: NewProjectRequest):
    uid = _bookmark_uid(request)
    name = _project_name(payload.name)
    if payload.id is not None and not chat_projects.valid_id(payload.id):
        raise HTTPException(status_code=400, detail="Invalid project id.")
    try:
        project = chat_projects.create(db_firestore, uid, name, project_id=payload.id, auto=payload.auto)
    except chat_projects.ProjectLimitReached as exc:
        # The number is chat_projects.MAX_PROJECTS (test_chat_projects).
        raise HTTPException(status_code=409, detail="You have 100 projects. Delete one to make another.") from exc
    except persistence_guard.AccountDeletionInProgress as exc:
        raise HTTPException(status_code=409, detail="Account deletion is in progress") from exc
    except Exception as exc:
        logging.error("Project create failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="The project could not be created.") from exc
    return {"status": "success", "project": project}


@router.patch("/projects/{project_id}")
@limiter.limit("30/minute")
def rename_project(request: Request, project_id: str, payload: ProjectNameRequest):
    uid = _bookmark_uid(request)
    _project_id_or_404(project_id)
    name = _project_name(payload.name)
    try:
        project = chat_projects.rename(db_firestore, uid, project_id, name, auto=payload.auto)
    except chat_projects.ProjectNotFound as exc:
        raise _project_not_found() from exc
    except persistence_guard.AccountDeletionInProgress as exc:
        raise HTTPException(status_code=409, detail="Account deletion is in progress") from exc
    except Exception as exc:
        logging.error("Project rename failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="The project could not be renamed.") from exc
    return {"status": "success", "project": project}


@router.patch("/projects/{project_id}/pin")
@limiter.limit("60/minute")
def pin_project(request: Request, project_id: str, payload: ProjectPinRequest):
    """Whether the project stands in the sidebar, on every device."""
    uid = _bookmark_uid(request)
    _project_id_or_404(project_id)
    try:
        project = chat_projects.pin(db_firestore, uid, project_id, payload.pinned)
    except chat_projects.ProjectNotFound as exc:
        raise _project_not_found() from exc
    except persistence_guard.AccountDeletionInProgress as exc:
        raise HTTPException(status_code=409, detail="Account deletion is in progress") from exc
    except Exception as exc:
        logging.error("Project pin failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="The project could not be pinned.") from exc
    return {"status": "success", "project": project}


@router.delete("/projects/{project_id}")
@limiter.limit("30/minute")
def delete_project(request: Request, project_id: str):
    """The project goes; its chats stay and go back among the others."""
    uid = _bookmark_uid(request)
    _project_id_or_404(project_id)
    try:
        chat_projects.delete(db_firestore, uid, project_id)
    except chat_projects.ProjectNotFound as exc:
        raise _project_not_found() from exc
    except persistence_guard.AccountDeletionInProgress as exc:
        raise HTTPException(status_code=409, detail="Account deletion is in progress") from exc
    except Exception as exc:
        logging.error("Project delete failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="The project could not be deleted.") from exc
    return {"status": "success"}


@router.get("/projects/{project_id}/instructions")
@limiter.limit("60/minute")
def load_project_instructions(request: Request, project_id: str):
    uid = _bookmark_uid(request)
    _project_id_or_404(project_id)
    try:
        text = chat_projects.load_instructions(db_firestore, uid, project_id)
        # Without a text the project may be gone: the dialog must not open on it.
        if not text and all(entry["id"] != project_id for entry in chat_projects.list_projects(db_firestore, uid)):
            raise chat_projects.ProjectNotFound("Project not found")
    except chat_projects.ProjectNotFound as exc:
        raise _project_not_found() from exc
    except Exception as exc:
        logging.error("Project instructions load failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="The instructions could not be loaded.") from exc
    return {"status": "success", "instructions": text}


@router.put("/projects/{project_id}/instructions")
@limiter.limit("30/minute")
def save_project_instructions(request: Request, project_id: str, payload: ProjectInstructionsRequest):
    """What the agent knows in every chat of the project, from each chat's
    next message on. An empty text removes them."""
    uid = _bookmark_uid(request)
    _project_id_or_404(project_id)
    try:
        project = chat_projects.save_instructions(db_firestore, uid, project_id, payload.instructions)
    except chat_projects.ProjectNotFound as exc:
        raise _project_not_found() from exc
    except ValueError as exc:
        # The number is chat_projects.MAX_INSTRUCTIONS_CHARS (test_chat_projects).
        raise HTTPException(status_code=422, detail="Instructions can have at most 8,000 characters.") from exc
    except persistence_guard.AccountDeletionInProgress as exc:
        raise HTTPException(status_code=409, detail="Account deletion is in progress") from exc
    except Exception as exc:
        logging.error("Project instructions save failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="The instructions could not be saved.") from exc
    return {"status": "success", "project": project}


class PlanChatsProjectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    # Ids as the user's computers gave them; nothing else of the chats comes here.
    chats: list[StrictStr] = Field(min_length=1, max_length=MAX_BULK_CHATS)
    project_id: StrictStr | None


@router.post("/projects/plan-chats")
@limiter.limit("60/minute")
def move_plan_chats(request: Request, payload: PlanChatsProjectRequest):
    """Put chats of the user's own computers into a project, or (``None``)
    back among the others. consens keeps the ids and nothing of the chats."""
    uid = _bookmark_uid(request)
    if not all(chat_projects.valid_plan_chat(chat) for chat in payload.chats):
        raise HTTPException(status_code=400, detail="Invalid chat id.")
    if payload.project_id is not None:
        _project_id_or_404(payload.project_id)
    try:
        chat_projects.move_plan_chats(db_firestore, uid, payload.chats, payload.project_id)
    except chat_projects.ProjectNotFound as exc:
        raise _project_not_found() from exc
    except chat_projects.PlanChatLimitReached as exc:
        # The number is chat_projects.MAX_PLAN_CHATS (test_chat_projects).
        raise HTTPException(status_code=409, detail="Your projects hold 2,000 chats from your computers. Take some out first.") from exc
    except persistence_guard.AccountDeletionInProgress as exc:
        raise HTTPException(status_code=409, detail="Account deletion is in progress") from exc
    except Exception as exc:
        logging.error("Plan chat project move failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="The chat could not be moved.") from exc
    return {"status": "success"}


@router.get("/projects/{project_id}/bookmarks")
@limiter.limit("30/minute")
def load_project_bookmarks(request: Request, project_id: str):
    """Every chat of one project, newest first. The sidebar's pages bring a
    project's chats only where they fall by date, so an opened project asks
    for all of its own. Ordering by ``timestamp`` in the query would need a
    composite index; a project holds at most the bookmark cap, sorted here."""
    uid = _bookmark_uid(request)
    _project_id_or_404(project_id)
    try:
        bookmarks_ref = db_firestore.collection("users").document(uid).collection("bookmarks")
        docs = list(
            chat_projects.bookmarks_query(db_firestore, uid, project_id)
            .select(_BOOKMARK_LIST_FIELDS)
            .limit(chat_projects.MAX_PROJECT_BOOKMARKS)
            .stream()
        )
        # A settled chat keeps its project for a restore; until then it is
        # in the archive only.
        rows = _bookmark_list_rows(bookmarks_ref, _active(docs))
    except Exception as exc:
        logging.error("Error loading project bookmarks category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Error loading bookmarks") from exc
    return {"status": "success", "bookmarks": sorted(rows, key=lambda row: _sort_time(row.get("timestamp")), reverse=True)}


@router.patch("/bookmarks/{bookmark_id}/project")
@limiter.limit("60/minute")
# Sync like the other bookmark routes: the Firestore writes block.
def move_bookmark_to_project(request: Request, bookmark_id: str, payload: BookmarkProjectRequest):
    """Put a chat into one of the account's projects, or (``None``) back
    among the others. A merge like every save, so later saves keep it; the
    project is read in the same transaction, so a chat never lands in a
    project deleted meanwhile."""
    uid = _bookmark_uid(request)
    if not BOOKMARK_ID_RE.fullmatch(bookmark_id):
        raise HTTPException(status_code=404, detail="Bookmark not found")
    project_id = payload.project_id
    if project_id is not None:
        _project_id_or_404(project_id)
    doc_ref = (
        db_firestore.collection("users").document(uid)
        .collection("bookmarks").document(bookmark_id)
    )

    def project_exists(transaction):
        if project_id is not None and project_id not in chat_projects.ids_in(db_firestore, uid, transaction):
            raise chat_projects.ProjectNotFound("Project not found")

    try:
        bookmark = persistence_guard.write_bookmark(
            uid=uid, db=db_firestore, doc_ref=doc_ref,
            # Never recreate a bookmark deleted while it was moved.
            current_guard=lambda current: bool(current),
            transaction_guard=project_exists,
            patch={chat_projects.FIELD: project_id},
        )
    except chat_projects.ProjectNotFound as exc:
        raise _project_not_found() from exc
    except persistence_guard.PersistenceConflictError as exc:
        raise HTTPException(status_code=404, detail="Bookmark not found") from exc
    except Exception as exc:
        logging.error("Bookmark project move failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="The chat could not be moved.") from exc
    return {"status": "success", "bookmark": _bookmark_meta(bookmark_id, bookmark)}


@router.post("/api/my/starter-questions")
@limiter.limit("10/minute")
# POST like the title route: each call may cost a model call. Sync: the
# Firestore read and the LLM call block, FastAPI runs it in the threadpool.
def predict_starter_questions(request: Request):
    """Three questions this account may ask next, read from its newest chats.

    For the example questions under an empty new chat. Never an error for
    a missing prediction: "skipped" keeps the curated questions in place.
    """
    uid = _bookmark_uid(request)
    skipped = {"status": "skipped", "questions": []}
    if not _consented(uid):
        return skipped
    try:
        api_uid_limiter.check(
            uid, "starter:predict", STARTER_PREDICTIONS_PER_HOUR, window_seconds=3600
        )
    except ApiUidRateLimitExceeded:
        return skipped
    try:
        docs = list(
            db_firestore.collection("users").document(uid).collection("bookmarks")
            # Names only: a bookmark document carries every model answer.
            .select(["title", "query"])
            .order_by("timestamp", direction=firestore.Query.DESCENDING)
            .limit(starter_questions.HISTORY_SIZE)
            .stream()
        )
    except Exception as exc:
        logging.warning("Starter question history unavailable category=%s", safe_exception(exc))
        return skipped
    history = [
        {"title": _bookmark_title(data), "question": _bookmark_display_question(data)}
        for data in (doc.to_dict() or {} for doc in docs)
    ]
    if len(history) < starter_questions.MIN_HISTORY:
        # Settled chats count here, and the page's list does not have them.
        return {**skipped, "few": True}
    questions = starter_questions.predict_questions(history)
    return {"status": "success", "questions": questions} if questions else skipped


# Not agent_preferences: since the Agent's one mode the route
# sets them itself, they are no part of a request (routers/agent.py run_agent).
_RUNNING_SETTINGS = ("selection", "comparison_selection", "file_ids", "google_selection", "google_data_consent", "dictated")


def _running_agent_turn(turns: list[dict], *, more: bool = False) -> dict | None:
    """The chat's Agent turn that still runs (started in another tab or on
    another device), with what a browser needs to follow it: its request
    identity for GET /agent/chats/{chat}/live and the settings its
    recover_only request must repeat (agent-chat.js followRunning).
    The newest only; a stale one is settled by recover_only itself. A turn
    whose answer stands while its reviewers work (hand_over) is followed only
    as the chat's newest; under a later message it stands in the transcript
    (_transcript_turn). ``more``: later turns follow on the next page, so the
    page's last one is not the chat's newest."""
    for index in range(len(turns) - 1, -1, -1):
        turn = turns[index]
        request_id = turn.get("client_request_id")
        if turn.get("status") != "pending" or not isinstance(request_id, str) or not request_id:
            continue
        if turn.get("agent_answer_fixed") is True and (more or index != len(turns) - 1):
            continue
        settings = turn.get("agent_settings") if isinstance(turn.get("agent_settings"), dict) else {}
        return {
            "id": turn.get("id"),
            "question": turn.get("question", ""),
            "client_request_id": request_id,
            "position": turn.get("position"),
            "created_at": turn.get("created_at"),
            "attachments": turn.get("attachments") or [],
            "agent_settings": {key: settings[key] for key in _RUNNING_SETTINGS if key in settings},
        }
    return None


def _transcript_turn(turn: dict, agent_history: bool, running: dict | None) -> bool:
    """Whether the conversation page shows ``turn``: finished, or (Agent)
    failed, or answered with its review still going (hand_over) unless it is
    the turn the browser follows as running, so a reload in that review
    keeps it above the next message."""
    if turn.get("status") == "completed":
        return True
    if not agent_history:
        return False
    if turn.get("status") == "failed":
        return True
    return (turn.get("status") == "pending" and turn.get("agent_answer_fixed") is True
            and (running is None or running.get("id") != turn.get("id")))


@router.get("/bookmarks/{bookmark_id}/conversation")
@limiter.limit("30/minute")
# Deliberately sync so FastAPI runs it in the threadpool: one page walks the
# chat plus every turn's model answers with blocking Firestore calls, which as
# `async def` would sit ON the event loop and stall every other request.
def load_bookmark_conversation(
    request: Request,
    bookmark_id: str,
    cursor: str = Query(default="", max_length=512),
    limit: int = Query(default=TURN_PAGE_SIZE, ge=1, le=TURN_PAGE_SIZE_MAX),
    order: str = Query(default="", max_length=16),
):
    """Return one owner-bound page of complete turns for a chat bookmark.

    ``order=newest``: the first page ends with the chat's newest turn and each
    next one holds the turns before; ``has_more`` then means earlier ones. The
    answer names the order, as the program on a user's computer may be too old
    to know it (static/js/chat-pages.js)."""
    newest = order == "newest"
    uid = _bookmark_uid(request)
    if not BOOKMARK_ID_RE.fullmatch(bookmark_id):
        raise HTTPException(status_code=404, detail="Bookmark not found")
    try:
        entry_ref = (
            db_firestore.collection("users").document(uid)
            .collection("bookmarks").document(bookmark_id)
        )
        # The detail request already carries the saved answers. The
        # transcript only needs their binding and search-index state.
        snap = entry_ref.get(field_paths=["chat_id", "execution_mode", chat_text_search.INDEXED_FIELD])
        if not snap.exists:
            raise HTTPException(status_code=404, detail="Bookmark not found")
        bookmark = snap.to_dict() or {}
        chat_id = str(bookmark.get("chat_id") or "")
        if not CHAT_ID_RE.fullmatch(chat_id):
            return {
                "status": "success",
                "chat_id": None,
                "turns": [],
                "next_cursor": None,
                "has_more": False,
            }

        store = _chat_store()
        agent_history = bookmark.get("execution_mode") == "agent"
        try:
            page = store.list_turn_details(
                uid, chat_id, cursor=cursor, limit=limit, status=None if agent_history else "completed",
                newest=newest,
            )
        except (ChatNotFound, InvalidChatCursor, ChatCursorUnavailable):
            raise
        except Exception as exc:
            # The compact path is an optimisation, not a correctness gate. If
            # a Firestore/runtime incompatibility breaks the collection reads,
            # fall back to the older owner-bound detail path so the browser
            # never silently collapses a full chat to two bookmark snapshots.
            logging.warning(
                "Optimized bookmark transcript read failed; using detail fallback "
                "category=%s",
                safe_exception(exc),
            )
            metadata_page = store.list_turns(
                uid, chat_id, cursor=cursor, limit=limit, newest=newest
            )
            page = {
                "turns": [
                    store.get_turn(uid, chat_id, turn["id"])
                    for turn in metadata_page["turns"]
                    if turn.get("status") == "completed"
                    or (agent_history and turn.get("status") in {"failed", "pending"})
                ],
                "next_cursor": metadata_page.get("next_cursor"),
                "has_more": metadata_page.get("has_more") is True,
            }
        # From the chat's end, later turns stand on the page before this one.
        later = bool(cursor) if newest else page.get("has_more") is True
        running = _running_agent_turn(page["turns"], more=later) if agent_history else None
        if bookmark.get(chat_text_search.INDEXED_FIELD) != chat_text_search.INDEX_VERSION:
            # A chat from before its text was indexed: its messages are read
            # here anyway, page after page to its end. From the end, the pages
            # before the first come only if somebody scrolls that far.
            if newest and (cursor or page.get("has_more") is True):
                chat_text_search.later_whole(db_firestore, uid, chat_id, bookmark_id, entry_ref)
            else:
                chat_text_search.later(
                    db_firestore, uid, chat_id, bookmark_id,
                    [turn for turn in page["turns"] if turn.get("status") in {"completed", "failed"}],
                    whole=None if page.get("has_more") is True else entry_ref)
        return {
            "status": "success",
            "chat_id": chat_id,
            **({"mcp_servers": page["mcp_servers"]} if agent_history and page.get("mcp_servers") else {}),
            # The browser keeps no copy of such a chat (kept-chats.js).
            **({"google_data": True} if page.get("google_data") else {}),
            "turns": [t for t in page["turns"] if _transcript_turn(t, agent_history, running)],
            "next_cursor": page.get("next_cursor"),
            "has_more": page.get("has_more") is True,
            **({"order": "newest"} if newest else {}),
            "running": running,
        }
    except HTTPException:
        raise
    except ChatNotFound:
        raise HTTPException(status_code=404, detail="Chat not found")
    except InvalidChatCursor as exc:
        raise HTTPException(status_code=400, detail="Invalid chat cursor") from exc
    except ChatCursorUnavailable as exc:
        # Missing cursor-signing configuration is a server problem. Reporting it
        # as 400 would make a deployment error look like a bad client request.
        logging.error("bookmark conversation failed: chat cursor signing is not configured")
        raise HTTPException(
            status_code=503, detail="Conversation pagination unavailable"
        ) from exc
    except Exception as exc:
        logging.error(
            "Error loading bookmark conversation category=%s", safe_exception(exc)
        )
        raise HTTPException(status_code=500, detail="Error loading bookmark conversation") from exc


def _zone(name: str):
    from zoneinfo import ZoneInfo
    try:
        return ZoneInfo(name)
    except Exception:
        return ZoneInfo("UTC")


@router.get("/bookmarks/{bookmark_id}/markdown")
@limiter.limit("20/minute")
def download_bookmark_markdown(request: Request, bookmark_id: str,
                               zone: str = Query(default="UTC", max_length=64)):
    """The whole chat as Markdown (chat_export.py), in the reader's language
    and time zone."""
    uid = _bookmark_uid(request)
    if not BOOKMARK_ID_RE.fullmatch(bookmark_id):
        raise HTTPException(status_code=404, detail="Bookmark not found")
    try:
        snap = (db_firestore.collection("users").document(uid)
                .collection("bookmarks").document(bookmark_id).get())
        if not snap.exists:
            raise HTTPException(status_code=404, detail="Bookmark not found")
        bookmark = snap.to_dict() or {}
        chat_id = str(bookmark.get("chat_id") or "")
        turns = chat_export.load_turns(_chat_store(), uid, chat_id) if CHAT_ID_RE.fullmatch(chat_id) else []
        text = chat_export.document(
            bookmark.get("title") or derive_title(bookmark.get("query") or ""),
            turns or chat_export.bookmark_turns(bookmark),
            language=request_language(request), zone=_zone(zone))
    except HTTPException:
        raise
    except ChatNotFound:
        raise HTTPException(status_code=404, detail="Chat not found") from None
    except Exception as exc:
        logging.error("Bookmark markdown failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Error loading bookmark") from exc
    return Response(text, media_type="text/markdown; charset=utf-8")


@router.post("/bookmark")
@limiter.limit("300/minute")
def save_bookmark(request: Request, payload: BookmarkModelRequest):
    data = payload.model_dump()
    id_token     = data.get("id_token")
    question     = data.get("question")
    response_text= data.get("response")
    modelName    = data.get("modelName")
    mode         = data.get("mode")
    sources      = share_snapshots.sanitize_sources(data.get("sources"))
    attachments  = sanitize_attachment_meta(data.get("attachments"))
    previous_question = _clean_previous_question(data.get("previousQuestion"))
    chat_binding = _chat_binding(data)

    if not (id_token and question and response_text and modelName):
        raise HTTPException(status_code=400, detail="Missing required fields.")
    
    try:
        uid = verify_user_token(id_token)
    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except Exception as e:
        raise HTTPException(status_code=401, detail="Authentication failed")
    _enforce_bookmark_uid_rate_limit(uid, "model_save")
    if chat_binding and _temporary_chat(uid, chat_binding["chat_id"]):
        # A temporary chat has no entry in the chats; the page never asks.
        raise HTTPException(status_code=409, detail="A temporary chat isn’t saved to your chats.")

    doc_id = _bookmark_document_id(question, data.get("bookmarkId"))
    
    model_labels = share_snapshots.sanitize_model_labels(
        {modelName: data.get("modelLabel")}, [modelName]
    )
    dataToMerge = {
        "query": question,
        "previous_question": previous_question,
        "timestamp": firestore.SERVER_TIMESTAMP,
        "mode": mode,
        "responses": { modelName: response_text },
        # Merge only this provider's provenance with its answer. Older clients
        # must not leave a previous answer's model version attached to new text.
        "model_labels": {modelName: model_labels.get(modelName, modelName)},
    }
    title = _stable_bookmark_title(uid, question, previous_question, chat_binding)
    if title:
        dataToMerge["title"] = title
    if not previous_question:
        # A regular run reusing the same document id must not inherit a stale
        # archived turn from an older follow-up bookmark.
        dataToMerge["previous_turn"] = {}
    if chat_binding:
        dataToMerge.update(chat_binding)

    if sources is not None:
        dataToMerge["sources"] = sources

    # Anhänge: nur Metadaten (Name/Typ/Größe), nie Dateidaten
    if attachments is not None:
        dataToMerge["attachments"] = attachments
    
    try:
        doc_ref = (
            db_firestore
            .collection("users")
            .document(uid)
            .collection("bookmarks")
            .document(doc_id)
        )
        bm = persistence_guard.write_bookmark(
            uid=uid, doc_ref=doc_ref, patch=dataToMerge, db=db_firestore
        )
        bm["id"] = doc_id

        return {
            "status":  "success",
            "message": f"Bookmark for {modelName} saved.",
            "bookmark": bm
        }
        
    except persistence_guard.PersistenceLimitError as exc:
        status = 413 if exc.code in {"bookmark_too_large", "bookmark_storage_limit"} else 429
        raise HTTPException(status_code=status, detail=exc.message) from None
    except Exception as e:
        raise HTTPException(status_code=500, detail="Error saving bookmark")


AGENT_SHARE_UNAVAILABLE = "This answer can’t be shared any more. Open the chat again and share it from there."
# For a page that cannot show it first.
SHARE_NEEDS_PREVIEW = "This answer was written on your computer. Reload the page to see what the link will show, then share it."


def _public_question(store, uid: str, chat_id: str, message: object) -> str | None:
    """What the page says as the question, None for the whole message. A
    passage of an answer from the user's own computer is no part of it, and
    whether the passage is of one is not looked up word by word: any quote
    stays out in a chat that has such answers."""
    own = agent_memory.user_words(message)
    if own == message or not share_snapshots.has_origin_plan(store._chat_ref(uid, chat_id).collection("turns")):
        return None
    return own.strip() or agent_memory.QUOTE_ONLY_PREFIX.partition(":")[0] + "."


def prepare_agent_share_result(uid: str, chat_id: str, turn_id: str, *, answer: str | None = None,
                               confirmed: connect_share.PlanShareRequest | None = None) -> dict:
    """The pending share result of one owned, completed Agent answer.

    An answer that came from the user's own computer (share_snapshots.
    origin_of) is shared as it is there: from the words the user saw and
    ``confirmed``, else not at all.

    Built from the server-written turn alone (share_snapshots.
    build_agent_pending_result). Its ID is stable per turn, so sharing the
    same answer again reuses the snapshot and its public link. ``answer`` is
    the text a chat entry shows: it must still be this turn's answer.
    """
    store = _chat_store()
    try:
        turn = store.get_turn(uid, chat_id, turn_id)
    except ChatNotFound:
        raise HTTPException(status_code=404, detail="This chat no longer exists.") from None
    if turn.get("execution_mode") != "agent":
        raise HTTPException(status_code=409, detail=AGENT_SHARE_UNAVAILABLE)
    if turn.get("status") != "completed":
        raise HTTPException(status_code=409, detail="This answer didn’t finish, so it can’t be shared.")
    if answer is not None and not _same_consensus(turn.get("consensus"), answer):
        raise HTTPException(status_code=409, detail=AGENT_SHARE_UNAVAILABLE)
    settings = turn.get("agent_settings") if isinstance(turn.get("agent_settings"), dict) else {}
    try:
        chat = store._chat_ref(uid, chat_id).get().to_dict() or {}
        question = _public_question(store, uid, chat_id, turn.get("question"))
    except Exception as exc:
        logging.error("agent share chat read failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Sharing is unavailable right now. Try again.") from exc
    # Gmail, Calendar and Drive content stays private: a tool marks the chat
    # when it brings Google data in mid-answer, the turn when it was chosen.
    if settings.get("google_data") or settings.get("google_selection") or chat.get("google_data"):
        raise HTTPException(
            status_code=409,
            detail="Answers in a chat with your Google data can’t be shared publicly.",
        )
    # A share outlives its chat (30 days); a temporary chat leaves nothing behind.
    if chat.get("temporary") is True:
        raise HTTPException(status_code=409, detail="Answers in a temporary chat can’t be shared.")
    if own := bool(share_snapshots.origin_of(turn)):
        if confirmed is None:
            raise HTTPException(status_code=409, detail=SHARE_NEEDS_PREVIEW)
        payload = connect_share.build(uid, **confirmed.model_dump())
    elif confirmed is not None:
        # consens names itself as the author only of words it has itself.
        raise HTTPException(status_code=409, detail=AGENT_SHARE_UNAVAILABLE)
    else:
        payload = share_snapshots.build_agent_pending_result(uid, turn, question=question)
    if payload is None:
        raise HTTPException(status_code=409, detail="This answer is empty, so there is nothing to share.")
    if own:
        stable = connect_share.result_id(payload)
    else:
        # One vote subject per agent turn, however often it is shared.
        payload["vote_subject_id"] = f"agent:{turn_id}"
        stable = share_snapshots.agent_pending_result_id(uid, chat_id, turn_id)
    try:
        result_id = share_snapshots.save_pending_result(payload, db=db_firestore, result_id=stable)
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=409, detail="This account is being deleted.") from None
    except Exception as exc:
        logging.error("prepare_agent_share_result failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="This answer couldn’t be prepared for sharing. Try again.") from exc
    return {"status": "success", "result_id": result_id}


@router.post("/bookmark/consensus/share-result")
@limiter.limit("10/minute")
def prepare_bookmark_share_result(request: Request, data: dict = Body(...)):
    """Create or reuse a share/watch pending result for an owned bookmark."""
    id_token = extract_id_token(request, data)
    bookmark_id = str(data.get("bookmarkId") or "").strip()
    if not id_token or not re.fullmatch(r"[A-Za-z0-9_]{1,100}", bookmark_id):
        raise HTTPException(status_code=400, detail="Missing or invalid bookmark id.")
    try:
        uid = verify_user_token(id_token)
    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except Exception as exc:
        raise HTTPException(status_code=401, detail="Authentication failed") from exc

    doc_ref = (
        db_firestore.collection("users").document(uid)
        .collection("bookmarks").document(bookmark_id)
    )
    snap = doc_ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="Bookmark not found.")
    bookmark = snap.to_dict() or {}
    expected_version = str(data.get("expectedVersion") or "").strip().lower()
    if expected_version and (
        not re.fullmatch(r"[0-9a-f]{64}", expected_version)
        or not hmac.compare_digest(expected_version, _bookmark_share_version(bookmark))
    ):
        raise HTTPException(
            status_code=409,
            detail="Bookmark changed. Reopen it before sharing.",
        )
    responses = bookmark.get("responses")
    responses = responses if isinstance(responses, dict) else {}
    consensus_text = str(responses.get("consensus") or "").strip()
    if bookmark.get("execution_mode") == "agent" or bookmark.get("mode") == "Agent":
        # An Agent chat's entry names its latest turn; the share is that
        # turn's answer (older pages still open ask here).
        binding = _stored_chat_binding(bookmark)
        if not binding:
            raise HTTPException(status_code=409, detail=AGENT_SHARE_UNAVAILABLE)
        return prepare_agent_share_result(
            uid, binding["chat_id"], binding["turn_id"], answer=consensus_text
        )
    if not consensus_text:
        raise HTTPException(status_code=400, detail="This bookmark has no consensus result.")

    # A pending result is written only by the server (consensus engine or the
    # turn-based rebuild below), so a live one can be shared as it is.
    existing_id = str(bookmark.get("share_result_id") or "").strip()
    if share_snapshots.pending_result_is_available(uid, existing_id, db=db_firestore):
        return {"status": "success", "result_id": existing_id, "created": False}

    # A public share must never show what a browser claimed. The
    # model save (POST /bookmark) still writes `query`, `sources` and model
    # labels of this document, so a new share is built from the completed
    # chat turn the consensus was saved from instead. A legacy bookmark
    # without a turn can only reuse its live pending result above.
    turn = _completed_turn_payload(uid, _stored_chat_binding(bookmark))
    if turn is None or not _same_consensus(turn["consensus"], consensus_text):
        raise HTTPException(
            status_code=409,
            detail="This saved consensus can no longer be shared. Ask the question again to share it.",
        )
    included_providers, model_labels = _model_provenance(turn["included_models"])
    model_labels.update(turn["model_labels"])
    # The bookmark's structured differences are server-written (consensus
    # save, Resolve round) and may carry a Resolve result the turn lacks; the
    # consensus check above binds them to this turn.
    differences_data = responses.get("differences_data")
    if not isinstance(differences_data, dict):
        differences_data = turn["differences_data"]
    payload = share_snapshots.build_pending_result(
        uid=uid,
        question=turn["question"],
        consensus_md=turn["consensus"],
        differences_data=differences_data,
        differences_text=turn["differences"],
        model_sources=turn["sources"] or [],
        included_providers=included_providers,
        model_labels=model_labels,
        # Written only by the consensus save; the turn keeps the requested engine.
        consensus_model=bookmark.get("consensus_model") or turn["consensus_model"],
    )
    if payload is None:
        raise HTTPException(status_code=400, detail="This bookmark cannot be shared.")
    vote_subject_id = str(
        bookmark.get("vote_subject_id") or existing_id or "bookmark:" + bookmark_id
    )
    payload["vote_subject_id"] = vote_subject_id
    try:
        result_id = share_snapshots.save_pending_result(payload, db=db_firestore)
        persistence_guard.write_bookmark(
            uid=uid,
            doc_ref=doc_ref,
            patch={
                "share_result_id": result_id,
                "vote_subject_id": vote_subject_id,
            },
            db=db_firestore,
            current_guard=(
                lambda current: hmac.compare_digest(
                    expected_version, _bookmark_share_version(current)
                )
            ) if expected_version else None,
        )
    except persistence_guard.PersistenceConflictError:
        raise HTTPException(
            status_code=409,
            detail="Bookmark changed. Reopen it before sharing.",
        ) from None
    except Exception as exc:
        logging.error(
            "prepare_bookmark_share_result failed category=%s",
            safe_exception(exc),
        )
        raise HTTPException(status_code=500, detail="Could not prepare bookmark for sharing.") from exc
    return {"status": "success", "result_id": result_id, "created": True}


@router.delete("/bookmark")
def delete_bookmark(data: BookmarkDeleteRequest):
    data = data.model_dump()
    id_token = data.get("id_token")
    bookmark_id = data.get("bookmarkId")
    
    if not id_token or not bookmark_id:
        raise HTTPException(status_code=400, detail="Missing required fields.")
    
    try:
        uid = verify_user_token(id_token)
    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except Exception as e:
        raise HTTPException(status_code=401, detail="Authentication failed")
    
    store = _chat_store()
    chat_id = _delete_chat_entry(uid, bookmark_id, store, started_chat_id=data.get("chatId"))
    if chat_id:
        # Run the cascade now; a failure stays queued and observable on the job
        # document, so the confirmed deletion is still completed later.
        store.run_chat_deletion(uid, chat_id)

    return {"status": "success", "message": "Bookmark deleted."}


def _delete_chat_entry(uid, bookmark_id, store, *, started_chat_id=None):
    """Deletes one bookmark and queues its chat's deletion; returns the id of
    the chat whose cascade is still to run (run_chat_deletion), or None."""
    ref = (
        db_firestore.collection("users").document(uid)
        .collection("bookmarks").document(bookmark_id)
    )
    # The bookmark is the only visible handle on its chat. Commit the chat's
    # durable deletion job (tombstone + counter + job in one transaction)
    # BEFORE removing that handle: if the process dies anywhere after this
    # point, the hourly retention loop still finishes the cascade.
    try:
        snapshot = ref.get()
        bound = (snapshot.to_dict() or {}) if snapshot.exists else {}
    except Exception:
        raise HTTPException(status_code=500, detail="Error deleting bookmark")
    chat_id = str(bound.get("chat_id") or "")
    if not snapshot.exists and started_chat_id:
        # A stopped Agent message saves its chat's entry once the stop has
        # settled (routers/agent.py _save_interrupted). Deleted before that,
        # the chat goes now, and that late save finds no active chat.
        chat_id = str(started_chat_id)
    queued = False
    if CHAT_ID_RE.fullmatch(chat_id):
        try:
            store.request_chat_deletion(uid, chat_id)
            queued = True
        except ChatNotFound:
            pass
        except persistence_guard.AccountDeletionInProgress:
            raise HTTPException(status_code=403, detail="This account is being deleted.") from None
        except Exception as exc:
            logging.error(
                "Chat deletion job could not be queued category=%s",
                safe_exception(exc),
            )
            # Nothing was deleted yet, so an honest error lets the user retry.
            raise HTTPException(status_code=500, detail="Error deleting bookmark") from None

    try:
        deleted = persistence_guard.delete_bookmark(
            uid=uid, doc_ref=ref, db=db_firestore
        )
    except Exception:
        # The chat is already queued for deletion; retrying the bookmark
        # delete is safe and the job stays idempotent.
        raise HTTPException(status_code=500, detail="Error deleting bookmark")
    # A notification or a line on the Lock Screen would lead nowhere now.
    push.over(uid, bookmark_id)

    late_chat_id = str((deleted or {}).get("chat_id") or "")
    if not queued and late_chat_id != chat_id and CHAT_ID_RE.fullmatch(late_chat_id):
        # The bookmark gained a chat binding between the read and the delete.
        try:
            store.request_chat_deletion(uid, late_chat_id)
            chat_id, queued = late_chat_id, True
        except ChatNotFound:
            pass
        except Exception as exc:
            logging.error(
                "Chat deletion job could not be queued category=%s",
                safe_exception(exc),
            )

    # An entry without a chat is searched under its own name, and one that has
    # a chat now may have been without. The queued chat goes either way.
    try:
        chat_text_search.delete_for_chat(db_firestore, uid, f"{chat_text_search.SAVED}{bookmark_id}")
        chat_text_packs.forget_entry(db_firestore, uid, bookmark_id)
    except Exception as exc:
        logging.error("Chat texts of a bookmark not deleted category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail="Error deleting bookmark") from None

    return chat_id if queued else None
