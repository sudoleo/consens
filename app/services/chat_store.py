"""Owner-scoped persistence primitives for additive chat history.

This service deliberately does not call any LLM. It owns Firestore paths,
transactions, cursors, lifecycle validation, and the response-field allowlists
for chats, turns, and model answers.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import random
import re
import secrets
import threading
import time
import unicodedata
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Callable, Sequence, TypeVar
from weakref import WeakValueDictionary

from firebase_admin import firestore
from google.api_core.datetime_helpers import DatetimeWithNanoseconds
from google.api_core.exceptions import Aborted
from google.cloud.firestore_v1.base_query import FieldFilter
from google.cloud.firestore_v1.field_path import FieldPath

import app.core.config as cfg
from app.core.observability import safe_exception
from app.core.storage_patience import carried
from app.services import persistence_guard
from app.services.agent_run_memory import agent_run_memory
from app.services.llm.attachments import normalize_attachment_meta
from app.services.share_snapshots import (
    MAX_CONSENSUS_CHARS,
    MAX_DIFFERENCES_TEXT_CHARS,
    MAX_SOURCES,
    PROVIDER_ORDER,
    SHARE_ID_LENGTH,
    is_valid_share_id,
    sanitize_differences_data,
    sanitize_model_labels,
    sanitize_sources,
)


CHAT_SCHEMA_VERSION = 1
TURN_SCHEMA_VERSION = 1
AGENT_TURN_SCHEMA_VERSION = 2
MODEL_ANSWER_SCHEMA_VERSION = 1
CHAT_STATUS_ACTIVE = "active"
TURN_STATUS_PENDING = "pending"
TURN_STATUS_COMPLETED = "completed"
TURN_STATUS_FAILED = "failed"

PROVIDER_DOCUMENT_IDS = {
    label: provider for provider, label in cfg.PROVIDER_LABEL_BY_ID.items()
}
MAX_MODEL_ANSWERS = cfg.MAX_RUN_FAMILIES
# The turns of an opened chat, read beside the check of the chat itself.
_PAGE_READS = ThreadPoolExecutor(max_workers=8, thread_name_prefix="chat-page-read")
# Neue Anlaeufe einer Transaktion, deren Lesen Firestore abbricht (_transaction).
TRANSACTION_READ_ATTEMPTS = 4
FAILED_TURN_ERROR_CODES = frozenset({
    "agent_failed",
    "consensus_failed",
    # The synthesis stopped at the output limit or was interrupted.
    "consensus_incomplete",
    # The synthesis phase used up its time budget.
    "synthesis_time_limit",
    "cancelled",
    "insufficient_answers",
    "persistence_interrupted",
    # A pending turn whose browser binding is gone (reload, closed tab). No run
    # can ever finish it, so it is retired instead of pending forever.
    "abandoned",
})

# Far beyond any legitimate run, including deep search plus judge retries, so a
# slow-but-live turn is never retired out from under its own consensus call.
ABANDONED_TURN_MAX_AGE_SECONDS = 30 * 60
ABANDONED_TURN_SWEEP_LIMIT = 10

CHAT_TITLE_MAX_LENGTH = 120
# Fallback only. The effective limit is the SAME one the Consensus pipeline
# caps the question with (see _question_max_length).
QUESTION_MAX_LENGTH_FALLBACK = 8_000
MODE_MAX_LENGTH = 40
MODEL_NAME_MAX_LENGTH = 120
SELECTED_MODELS_MAX_ITEMS = 8
CLIENT_REQUEST_ID_MAX_LENGTH = 128
LATEST_QUESTION_PREVIEW_MAX_LENGTH = 300
CONSENSUS_MAX_LENGTH = MAX_CONSENSUS_CHARS
DIFFERENCES_MAX_LENGTH = MAX_DIFFERENCES_TEXT_CHARS
MODEL_LABEL_MAX_LENGTH = 80
MODEL_ANSWER_MAX_LENGTH_FALLBACK = 40_000
MODEL_SOURCES_MAX_ITEMS = MAX_SOURCES
TURN_SOURCES_MAX_ITEMS = MAX_SOURCES
RESULT_ID_MAX_LENGTH = SHARE_ID_LENGTH
# The self-contained question a saved Consensus turn may carry (nothing
# writes it any more), bounded when it is read back.
RESOLVED_QUESTION_MAX_LENGTH = 400
ERROR_CODE_MAX_LENGTH = max(len(code) for code in FAILED_TURN_ERROR_CODES)

CHAT_PAGE_SIZE = 30
CHAT_PAGE_SIZE_MAX = 50
TURN_PAGE_SIZE = 50
TURN_PAGE_SIZE_MAX = 100
# Documents per batched get when a turn page loads its model answers.
MODEL_ANSWER_BATCH_SIZE = 100

# Harte Obergrenzen pro Eigentuemer. Chats und Turns kosten KEINEN Usage-Slot:
# beide Endpoints schreiben nach Firestore, ohne dass je ein Modell laeuft. Ohne
# Deckel kann ein eingeloggtes Konto beliebig viele Dokumente anlegen -- reines
# Speicherwachstum auf Kosten des Betreibers, und der Abandoned-Sweep raeumt
# nichts weg (er setzt haengende Turns nur auf "failed"). Der Deckel ist ein
# Netz gegen Missbrauch, keine Grenze fuer echte Nutzung: 200 Chats erreicht
# taeglicher Gebrauch in wenigen Monaten, und dann hiesse es, von Hand zu
# loeschen. Archivierte Chats zaehlen mit, sie liegen weiter in Firestore.
MAX_CHATS_PER_OWNER = 2000
MAX_TURNS_PER_CHAT = 500
OPENED_CHATS_KEPT = 64
# The app context of an Agent question (date, model, what happened since the
# last message), bounded so a turn document stays small. create_turn refuses a
# longer one, and the chat's next message would carry the same notes again: a
# note without a small size of its own is cut to the room (routers/agent.py).
MAX_APP_CONTEXT_CHARS = 16_000

# Ticked checklist boxes of an answer ("- [ ] item"): their positions in the
# answer, kept on the turn (static/js/task-checks.js). Absent until the reader
# ticks one; the boxes then show what the answer wrote ("[x]" ticked).
MAX_TASK_ITEMS = 200

# A chat no bookmark points to is out of reach: the bookmark is its only
# handle in the app. The browser creates the chat before the first turn, so an
# Agent message refused up front (premium model, rate limit, Stop right after
# sending) or a run that failed before anything was saved leaves one behind.
# They count against MAX_CHATS_PER_OWNER, so a user would be told to delete a
# visible conversation while invisible ones hold the quota. When the limit is
# hit, such chats are deleted first. The age keeps a chat whose first run is
# still on its way (Agent runs end within minutes) out of reach.
UNREACHABLE_CHAT_MIN_AGE = timedelta(hours=1)
UNREACHABLE_CHAT_RECLAIM_LIMIT = 25

CHAT_STATUS_DELETING = "deleting"
# Durable single-chat deletion jobs. The job is written in the SAME transaction
# that tombstones the chat (status "deleting", counter decremented once), so a
# crash between removing the visible handle (bookmark) and finishing the
# cascade can never strand a transcript: the hourly retention loop resumes it.
# The document id is a hash, so neither UID nor chat id appears in the path;
# the body holds only those two ids plus retry metadata, never content.
CHAT_DELETION_JOBS_COLLECTION = "chat_deletion_jobs"
CHAT_DELETION_JOB_SCHEMA_VERSION = 1
CHAT_DELETION_RETRY_BASE_SECONDS = 60
CHAT_DELETION_RETRY_MAX_SECONDS = 6 * 60 * 60
CHAT_DELETION_SWEEP_LIMIT = 100
# Temporary chats (docs/codebase-map.md "Temporäre Chats"):
# an Agent chat with ``temporary: true`` has no bookmark and no share and
# writes nothing to memory. The browser deletes it when the user leaves it;
# this registry is the guarantee for a closed tab: one document per chat
# (hashed id, like a deletion job), written in the transaction that creates
# the chat and renewed with each of its turns, whose ``expires_at`` the hourly
# retention loop sweeps (expire_temporary_chats, single-field index).
TEMPORARY_CHATS_COLLECTION = "temporary_chats"
# What the app promises (privacy policy, read_settings): deleted at the
# latest a day after its last message. The sweep runs hourly
# (retention_maintenance), so the deadline comes an hour earlier.
TEMPORARY_CHAT_DELETED_WITHIN = timedelta(hours=24)
TEMPORARY_CHAT_TTL = TEMPORARY_CHAT_DELETED_WITHIN - timedelta(hours=1)
TEMPORARY_CHAT_SWEEP_LIMIT = 100
TEMPORARY_CHAT_RETRY = timedelta(hours=1)

_ID_RE = re.compile(r"[0-9a-f]{32}")
_CLIENT_REQUEST_ID_RE = re.compile(
    rf"[A-Za-z0-9][A-Za-z0-9._:-]{{0,{CLIENT_REQUEST_ID_MAX_LENGTH - 1}}}"
)
_CURSOR_VERSION = 2
_MAX_FIRESTORE_INTEGER = 9_223_372_036_854_775_807
# 1 to 9 digits: a Firestore timestamp's rfc3339() drops trailing zeros
# (…20.106Z), but keeps them (…20.106000Z) for the copy to_dict() returns,
# which has lost its nanoseconds. Both name the same moment.
_CURSOR_TIMESTAMP_RE = re.compile(
    r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{1,9}Z"
)
_T = TypeVar("_T")

# Owners whose chat counter this process has seen in place (create_chat):
# checking costs a round trip before every new chat, and a counter, once set
# up, stays.
_COUNTED_OWNERS = OrderedDict()
_COUNTED_OWNERS_LOCK = threading.Lock()
_COUNTED_OWNERS_MAX = 4096
_CHAT_CREATIONS = WeakValueDictionary()


def _counted(db, uid: str, seen: bool = False) -> bool:
    key = (id(db), uid)
    with _COUNTED_OWNERS_LOCK:
        if seen:
            _COUNTED_OWNERS[key] = True
            _COUNTED_OWNERS.move_to_end(key)
            while len(_COUNTED_OWNERS) > _COUNTED_OWNERS_MAX:
                _COUNTED_OWNERS.popitem(last=False)
        return key in _COUNTED_OWNERS


class _CursorTimestamp(DatetimeWithNanoseconds):
    """Immutable timestamp whose nanoseconds survive Firestore query copying.

    google-cloud-firestore deep-copies dict cursors. The installed SDK's base
    ``DatetimeWithNanoseconds`` loses its private nanosecond remainder during
    that copy, so an immutable self-copy keeps the signed boundary lossless.
    """

    def __deepcopy__(self, memo):
        return self


class ChatStoreError(Exception):
    """Base class for expected chat-store failures."""


class ChatNotFound(ChatStoreError):
    pass


class InvalidChatCursor(ChatStoreError):
    pass


class ChatCursorUnavailable(ChatStoreError):
    pass


class ChatIdempotencyConflict(ChatStoreError):
    pass


class TurnStatusConflict(ChatStoreError):
    pass


class AnswerStillRunning(TurnStatusConflict):
    """The next question of a chat whose answer is still being written."""


class TurnNotResumable(TurnStatusConflict):
    """A continuation cannot follow a different answer or a copy of the original."""


class ChatQuotaExceeded(ChatStoreError):
    """Ein Eigentuemer-Limit (Chats pro Konto, Turns pro Chat) ist erreicht."""

    def __init__(self, message: str, *, error_code: str):
        super().__init__(message)
        self.error_code = error_code


class ChatWorkspaceWaiting(ChatStoreError):
    """A deleted chat is gone from the database while its part in the
    workspace waits on its job; ``category``: the provider's failure."""

    def __init__(self, category: str):
        super().__init__(category)
        self.category = category


def normalize_title(value: object) -> str:
    text = _collapse_whitespace(value)
    if len(text) > CHAT_TITLE_MAX_LENGTH:
        raise ValueError(f"title must be at most {CHAT_TITLE_MAX_LENGTH} characters")
    return text


def derive_title(question: object) -> str:
    """The first words of a message, or of the passage it consists of."""
    from app.services.agent_memory import QUOTE_ONLY_PREFIX, user_words
    if isinstance(question, str):
        question = user_words(question).strip() or question.removeprefix(QUOTE_ONLY_PREFIX)
    return _collapse_whitespace(question)[:CHAT_TITLE_MAX_LENGTH]


def _question_max_length() -> int:
    try:
        value = int(cfg.get_consensus_question_char_limit())
    except (TypeError, ValueError):
        value = QUESTION_MAX_LENGTH_FALLBACK
    return max(1, value)


def normalize_question(value: object) -> str:
    if isinstance(value, str):
        value = unicodedata.normalize("NFKC", value).strip()
    return validate_question(value)


def validate_question(text: object) -> str:
    # Indentation, compatibility characters such as ³ and even trailing spaces
    # inside a code sample belong to the message the model must see.
    if not isinstance(text, str):
        raise ValueError("question must be a string")
    if not text.strip():
        raise ValueError("question must not be empty")
    limit = _question_max_length()
    if len(text) > limit:
        raise ValueError(f"question must be at most {limit} characters")
    return text


def normalize_mode(value: object) -> str:
    text = _collapse_whitespace(value)
    if not text:
        raise ValueError("mode must not be empty")
    if len(text) > MODE_MAX_LENGTH:
        raise ValueError(f"mode must be at most {MODE_MAX_LENGTH} characters")
    return text


def normalize_model_name(value: object, *, field_name: str = "model") -> str:
    text = _collapse_whitespace(value)
    if not text:
        raise ValueError(f"{field_name} must not be empty")
    if len(text) > MODEL_NAME_MAX_LENGTH:
        raise ValueError(
            f"{field_name} must be at most {MODEL_NAME_MAX_LENGTH} characters"
        )
    return text


def normalize_selected_models(value: object) -> list[str]:
    if not isinstance(value, list):
        raise ValueError("selected_models must be a list")
    if not value:
        raise ValueError("selected_models must not be empty")
    if len(value) > SELECTED_MODELS_MAX_ITEMS:
        raise ValueError(
            f"selected_models must contain at most {SELECTED_MODELS_MAX_ITEMS} items"
        )
    normalized: list[str] = []
    seen: set[str] = set()
    for item in value:
        model = normalize_model_name(item, field_name="selected_models item")
        if model not in seen:
            normalized.append(model)
            seen.add(model)
    return normalized


def normalize_client_request_id(value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("client_request_id must be a string")
    text = unicodedata.normalize("NFKC", value).strip()
    if not _CLIENT_REQUEST_ID_RE.fullmatch(text):
        raise ValueError(
            "client_request_id must be 1-128 ASCII letters, digits, dots, "
            "underscores, colons, or hyphens"
        )
    return text


def latest_question_preview(value: object) -> str:
    return _collapse_whitespace(value)[:LATEST_QUESTION_PREVIEW_MAX_LENGTH]


def normalize_provider(value: object) -> str:
    if not isinstance(value, str):
        raise ValueError("provider must be a supported provider")
    candidate = unicodedata.normalize("NFKC", value).strip().lower()
    for provider, document_id in PROVIDER_DOCUMENT_IDS.items():
        if candidate in {provider.lower(), document_id}:
            return provider
    raise ValueError("provider must be a supported provider")


def normalize_result_id(value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("result_id must be a valid result identifier")
    result_id = unicodedata.normalize("NFKC", value).strip()
    if not result_id:
        return None
    if len(result_id) > RESULT_ID_MAX_LENGTH or not is_valid_share_id(result_id):
        raise ValueError("result_id must be a valid result identifier")
    return result_id


def normalize_error_code(value: object) -> str:
    if not isinstance(value, str):
        raise ValueError("error_code must be an allowed code")
    error_code = unicodedata.normalize("NFKC", value).strip().lower()
    if (
        len(error_code) > ERROR_CODE_MAX_LENGTH
        or error_code not in FAILED_TURN_ERROR_CODES
    ):
        raise ValueError("error_code must be an allowed code")
    return error_code


def _bounded_text(
    value: object,
    limit: int,
    *,
    field_name: str,
    required: bool = False,
) -> str:
    if not isinstance(value, str):
        if required:
            raise ValueError(f"{field_name} must be a string")
        return ""
    text = unicodedata.normalize("NFKC", value).strip()
    if required and not text:
        raise ValueError(f"{field_name} must not be empty")
    return text[:limit].rstrip()


def _model_answer_char_limit() -> int:
    try:
        value = int(cfg.get_consensus_answer_char_limit())
    except (TypeError, ValueError):
        value = MODEL_ANSWER_MAX_LENGTH_FALLBACK
    return max(1, value)


def normalize_turn_sources(value: object) -> list[dict]:
    return sanitize_sources(value)


def normalize_turn_differences_data(value: object) -> dict | None:
    sanitized = sanitize_differences_data(value)
    if sanitized is None:
        return None
    raw_agreement = value.get("agreement") if isinstance(value, dict) else None
    raw_score = raw_agreement.get("score") if isinstance(raw_agreement, dict) else None
    if isinstance(raw_agreement, dict) and raw_agreement.get("coverage_status") == "insufficient":
        sanitized["agreement"]["score"] = None
    elif not _valid_supplied_score(raw_score):
        agreement = sanitized.get("agreement")
        if isinstance(agreement, dict):
            agreement.pop("score", None)
    return sanitized


def _valid_supplied_score(value: object) -> bool:
    if isinstance(value, bool) or value is None:
        return False
    try:
        int(value)
    except (TypeError, ValueError, OverflowError):
        return False
    return True


def normalize_task_checks(value: object) -> list[int]:
    if not isinstance(value, list):
        raise ValueError("Task checks must be a list")
    if len(value) > MAX_TASK_ITEMS:
        raise ValueError(f"At most {MAX_TASK_ITEMS} task checks")
    checks = set()
    for item in value:
        if isinstance(item, bool) or not isinstance(item, int) or not 0 <= item < MAX_TASK_ITEMS:
            raise ValueError("Task checks are item positions")
        checks.add(item)
    return sorted(checks)


def branch_servers(chat):
    if chat.get("execution_mode") != "agent" or chat.get("google_data") or chat.get("temporary") or chat.get("side_of"):
        return []
    return chat.get("mcp_servers") or []


def chat_metadata(chat_id: object, data: object, *, compact: bool = False) -> dict:
    source = data if isinstance(data, dict) else {}
    result = {
        "id": str(chat_id),
        "title": str(source.get("title") or ""),
        "status": str(source.get("status") or ""),
        "created_at": source.get("created_at"),
        "updated_at": source.get("updated_at"),
        "turn_count": _safe_non_negative_int(source.get("turn_count")),
        "latest_question": str(source.get("latest_question") or ""),
        "execution_mode": source.get("execution_mode", "consensus"),
    }
    if source.get("temporary") is True:
        result["temporary"] = True
    if not compact:
        result = {
            "schema_version": _safe_positive_int(
                source.get("schema_version"), CHAT_SCHEMA_VERSION
            ),
            **result,
        }
    return result


def turn_metadata(turn_id: object, data: object) -> dict:
    source = data if isinstance(data, dict) else {}
    result = {
        "schema_version": _safe_positive_int(
            source.get("schema_version"), TURN_SCHEMA_VERSION
        ),
        "id": str(turn_id),
        "position": _safe_positive_int(source.get("position"), 0),
        "status": str(source.get("status") or ""),
        "question": str(source.get("question") or ""),
        "mode": str(source.get("mode") or ""),
        "execution_mode": source.get("execution_mode", "consensus"),
        # Persisted name of the Reasoning switch.
        "deep_search": source.get("deep_search") is True,
        "selected_models": [
            str(item) for item in source.get("selected_models", [])
            if isinstance(item, str)
        ],
        "consensus_model": str(source.get("consensus_model") or ""),
        "created_at": source.get("created_at"),
        "updated_at": source.get("updated_at"),
    }
    # Die Anhänge der Frage. Sie gehören zu DIESEM Turn: eine Folgefrage ohne
    # Datei darf die Dateien der vorigen nicht mehr wegräumen, und ein Turn im
    # Verlauf muss weiterhin zeigen können, dass eine Datei dabei war. Nur
    # Metadaten – die Dateien selbst werden nie gespeichert.
    attachments = normalize_attachment_meta(source.get("attachments"))
    if attachments:
        result["attachments"] = attachments
    client_request_id = source.get("client_request_id")
    if isinstance(client_request_id, str) and client_request_id:
        result["client_request_id"] = client_request_id
    context_version_id = source.get("context_version_id")
    if isinstance(context_version_id, str) and _ID_RE.fullmatch(context_version_id):
        result["context_version_id"] = context_version_id
    # Die selbststehende Lesart einer Folgefrage: nur gespeicherte
    # Consensus-Turns tragen sie noch, geschrieben wird sie nicht mehr.
    resolved_question = source.get("resolved_question")
    if isinstance(resolved_question, str) and resolved_question.strip():
        result["resolved_question"] = " ".join(
            resolved_question.split()
        )[:RESOLVED_QUESTION_MAX_LENGTH]
    for field in ("completed_at", "failed_at"):
        if source.get(field) is not None:
            result[field] = source.get(field)
    if "answer_count" in source:
        result["answer_count"] = min(
            MAX_MODEL_ANSWERS,
            _safe_non_negative_int(source.get("answer_count")),
        )
    score = source.get("agreement_score")
    if isinstance(score, int) and not isinstance(score, bool) and 0 <= score <= 100:
        result["agreement_score"] = score
    error_code = source.get("error_code")
    if isinstance(error_code, str) and error_code in FAILED_TURN_ERROR_CODES:
        result["error_code"] = error_code
    return result


def model_answer_metadata(data: object) -> dict | None:
    source = data if isinstance(data, dict) else {}
    try:
        provider = normalize_provider(source.get("provider"))
    except ValueError:
        return None
    answer = source.get("answer")
    if not isinstance(answer, str) or not answer:
        return None
    labels = sanitize_model_labels(
        {provider: source.get("model_label")},
        [provider],
    )
    result = {
        "schema_version": _safe_positive_int(
            source.get("schema_version"), MODEL_ANSWER_SCHEMA_VERSION
        ),
        "provider": provider,
        "model_label": labels.get(provider, provider)[:MODEL_LABEL_MAX_LENGTH],
        "answer": answer[:_model_answer_char_limit()],
        "sources": sanitize_sources(source.get("sources")),
    }
    for field in ("created_at", "updated_at"):
        if source.get(field) is not None:
            result[field] = source.get(field)
    return result


def replaceable(turn: dict) -> bool:
    """A failed Agent message with nothing to keep: no answer, no work of its
    own and nothing the user wrote into it meanwhile. Asked again, the new
    message stands in its place (create_turn ``replaces``)."""
    return (turn.get("execution_mode") == "agent" and turn.get("status") == TURN_STATUS_FAILED
            and not str(turn.get("assistant_response") or turn.get("consensus") or "").strip()
            and not turn.get("agent_work_record") and not turn.get("agent_user_notes") and not turn.get("made_images"))


def watch_run_of(turn: dict) -> dict:
    """The Watch's run a message belongs to: its own (agent_watches.start_run),
    or the one the user asked again (create_turn ``replaces``). {} for any other."""
    run = (turn.get("agent_settings") or {}).get("watch_run") or turn.get("asked_watch_run")
    return run if isinstance(run, dict) else {}


def turn_detail(turn_id: object, data: object, model_answers: dict[str, dict]) -> dict:
    source = data if isinstance(data, dict) else {}
    if source.get("execution_mode") == "agent" and "assistant_response" in source:
        # Existing history consumers read `consensus`; storage keeps the
        # single-model answer under its own domain name, without duplicating it.
        source = {**source, "consensus": source["assistant_response"]}
    result = turn_metadata(turn_id, source)
    if source.get("execution_mode") == "agent":
        text = source.get("consensus", "")
        # Agent reviews bind to the exact provider text. The shared legacy
        # projection trims, NFKC-normalizes and truncates Consensus prose,
        # which would invalidate a completed review even on trailing newlines.
        # Agent output is already bounded at generation/storage time.
        result["assistant_response"] = result["consensus"] = text if isinstance(text, str) else ""
        for field in ("agent_settings", "agent_activity", "agent_usage", "agent_finish_reason", "agent_reasoning_truncated", "agent_review", "agent_failure", "agent_memory", "agent_watch", "agent_watch_run", "agent_watch_again", "agent_settings_proposal", "agent_vm", "agent_pull_request",
                      # Which limit ended its work (reason code, steps, seconds): the
                      # page says so under the answer (agent-review.js wrapUpNote).
                      "agent_wrap_up",
                      # What the message field offers next (next_message.py).
                      "suggested_next", "open_questions"):
            if field in source:
                result[field] = source[field]
        # Its answer stands while its reviewers still work (agent_runs.hand_over):
        # the transcript shows it in its place (routers/bookmarks.py).
        if source.get("status") == "pending" and source.get("agent_answer_fixed_at") is not None:
            result["agent_answer_fixed"] = True
        # With findings_to_agent the header above the answer gives the time
        # until the answer stood, not until its review and correction ended
        # (agent-activity.js savedDuration).
        settings = source.get("agent_settings") if isinstance(source.get("agent_settings"), dict) else {}
        if settings.get("findings_to_agent") is True and source.get("agent_answer_fixed_at") is not None:
            result["agent_answer_fixed_at"] = source["agent_answer_fixed_at"]
        # The turn has a work log (agent_work_log): its view loads it through
        # its own endpoint.
        if source.get("work_log_expires_at"):
            result["agent_work_log"] = {"incomplete": bool(source.get("work_log_incomplete"))}
        # How long it waited for the user (agent_holds stays on the document):
        # "Thought for …" leaves that out, as the turn's own clock does
        # (agent-activity.js savedDuration).
        holds = source.get("agent_holds")
        waited = sum(hold["seconds"] for hold in holds if isinstance(hold, dict)
                     and type(hold.get("seconds")) in (int, float) and hold["seconds"] > 0) if isinstance(holds, list) else 0
        if waited:
            result["agent_wait_seconds"] = round(waited, 1)
        if source.get("made_images"):
            result["made_images"] = source["made_images"]
        if replaceable(source):
            result["replaceable"] = True
        # The files it changed in the workspace (agent_changes.py), under the
        # name an answer of the user's own plan has for them.
        if isinstance(source.get("agent_changes"), dict):
            result["changes"] = source["agent_changes"]
        # Up to here the conversation took place somewhere else (carried_chats.py).
        if isinstance(source.get("carried"), dict):
            result["carried"] = source["carried"]
        # It was written on the user's own computer (share_snapshots.origin_of),
        # and what names that computer in its words, for the page that shares it.
        for field in ("answer_origin", "place_names"):
            if source.get(field):
                result[field] = source[field]
    if "consensus" in source:
        if source.get("execution_mode") != "agent":
            result["consensus"] = _bounded_text(
                source.get("consensus"), CONSENSUS_MAX_LENGTH, field_name="consensus"
            )
    if "differences" in source:
        result["differences"] = _bounded_text(
            source.get("differences"),
            DIFFERENCES_MAX_LENGTH,
            field_name="differences",
        )
    if "differences_data" in source:
        result["differences_data"] = normalize_turn_differences_data(
            source.get("differences_data")
        )
    if "sources" in source:
        result["sources"] = normalize_turn_sources(source.get("sources"))
    if "included_models" in source:
        included = source.get("included_models")
        result["included_models"] = [
            provider
            for provider in PROVIDER_ORDER
            if isinstance(included, list) and provider in included
        ][:MAX_MODEL_ANSWERS]
    if "result_id" in source:
        try:
            stored_result_id = normalize_result_id(source.get("result_id"))
        except ValueError:
            stored_result_id = None
        if stored_result_id is not None:
            result["result_id"] = stored_result_id
    if "task_checks" in source:
        try:
            result["task_checks"] = normalize_task_checks(source.get("task_checks"))
        except ValueError:
            pass
    result["model_answers"] = {
        provider: model_answers[provider]
        for provider in PROVIDER_ORDER
        if provider in model_answers
    }
    return result


class ChatStore:
    def __init__(
        self,
        db,
        *,
        transaction_runner: Callable[[Callable[[object], _T]], _T] | None = None,
    ):
        self.db = db
        self._transaction_runner = transaction_runner

    def create_chat(self, uid: str, *, title: str = "", execution_mode: str = "consensus",
                    temporary: bool = False, side_of: str | None = None,
                    mcp_servers: Sequence[str] | None = (), chat_id: str | None = None) -> dict:
        """``side_of``: the chat a temporary one is asked beside
        (chat_branches.py). ``chat_id``: made from the request
        (carried_chats.py), otherwise a random one."""
        if execution_mode not in {"consensus", "agent"}:
            raise ValueError("Invalid execution mode")
        if temporary and execution_mode != "agent":
            raise ValueError("Only an Agent chat can be temporary")
        title = normalize_title(title)
        chat_id = chat_id or secrets.token_hex(16)
        ref = self._chats_ref(uid).document(chat_id)
        counter_ref = self._chat_counter_ref(uid)
        document = self._new_chat(title, execution_mode)
        if temporary:
            document["temporary"] = True
        if side_of:
            document["side_of"] = side_of

        def operation(transaction, initial_count=0):
            tombstone, counter_snapshot, existing_snapshot = read_together(
                [persistence_guard.deletion_ref(self.db, uid), counter_ref, ref], transaction)
            persistence_guard.ensure_account_write_allowed(
                uid=uid,
                db=self.db,
                transaction=transaction,
                snapshot=tombstone,
            )
            if existing_snapshot.exists:
                raise ChatStoreError("Chat ID collision")
            patch = self._reserve_chat(counter_snapshot, document, mcp_servers, initial_count)
            transaction.set(ref, document)
            transaction.set(counter_ref, patch, merge=True)
            if temporary:
                self._expire_later(transaction, uid, chat_id)

        self._creating_chat(uid, operation)
        # The chat as written, not read back (a round trip before the first
        # message of a new chat could start): the commit's moment stands in
        # for the server's timestamps, a moment off.
        now = datetime.now(timezone.utc)
        return chat_metadata(chat_id, {key: now if value is firestore.SERVER_TIMESTAMP else value
                                       for key, value in document.items()})

    @staticmethod
    def _new_chat(title, execution_mode):
        return {
            "schema_version": CHAT_SCHEMA_VERSION,
            "execution_mode": execution_mode,
            "title": title,
            "status": CHAT_STATUS_ACTIVE,
            "created_at": firestore.SERVER_TIMESTAMP,
            "updated_at": firestore.SERVER_TIMESTAMP,
            "turn_count": 0,
            "latest_question": "",
        }

    @staticmethod
    def _reserve_chat(counter_snapshot, document, mcp_servers, initial_count, *, opened=None):
        side_of, execution_mode = document.get("side_of"), document["execution_mode"]
        counter = counter_snapshot.to_dict() if counter_snapshot.exists else {"active_count": initial_count}
        # Only the composer opts in to defaults (None). An explicit
        # empty list and internal callers such as Watches keep them off.
        choices = (counter or {}).get("mcp_choices")
        document.pop("mcp_servers", None)
        if choices and not side_of and execution_mode == "agent" and (mcp_servers is None or mcp_servers):
            from app.services.mcp_connections import for_chat
            selected = for_chat(choices, mcp_servers)
            if selected:
                document["mcp_servers"] = selected
        count = _safe_non_negative_int((counter or {}).get("active_count"))
        patch = {
            "schema_version": 1,
            "active_count": count + 1,
            "updated_at": firestore.SERVER_TIMESTAMP,
        }
        if opened:
            # The request that opened a chat may arrive again after the chat
            # was deleted, and must not bring it back.
            recent = (counter or {}).get("opened_chats") or []
            if opened in recent:
                raise ChatNotFound("Chat not found")
            patch["opened_chats"] = [*recent, opened][-OPENED_CHATS_KEPT:]
        if count >= MAX_CHATS_PER_OWNER:
            raise ChatQuotaExceeded(
                f"At most {MAX_CHATS_PER_OWNER} chats per account",
                error_code="chat_limit_reached",
            )
        return patch

    def _creating_chat(self, uid, operation):
        # Duplicate first messages and other new chats all update one counter.
        # Let only one local writer contend for it. Other processes still
        # coordinate through Firestore, and idle accounts retain no lock.
        with _COUNTED_OWNERS_LOCK:
            lock = _CHAT_CREATIONS.setdefault(uid, threading.Lock())

        def reserve():
            with lock:
                # A concurrent creation or deletion writes the counter itself.
                # Only if it is still missing inside the transaction may this
                # count of pre-migration chats stand in for it.
                initial_count = 0
                if not _counted(self.db, uid) and not self._chat_counter_ref(uid).get().exists:
                    initial_count = self._chat_count(uid)
                result = self._transaction(lambda tx: operation(tx, initial_count))
                _counted(self.db, uid, True)
                return result

        try:
            return reserve()
        except ChatQuotaExceeded as limit_reached:
            try:
                freed = self.reclaim_unreachable_chats(uid)
            except Exception as exc:
                logging.warning(
                    "unreachable chat reclaim failed category=%s", safe_exception(exc)
                )
                freed = 0
            if not freed:
                raise limit_reached
            return reserve()

    def reclaim_unreachable_chats(
        self, uid: str, *, now: datetime | None = None
    ) -> int:
        """Delete the owner's chats no bookmark leads to; return how many.

        Only called when the chat limit refuses a new chat. Each chat takes the
        regular durable deletion (tombstone, counter, job in one transaction);
        the retention loop runs the cascade, so this stays one write per chat.
        """
        now = now or datetime.now(timezone.utc)
        bookmarks = self.db.collection("users").document(uid).collection("bookmarks")
        reachable = {
            str((snapshot.to_dict() or {}).get("chat_id") or "")
            for snapshot in bookmarks.select(["chat_id"]).stream()
        }
        candidates = []
        for snapshot in self._chats_ref(uid).select(["status", "updated_at", "temporary"]).stream():
            data = snapshot.to_dict() or {}
            updated_at = data.get("updated_at")
            if (
                snapshot.id in reachable
                # A temporary chat has no bookmark by design and may still be
                # on screen: its own deadline removes it (expire_temporary_chats).
                or data.get("temporary") is True
                or data.get("status") != CHAT_STATUS_ACTIVE
                or not isinstance(updated_at, datetime)
                or now - updated_at < UNREACHABLE_CHAT_MIN_AGE
            ):
                continue
            candidates.append((updated_at, snapshot.id))
        freed = 0
        for _updated_at, chat_id in sorted(candidates)[:UNREACHABLE_CHAT_RECLAIM_LIMIT]:
            try:
                self.request_chat_deletion(uid, chat_id)
            except ChatNotFound:
                continue
            freed += 1
        return freed

    def get_chat(self, uid: str, chat_id: str) -> dict:
        ref = self._chat_ref(uid, chat_id)
        snapshot = ref.get()
        if not _is_live_chat(snapshot):
            raise ChatNotFound("Chat not found")
        return chat_metadata(snapshot.id, snapshot.to_dict() or {})

    def get_turn(self, uid: str, chat_id: str, turn_id: str) -> dict:
        chat_ref = self._chat_ref(uid, chat_id)
        turn_ref = self._turn_ref(uid, chat_id, turn_id)
        if not _is_live_chat(chat_ref.get()):
            raise ChatNotFound("Chat not found")
        turn_snapshot = turn_ref.get()
        if not turn_snapshot.exists:
            raise ChatNotFound("Chat not found")

        data = turn_snapshot.to_dict() or {}
        return turn_detail(
            turn_snapshot.id,
            data,
            {} if data.get("execution_mode") == "agent" else self._model_answers(turn_ref),
        )

    def chat_and_turn(self, uid: str, chat_id: str, turn_id: str) -> tuple[dict, dict | None]:
        """The chat's stored fields ({} without a chat) and get_turn's turn
        (None where get_turn raises ChatNotFound), in one round trip."""
        chat_ref = self._chat_ref(uid, chat_id)
        turn_ref = self._turn_ref(uid, chat_id, turn_id)
        chat, turn = read_together([chat_ref, turn_ref], db=self.db)
        chat_data = (chat.to_dict() or {}) if chat.exists else {}
        if not _is_live_chat(chat) or not turn.exists:
            return chat_data, None
        data = turn.to_dict() or {}
        return chat_data, turn_detail(
            turn.id, data, {} if data.get("execution_mode") == "agent" else self._model_answers(turn_ref))

    def _model_answers(self, turn_ref) -> dict[str, dict]:
        """Read a turn's model answers with ONE query instead of six gets.

        The document ID still has to match the stored provider: that keeps the
        original per-provider path check, so a document written under the wrong
        ID can never impersonate another provider's answer.
        """
        answers: dict[str, dict] = {}
        for snapshot in turn_ref.collection("model_answers").stream():
            answer = model_answer_metadata(snapshot.to_dict() or {})
            if answer is None:
                continue
            if PROVIDER_DOCUMENT_IDS.get(answer["provider"]) != snapshot.id:
                continue
            answers[answer["provider"]] = answer
        return answers

    def _page_model_answers(self, turns_ref, turns: list[tuple[str, dict]]) -> dict[str, dict]:
        """Model answers for a whole page in a few batched gets.

        Answers were only ever written by the Consensus turn completion, in
        the same transaction that recorded ``included_models``. So the document IDs are
        known up front: one ``get_all`` per chunk replaces one query per turn,
        and pending or failed turns (which never hold answers) cost nothing.
        A completed turn without ``included_models`` keeps the old query.
        """
        answers_by_turn: dict[str, dict] = {}
        ref_turns: dict[object, str] = {}
        refs = []
        for turn_id, data in turns:
            if data.get("execution_mode") == "agent":
                continue
            if data.get("status") != TURN_STATUS_COMPLETED:
                continue
            included = data.get("included_models")
            if not isinstance(included, list):
                answers_by_turn[turn_id] = self._model_answers(turns_ref.document(turn_id))
                continue
            answers_by_turn[turn_id] = {}
            answers_ref = turns_ref.document(turn_id).collection("model_answers")
            for document_id in dict.fromkeys(
                PROVIDER_DOCUMENT_IDS[provider]
                for provider in included
                if isinstance(provider, str) and provider in PROVIDER_DOCUMENT_IDS
            ):
                ref = answers_ref.document(document_id)
                ref_turns[ref.path] = turn_id
                refs.append(ref)
        get_all = getattr(self.db, "get_all", None)
        for start in range(0, len(refs), MODEL_ANSWER_BATCH_SIZE):
            chunk = refs[start:start + MODEL_ANSWER_BATCH_SIZE]
            snapshots = get_all(chunk) if callable(get_all) else (ref.get() for ref in chunk)
            for snapshot in snapshots:
                if not snapshot.exists:
                    continue
                turn_id = ref_turns.get(snapshot.reference.path)
                if turn_id is None:
                    continue
                answer = model_answer_metadata(snapshot.to_dict() or {})
                if answer is None:
                    continue
                if PROVIDER_DOCUMENT_IDS.get(answer["provider"]) != snapshot.id:
                    continue
                answers_by_turn[turn_id][answer["provider"]] = answer
        return answers_by_turn

    def list_chats(
        self, uid: str, *, limit: int = CHAT_PAGE_SIZE, cursor: str = ""
    ) -> dict:
        chats_ref = self._chats_ref(uid)
        query = chats_ref.order_by(
            "updated_at", direction=firestore.Query.DESCENDING
        ).order_by(
            FieldPath.document_id(), direction=firestore.Query.DESCENDING
        )
        if cursor:
            cursor_timestamp, cursor_id = _decode_chat_cursor(
                cursor, owner_scope=uid
            )
            query = query.start_after({
                "updated_at": cursor_timestamp,
                FieldPath.document_id(): cursor_id,
            })
        snapshots = list(query.limit(limit + 1).stream())
        has_more = len(snapshots) > limit
        page = snapshots[:limit]
        next_cursor = None
        if has_more and page:
            boundary = page[-1]
            next_cursor = _encode_chat_cursor(
                boundary.to_dict().get("updated_at"),
                boundary.id,
                owner_scope=uid,
            )
        return {
            # A confirmed deletion is never listed again, even while its
            # durable cascade is still pending or retrying.
            "chats": [
                chat_metadata(snapshot.id, snapshot.to_dict() or {}, compact=True)
                for snapshot in page
                if _is_live_chat(snapshot)
            ],
            "next_cursor": next_cursor,
            "has_more": has_more,
        }

    def create_turn(
        self,
        uid: str,
        chat_id: str,
        *,
        question: str,
        mode: str,
        deep_search: bool,
        selected_models: list[str],
        consensus_model: str,
        client_request_id: str | None = None,
        attachments: object = None,
        execution_mode: str = "consensus",
        agent_settings: dict | None = None,
        app_context: str | None = None,
        sweep: bool = True,
        read_back: bool = True,
        replaces: str | None = None,
        resume_turn_id: str | None = None,
        first_chat: dict | None = None,
    ) -> dict:
        """``app_context``: the app's context block an Agent question is sent
        with (agent_runs.with_app_context). Stored on the turn, never in its
        projection: the chat's next message repeats the question with exactly
        these bytes (AgentRunStore.messages). ``sweep=False``: the caller ran
        sweep_abandoned_turns itself (the Agent route, beside its other reads).
        ``read_back=False``: the turn as written instead of read back, one
        round trip less before an Agent message's first request; the commit's
        moment stands in for the server's timestamps, a moment off.
        ``replaces``: the failed message this one asks again. While it is the
        chat's newest and ``replaceable``, it leaves the chat for this one
        (_list_turn_snapshots); its document stays for the accounting. The
        returned turn names it as ``replaced``. A Watch's failed run is asked
        again only with the same question: the new message then stands for
        that run (``asked_watch_run``, agent_watches.take_over). A Watch whose
        failed run somebody else asked again waits (AnswerStillRunning), so
        its task is done once."""
        question = validate_question(question) if execution_mode == "agent" else normalize_question(question)
        if app_context is not None and (not isinstance(app_context, str) or len(app_context) > MAX_APP_CONTEXT_CHARS):
            raise ValueError("app_context must be a short string")
        mode = normalize_mode(mode)
        if not isinstance(deep_search, bool):
            raise ValueError("deep_search must be a boolean")
        selected_models = normalize_selected_models(selected_models)
        attachments = normalize_attachment_meta(attachments)
        consensus_model = normalize_model_name(
            consensus_model, field_name="consensus_model"
        )
        client_request_id = normalize_client_request_id(client_request_id)
        chat_ref = self._chat_ref(uid, chat_id)
        if sweep:
            self.sweep_abandoned_turns(uid, chat_id)
        if client_request_id:
            turn_id = _idempotent_turn_id(chat_id, client_request_id)
        else:
            turn_id = secrets.token_hex(16)
        turn_ref = chat_ref.collection("turns").document(turn_id)

        counter_ref = self._chat_counter_ref(uid) if first_chat else None
        watch_run = (agent_settings or {}).get("watch_run") or {}
        refs = [persistence_guard.deletion_ref(self.db, uid), chat_ref, turn_ref]
        if first_chat:
            refs.append(counter_ref)
        if watch_run:
            from app.services import agent_watches
            refs.append(self.db.collection(agent_watches.COLLECTION).document(watch_run["watch_id"]))

        def operation(transaction, initial_count=0):
            tombstone, chat_snapshot, existing, *extra = read_together(refs, transaction)
            persistence_guard.ensure_account_write_allowed(
                uid=uid,
                db=self.db,
                transaction=transaction,
                snapshot=tombstone,
            )
            # The same request arrived twice at once, or its commit landed
            # without an answer: its chat stands, and so does the turn, which
            # is returned below like any repeated one.
            opens = first_chat and not chat_snapshot.exists
            if opens:
                chat_data = self._new_chat(normalize_title(first_chat["title"]), execution_mode)
                quota = self._reserve_chat(extra[0], chat_data, first_chat.get("mcp_servers"), initial_count,
                                           opened=chat_id)
            else:
                chat_data = chat_snapshot.to_dict() or {} if chat_snapshot.exists else {}
                if chat_data.get("status") != CHAT_STATUS_ACTIVE:
                    raise ChatNotFound("Chat not found")
                if chat_data.get("execution_mode", "consensus") != execution_mode:
                    raise TurnStatusConflict("Conversation mode cannot be changed")
                # The browser picks the id, and the caller took the chat for
                # an empty one: no other message may join a chat in use.
                if first_chat and not existing.exists:
                    raise TurnStatusConflict("Chat already created")

            if watch_run:
                # A restart may already have put this time back on the schedule.
                # Reading the claim here serializes the start with _retry_soon.
                watch = agent_watches.watch_data(extra[-1])
                from app.services import watch_events
                if ((watch.get("interval") == watch_events.INTERVAL or watch_run.get("event"))
                        and not watch_events.authorized(watch, watch_run, question)):
                    raise AnswerStillRunning("This webhook no longer holds its claim")
                if (watch.get("uid") != uid or watch.get("chat_id") != chat_id
                        or (watch.get("running") or {}).get("request_id") != client_request_id
                        or not client_request_id or watch_run.get("request_id") != client_request_id):
                    raise AnswerStillRunning("This scheduled run no longer holds its claim")

            if client_request_id:
                if existing.exists:
                    if not _same_turn_request(
                        existing.to_dict() or {},
                        question=question,
                        mode=mode,
                        deep_search=deep_search,
                        selected_models=selected_models,
                        consensus_model=consensus_model,
                    ) or (execution_mode == "agent" and agent_settings is not None
                          and (existing.to_dict() or {}).get("agent_settings") != agent_settings):
                        raise ChatIdempotencyConflict(
                            "client_request_id conflicts with an existing turn"
                        )
                    return existing.to_dict() or {}, chat_snapshot.to_dict() or {}

            if execution_mode == "agent":
                # Another tab may have continued and finished between the
                # route's first read and this transaction, leaving no lock.
                if resume_turn_id and chat_data.get("agent_turn_id") != resume_turn_id:
                    raise TurnNotResumable
                lock_until = chat_data.get("agent_lock_until")
                if isinstance(lock_until, datetime) and lock_until > datetime.now(timezone.utc):
                    raise AnswerStillRunning("An agent turn is already running in this conversation")
            position = _safe_non_negative_int(chat_data.get("turn_count")) + 1
            # In der Transaktion, damit parallele Anlagen das Limit nicht
            # gemeinsam ueberschiessen koennen. turn_count liegt hier ohnehin
            # vor - die Pruefung kostet keinen zusaetzlichen Read.
            if position > MAX_TURNS_PER_CHAT:
                raise ChatQuotaExceeded(
                    f"At most {MAX_TURNS_PER_CHAT} turns per chat",
                    error_code="turn_limit_reached",
                )
            failed_ref, asked_run = None, {}
            own_run = bool(watch_run)
            newest = chat_data.get("agent_turn_id") == replaces
            if replaces and execution_mode == "agent" and (newest or own_run):
                failed_ref = chat_ref.collection("turns").document(replaces)
                failed = failed_ref.get(transaction=transaction)
                failed = (failed.to_dict() or {}) if failed.exists else {}
                if own_run and failed.get("replaced_by"):
                    raise AnswerStillRunning("This run was asked again in the chat")
                asked_run = {} if own_run else watch_run_of(failed)
                if not newest or not replaceable(failed) or (asked_run and failed.get("question") != question):
                    failed_ref, asked_run = None, {}
            turn_document = {
                "schema_version": AGENT_TURN_SCHEMA_VERSION if execution_mode == "agent" else TURN_SCHEMA_VERSION,
                "position": position,
                "status": TURN_STATUS_PENDING,
                "question": question,
                "mode": mode,
                "execution_mode": execution_mode,
                "deep_search": deep_search,
                "selected_models": list(selected_models),
                "consensus_model": consensus_model,
                "created_at": firestore.SERVER_TIMESTAMP,
                "updated_at": firestore.SERVER_TIMESTAMP,
            }
            if attachments:
                turn_document["attachments"] = attachments
            if execution_mode == "agent" and agent_settings is not None:
                turn_document["agent_settings"] = agent_settings
            if execution_mode == "agent" and app_context:
                turn_document["app_context"] = app_context
            if asked_run:
                turn_document["asked_watch_run"] = {key: asked_run.get(key) for key in ("watch_id", "scheduled_at")}
            if client_request_id:
                turn_document["client_request_id"] = client_request_id

            chat_updates = {
                "turn_count": position,
                "updated_at": firestore.SERVER_TIMESTAMP,
                "latest_question": latest_question_preview(question),
            }
            if execution_mode == "agent":
                chat_updates.update({
                    "agent_turn_id": turn_id,
                    "agent_lock_until": datetime.now(timezone.utc) + timedelta(minutes=5),
                })
                selection = (agent_settings or {}).get("selection")
                if isinstance(selection, dict) and not own_run:
                    # The models the user's latest message ran with: a Watch
                    # of this chat runs with them (agent_watches.run_models).
                    chat_updates["agent_selection"] = {
                        "model_id": selection.get("model_id"),
                        "reasoning_effort": selection.get("reasoning_effort") or "default",
                        "comparison_models": agent_settings.get("comparison_selection"),
                    }
            if position == 1 and not str(chat_data.get("title") or "").strip():
                chat_updates["title"] = derive_title(question)

            transaction.set(turn_ref, turn_document)
            if opens:
                transaction.set(chat_ref, {**chat_data, **chat_updates})
                transaction.set(counter_ref, quota, merge=True)
            else:
                transaction.update(chat_ref, chat_updates)
            if failed_ref is not None:
                transaction.update(failed_ref, {"replaced_by": turn_id})
                chat_data = {**chat_data, "replaced_turn_id": replaces, "asked_watch_run": turn_document.get("asked_watch_run")}
            if chat_data.get("temporary") is True:
                # A temporary chat in use lives on from its latest message.
                self._expire_later(transaction, uid, chat_id)
            return turn_document, chat_data

        stored, chat_data = self._creating_chat(uid, operation) if first_chat else self._transaction(operation)
        if not read_back:
            now = datetime.now(timezone.utc)
            turn = turn_metadata(turn_id, {key: now if value is firestore.SERVER_TIMESTAMP else value
                                           for key, value in stored.items()})
        else:
            snapshot = turn_ref.get()
            if not snapshot.exists:
                raise ChatStoreError("Turn was not persisted")
            turn = turn_metadata(snapshot.id, snapshot.to_dict() or {})
        if first_chat:
            turn["chat_mcp_servers"] = chat_data.get("mcp_servers", [])
        if execution_mode == "agent":
            # Whether the chat holds Google data, as this transaction saw it:
            # the Agent route's own read came before (routers/agent.py).
            turn["chat_google_data"] = bool(chat_data.get("google_data"))
            if chat_data.get("replaced_turn_id"):
                turn["replaced"] = chat_data["replaced_turn_id"]
                if chat_data.get("asked_watch_run"):
                    turn["asked_watch_run"] = chat_data["asked_watch_run"]
            # The chat's newest corrected answer as this transaction saw it
            # (agent_review_feedback): the history read before may predate it.
            if chat_data.get("agent_answer_corrected"):
                turn["chat_answer_corrected"] = chat_data["agent_answer_corrected"]
        return turn

    def fail_turn(
        self,
        uid: str,
        chat_id: str,
        turn_id: str,
        *,
        error_code: str,
    ) -> dict:
        error_code = normalize_error_code(error_code)
        chat_ref = self._chat_ref(uid, chat_id)
        turn_ref = self._turn_ref(uid, chat_id, turn_id)

        def operation(transaction):
            persistence_guard.ensure_account_write_allowed(
                uid=uid,
                db=self.db,
                transaction=transaction,
            )
            chat_snapshot = chat_ref.get(transaction=transaction)
            turn_snapshot = turn_ref.get(transaction=transaction)
            if not chat_snapshot.exists or not turn_snapshot.exists:
                raise ChatNotFound("Chat not found")
            if (chat_snapshot.to_dict() or {}).get("status") != CHAT_STATUS_ACTIVE:
                raise ChatNotFound("Chat not found")
            turn_data = turn_snapshot.to_dict() or {}
            status = turn_data.get("status")
            if status == TURN_STATUS_FAILED:
                if turn_data.get("error_code") == error_code:
                    return
                raise TurnStatusConflict("Turn failure conflicts with stored status")
            if status != TURN_STATUS_PENDING:
                raise TurnStatusConflict("Turn status transition is not allowed")
            transaction.update(turn_ref, {
                "status": TURN_STATUS_FAILED,
                "error_code": error_code,
                "failed_at": firestore.SERVER_TIMESTAMP,
                "updated_at": firestore.SERVER_TIMESTAMP,
            })

        self._transaction(operation)
        snapshot = turn_ref.get()
        if not snapshot.exists:
            raise ChatNotFound("Chat not found")
        return turn_metadata(snapshot.id, snapshot.to_dict() or {})

    def set_task_checks(self, uid: str, chat_id: str, turn_id: str, checks: object) -> list[int]:
        """Keep which checklist boxes of a completed turn's answer are ticked.

        The whole list replaces the stored one, so a repeated or late request
        cannot toggle a box twice. Neither the chat's nor the turn's
        `updated_at` moves: ticking a box does not reorder the chat list.
        """
        checks = normalize_task_checks(checks)
        chat_ref = self._chat_ref(uid, chat_id)
        turn_ref = self._turn_ref(uid, chat_id, turn_id)

        def operation(transaction):
            persistence_guard.ensure_account_write_allowed(
                uid=uid,
                db=self.db,
                transaction=transaction,
            )
            chat_snapshot = chat_ref.get(transaction=transaction)
            turn_snapshot = turn_ref.get(transaction=transaction)
            if not _is_live_chat(chat_snapshot) or not turn_snapshot.exists:
                raise ChatNotFound("Chat not found")
            if (turn_snapshot.to_dict() or {}).get("status") != TURN_STATUS_COMPLETED:
                raise TurnStatusConflict("Only a completed answer has checklists to tick")
            transaction.update(turn_ref, {"task_checks": checks})

        self._transaction(operation)
        return checks

    def list_turns(
        self,
        uid: str,
        chat_id: str,
        *,
        limit: int = TURN_PAGE_SIZE,
        cursor: str = "",
        newest: bool = False,
    ) -> dict:
        page = self._list_turn_snapshots(uid, chat_id, limit=limit, cursor=cursor, newest=newest)
        return {
            "turns": [
                turn_metadata(snapshot.id, snapshot.to_dict() or {})
                for snapshot in page["snapshots"]
            ],
            "next_cursor": page["next_cursor"],
            "has_more": page["has_more"],
        }

    def list_turn_details(
        self,
        uid: str,
        chat_id: str,
        *,
        limit: int = TURN_PAGE_SIZE,
        cursor: str = "",
        status: str | None = None,
        newest: bool = False,
    ) -> dict:
        """One page of turns including consensus, sources and model answers.

        ``newest``: the pages go from the chat's end to its start (the turns
        of each one still in order), and ``has_more`` speaks of earlier turns.

        The chat is verified once for the whole page instead of once per turn,
        and its turns are read meanwhile (nothing of them leaves before the
        check), so a page needs two SDK calls plus the batched gets of its model
        answers (_page_model_answers). Billable document reads still include
        the chat, every queried turn (including the pagination sentinel), and
        each returned model answer; empty queries also have a minimum charge.
        Pass ``status`` to keep
        only turns in that lifecycle state; pagination still reflects the full
        page so the cursor stays stable.
        """
        ref = self._chat_ref(uid, chat_id)
        reading = _PAGE_READS.submit(carried(self._list_turn_snapshots),
            uid, chat_id, limit=limit, cursor=cursor, checked=True, newest=newest)
        chat = ref.get()
        if not _is_live_chat(chat):
            raise ChatNotFound("Chat not found")
        page = reading.result()
        turns_ref = ref.collection("turns")
        visible = []
        for snapshot in page["snapshots"]:
            data = snapshot.to_dict() or {}
            if status is not None and data.get("status") != status:
                continue
            visible.append((snapshot.id, data))
        answers_by_turn = self._page_model_answers(turns_ref, visible)
        turns = [
            turn_detail(turn_id, data, answers_by_turn.get(turn_id, {}))
            for turn_id, data in visible
        ]
        chat_data = chat.to_dict() or {}
        return {
            "turns": turns,
            "mcp_servers": branch_servers(chat_data),
            "google_data": bool(chat_data.get("google_data")),
            "next_cursor": page["next_cursor"],
            "has_more": page["has_more"],
        }

    def _list_turn_snapshots(
        self,
        uid: str,
        chat_id: str,
        *,
        limit: int,
        cursor: str,
        fields: tuple[str, ...] | None = None,
        checked: bool = False,
        after: int = 0,
        newest: bool = False,
    ) -> dict:
        """``fields``: only these (and ``position``, the cursor's), not whole
        turns: an Agent turn keeps its activity next to its answer, up to
        about a megabyte. ``checked``: the caller saw the chat live itself.
        ``after``: only the turns past this position. ``newest``: from the
        chat's end; a cursor goes on in the direction it is given back in.
        A failed message that was asked again (create_turn ``replaces``) is
        no part of the chat any more; ``replaced`` counts those left out."""
        chat_ref = self._chat_ref(uid, chat_id)
        if not checked and not _is_live_chat(chat_ref.get()):
            raise ChatNotFound("Chat not found")
        turns_ref = chat_ref.collection("turns")
        if after:
            turns_ref = turns_ref.where(filter=FieldFilter("position", ">=", after + 1))
        direction = firestore.Query.DESCENDING if newest else firestore.Query.ASCENDING
        query = turns_ref.order_by("position", direction=direction).order_by(
            FieldPath.document_id(), direction=direction
        )
        if cursor:
            cursor_position, cursor_id = _decode_turn_cursor(
                cursor, owner_scope=f"{uid}:{chat_id}"
            )
            query = query.start_after({
                "position": cursor_position,
                FieldPath.document_id(): cursor_id,
            })
        if fields:
            query = query.select(sorted({"position", "replaced_by", *fields}))
        snapshots = list(query.limit(limit + 1).stream())
        has_more = len(snapshots) > limit
        page = snapshots[:limit]
        next_cursor = None
        if has_more and page:
            boundary = page[-1]
            next_cursor = _encode_turn_cursor(
                boundary.to_dict().get("position"),
                boundary.id,
                owner_scope=f"{uid}:{chat_id}",
            )
        if newest:
            page.reverse()
        shown = [snapshot for snapshot in page if not (snapshot.to_dict() or {}).get("replaced_by")]
        return {
            "snapshots": shown,
            "replaced": len(page) - len(shown),
            "next_cursor": next_cursor,
            "has_more": has_more,
        }

    def _transaction(self, operation: Callable[[object], _T]) -> _T:
        if self._transaction_runner is not None:
            return self._transaction_runner(operation)
        fake_runner = getattr(self.db, "run_transaction", None)
        if callable(fake_runner):
            return fake_runner(operation)

        @firestore.transactional
        def run(tx):
            return operation(tx)

        # Das SDK wiederholt eine Transaktion nur, wenn ihr Commit abbricht.
        # Unter Konkurrenz kann Firestore schon ein Lesen abbrechen (die
        # juengere von zwei Transaktionen weicht; der Emulator per Lock-
        # Timeout) -- dann beginnt sie neu, statt als Fehler zu enden.
        for attempt in range(TRANSACTION_READ_ATTEMPTS):
            try:
                return run(self.db.transaction(max_attempts=12))
            except Aborted:
                if attempt == TRANSACTION_READ_ATTEMPTS - 1:
                    raise
                time.sleep(random.uniform(.05, .15) * (attempt + 1))

    def _chat_count(self, uid: str) -> int:
        """Anzahl der Chats eines Eigentuemers, so billig wie moeglich.

        Bevorzugt die Firestore-Aggregation (count()): sie kostet unabhaengig
        von der Menge nur einen Bruchteil eines Reads. Faellt sie aus (aeltere
        SDKs, Fakes in Tests, Emulator), wird bis MAX_CHATS_PER_OWNER + 1
        gezaehlt und dort abgebrochen -- teurer, aber nach oben begrenzt und
        fuer die Entscheidung "Limit erreicht?" ausreichend.
        """
        chats_ref = self._chats_ref(uid)
        aggregation = getattr(chats_ref, "count", None)
        if callable(aggregation):
            try:
                result = aggregation().get()
                # Das SDK liefert [[AggregationResult]]; die Form variiert je
                # nach Version, deshalb defensiv auspacken.
                while isinstance(result, (list, tuple)):
                    if not result:
                        raise ValueError("empty aggregation result")
                    result = result[0]
                value = getattr(result, "value", result)
                count = int(value)
                if count >= 0:
                    return count
            except Exception as exc:
                logging.warning(
                    "chat count aggregation unavailable; falling back to a bounded scan "
                    "category=%s",
                    safe_exception(exc),
                )

        counted = 0
        for _ in chats_ref.limit(MAX_CHATS_PER_OWNER + 1).stream():
            counted += 1
        return counted

    def _chat_counter_ref(self, uid: str):
        return (
            self.db.collection("users").document(uid).collection("chat_state")
            .document("quota")
        )

    def _ensure_chat_counter(self, uid: str, *, fence_writes: bool = False) -> None:
        """Initialize the serialized owner counter for pre-migration chats."""
        counter_ref = self._chat_counter_ref(uid)
        if counter_ref.get().exists:
            return
        existing_count = self._chat_count(uid)

        def operation(transaction):
            if fence_writes:
                persistence_guard.ensure_account_write_allowed(
                    uid=uid,
                    db=self.db,
                    transaction=transaction,
                )
            snapshot = counter_ref.get(transaction=transaction)
            if snapshot.exists:
                return
            transaction.set(counter_ref, {
                "schema_version": 1,
                "active_count": existing_count,
                "updated_at": firestore.SERVER_TIMESTAMP,
            })

        self._transaction(operation)

    def _chats_ref(self, uid: str):
        return self.db.collection("users").document(uid).collection("chats")

    def _chat_ref(self, uid: str, chat_id: str):
        if not _ID_RE.fullmatch(str(chat_id or "")):
            raise ChatNotFound("Chat not found")
        return self._chats_ref(uid).document(chat_id)

    def _turn_ref(self, uid: str, chat_id: str, turn_id: str):
        if not _ID_RE.fullmatch(str(turn_id or "")):
            raise ChatNotFound("Chat not found")
        return self._chat_ref(uid, chat_id).collection("turns").document(turn_id)

    def delete_all_chats(self, uid: str) -> None:
        """Remove every chat of one owner, including nested subcollections.

        Firestore does NOT cascade: deleting a chat document would leave its
        turns, their model answers and the derived context versions behind as
        unreachable orphans that still contain the user's questions and the
        model answers. Account deletion (GDPR Art. 17) therefore walks all
        three levels explicitly, deepest first, so an interrupted run can be
        repeated without ever stranding a level.
        """
        for chat_ref in _child_documents(self._chats_ref(uid)):
            self.delete_chat(uid, chat_ref.id, allow_account_deletion=True)
        from app.services import agent_workspace, chat_text_search
        chat_text_search.delete_for_account(self.db, uid)
        for state_ref in _child_documents(
            self.db.collection("users").document(uid).collection("chat_state")
        ):
            # Only the workspace area can remove evidence of a VM still
            # awaiting deletion on a server without a configured provider.
            if state_ref.id != agent_workspace.WORKSPACE_DOC:
                state_ref.delete()
        # Single-chat jobs of this owner are obsolete once every chat is gone;
        # they carry the UID, so they must not outlive the account.
        jobs = self.db.collection(CHAT_DELETION_JOBS_COLLECTION).where(
            filter=FieldFilter("uid", "==", uid)
        )
        for snapshot in jobs.stream():
            snapshot.reference.delete()
        # So do the deadlines of its temporary chats.
        deadlines = self.db.collection(TEMPORARY_CHATS_COLLECTION).where(
            filter=FieldFilter("uid", "==", uid)
        )
        for snapshot in deadlines.stream():
            snapshot.reference.delete()

    def delete_chat(
        self, uid: str, chat_id: str, *, allow_account_deletion: bool = False
    ) -> bool:
        """Delete one owner-bound chat with the same three-level cascade.

        User-initiated deletion first commits a durable job together with the
        tombstone, then runs the cascade. Returns ``True`` when the cascade
        finished now and ``False`` when it failed and stays queued for the
        retention loop; the deletion itself is committed either way.

        The account-deletion path keeps raising: its own per-area retry is the
        durable job there, and it must not create new UID-bearing documents.
        """
        chat_ref = self._chat_ref(uid, chat_id)
        if not allow_account_deletion:
            self.request_chat_deletion(uid, chat_id)
            return self.run_chat_deletion(uid, chat_id)

        self._ensure_chat_counter(uid, fence_writes=False)
        counter_ref = self._chat_counter_ref(uid)

        def mark_deleting(transaction):
            chat_snapshot = chat_ref.get(transaction=transaction)
            counter_snapshot = counter_ref.get(transaction=transaction)
            if not chat_snapshot.exists:
                # Firestore list_documents() also exposes missing parent
                # documents that still own subcollections.  Account cleanup
                # must descend into those orphan trees even though there is no
                # parent status/counter left to update.
                return
            data = chat_snapshot.to_dict() or {}
            if data.get("status") == CHAT_STATUS_DELETING:
                return
            if data.get("status") != CHAT_STATUS_ACTIVE:
                raise ChatNotFound("Chat not found")
            counter = counter_snapshot.to_dict() if counter_snapshot.exists else {}
            count = _safe_non_negative_int((counter or {}).get("active_count"))
            transaction.update(chat_ref, {
                "status": CHAT_STATUS_DELETING,
                "updated_at": firestore.SERVER_TIMESTAMP,
            })
            transaction.set(counter_ref, {
                "schema_version": 1,
                "active_count": max(0, count - 1),
                "updated_at": firestore.SERVER_TIMESTAMP,
            }, merge=True)

        self._transaction(mark_deleting)
        self._purge_chat(uid, chat_id)
        return True

    def request_chat_deletion(self, uid: str, chat_id: str) -> None:
        """Tombstone one chat and enqueue its durable deletion job atomically.

        Idempotent: a chat that is already ``deleting`` keeps its (single)
        counter decrement and only gets a missing job re-created, which also
        adopts chats stranded in ``deleting`` before jobs existed. The account
        tombstone is read in the same transaction, like every owner write.
        """
        self._ensure_chat_counter(uid, fence_writes=True)

        def operation(transaction):
            persistence_guard.ensure_account_write_allowed(uid=uid, db=self.db, transaction=transaction)
            return self._queue_chat_deletion(transaction, uid, chat_id)

        side = self._transaction(operation)
        if side:
            # The questions asked beside it go with it (chat_branches.py).
            # One that fails here ends at its own deadline (_expire_later).
            try:
                self.request_chat_deletion(uid, side)
            except ChatNotFound:
                pass
            except Exception as exc:
                logging.warning("side chat not deleted with its chat category=%s", safe_exception(exc))
        self._stop_deleted_chat(uid, chat_id)

    def _queue_chat_deletion(self, transaction, uid, chat_id):
        """Also used while replacing a side chat, in the same guarded transaction as its new link."""
        chat_ref = self._chat_ref(uid, chat_id)
        counter_ref = self._chat_counter_ref(uid)
        job_ref = self._deletion_job_ref(uid, chat_id)
        now = datetime.now(timezone.utc)
        chat_snapshot = chat_ref.get(transaction=transaction)
        counter_snapshot = counter_ref.get(transaction=transaction)
        job_snapshot = job_ref.get(transaction=transaction)
        if not chat_snapshot.exists:
            raise ChatNotFound("Chat not found")
        chat = chat_snapshot.to_dict() or {}
        status = chat.get("status")
        if status == CHAT_STATUS_DELETING:
            if not job_snapshot.exists:
                transaction.set(job_ref, _new_deletion_job(uid, chat_id, now))
            return None
        if status != CHAT_STATUS_ACTIVE:
            raise ChatNotFound("Chat not found")
        counter = counter_snapshot.to_dict() if counter_snapshot.exists else {}
        count = _safe_non_negative_int((counter or {}).get("active_count"))
        transaction.update(chat_ref, {
            "status": CHAT_STATUS_DELETING,
            "updated_at": firestore.SERVER_TIMESTAMP,
        })
        transaction.set(counter_ref, {
            "schema_version": 1,
            "active_count": max(0, count - 1),
            "updated_at": firestore.SERVER_TIMESTAMP,
        }, merge=True)
        transaction.set(job_ref, _new_deletion_job(uid, chat_id, now))
        return chat.get("side_chat_id")

    def _stop_deleted_chat(self, uid, chat_id):
        # A response still running in the chat ends now, before the cascade
        # removes its files and workspace folder: a chat deleted in the
        # sidebar (DELETE /bookmark), a temporary chat left mid-answer
        # (DELETE /chats). A run in another process sees the chat's status at
        # its watcher's next look (agent_delegation.WATCH_SECONDS).
        agent_run_memory.forget(uid, chat_id)
        try:
            from app.services.agent_background import agent_background
            agent_background.stop_chat(uid, chat_id)
        except Exception as exc:
            logging.warning("chat deletion could not stop its run category=%s", safe_exception(exc))

    def run_chat_deletion(self, uid: str, chat_id: str, *, now=None) -> bool:
        """Run (or resume) one queued chat deletion; never raises on failure.

        The job is acknowledged (deleted) only after the whole cascade has
        finished. A failure is recorded on the job with a bounded backoff so the
        retention loop retries it and operators can see attempts/category.
        """
        job_ref = self._deletion_job_ref(uid, chat_id)
        try:
            snapshot = self._chat_ref(uid, chat_id).get()
            if snapshot.exists and (snapshot.to_dict() or {}).get("status") != CHAT_STATUS_DELETING:
                # Defensive: a job must never delete a chat that was not
                # tombstoned by request_chat_deletion. Drop the stale job.
                job_ref.delete()
                return True
            side = (snapshot.to_dict() or {}).get("side_chat_id") if snapshot.exists else None
            self._purge_chat(uid, chat_id, job_ref=job_ref)
            job_ref.delete()
            if side:
                # Asked for with this one (request_chat_deletion); its own job
                # stays for the retention loop where this fails.
                self.run_chat_deletion(uid, side)
            return True
        except ChatWorkspaceWaiting as exc:
            category = exc.category
            logging.warning("chat deletion waits for the workspace category=%s", category)
        except Exception as exc:
            category = safe_exception(exc)
            logging.warning("chat deletion job failed category=%s", category)
        try:
            self._record_deletion_failure(job_ref, category, now=now)
        except Exception as record_exc:
            logging.error(
                "chat deletion job failure could not be recorded category=%s",
                safe_exception(record_exc),
            )
        return False

    def _record_deletion_failure(self, job_ref, category: str, *, now=None) -> None:
        now = now or datetime.now(timezone.utc)
        snapshot = job_ref.get()
        if not snapshot.exists:
            return
        job = snapshot.to_dict() or {}
        attempts = _safe_non_negative_int(job.get("attempts")) + 1
        delay = min(
            CHAT_DELETION_RETRY_MAX_SECONDS,
            CHAT_DELETION_RETRY_BASE_SECONDS * (2 ** min(attempts - 1, 16)),
        )
        job_ref.set({
            **job,
            "status": "retrying",
            "attempts": attempts,
            "last_error": str(category)[:80],
            "last_attempt_at": now,
            "next_attempt_at": now + timedelta(seconds=delay),
            "updated_at": now,
        })

    def _purge_chat(self, uid: str, chat_id: str, *, job_ref=None) -> None:
        """The cascade. With the chat's deletion job (``job_ref``) a failing
        workspace part does not hold back the rest: a stuck VM can refuse for
        days, and the chat's words go now. The job keeps what that part needs
        (``workspace_part``) and retries it alone (ChatWorkspaceWaiting).
        Without a job (account deletion) a failure stops the cascade."""
        from app.services import agent_watches, chat_text_search
        from app.services.agent_files import AgentFiles
        chat_text_search.delete_for_chat(self.db, uid, chat_id)
        # Its Watch runs in it (agent_watches.py): gone first, so no run starts in a chat that is leaving.
        agent_watches.delete_for_chat(self.db, uid, chat_id)
        AgentFiles(self.db).cleanup_chat(uid, chat_id)
        snapshot = self._chat_ref(uid, chat_id).get()
        chat = (snapshot.to_dict() or {}) if snapshot.exists else None
        if chat is not None:
            part = _workspace_part(chat)
        else:
            part = (job_ref.get().to_dict() or {}).get("workspace_part") if job_ref is not None else None
        waiting = None
        try:
            self._delete_workspace_part(uid, chat_id, part)
        except Exception as exc:
            if job_ref is None:
                raise
            # On the job before the chat document, the record's only other home, goes.
            job_ref.update({"workspace_part": part})
            waiting = ChatWorkspaceWaiting(safe_exception(exc))
        # Before the turns go: they name the receipts whose texts go too.
        # Only Agent runs have such receipts (a chat document already gone,
        # in a resumed cascade, may have been one).
        if chat is None or chat.get("execution_mode") == "agent":
            turn_ids = [ref.id for ref in _child_documents(self._chat_ref(uid, chat_id).collection("turns"))]
            self._scrub_run_receipts(uid, chat_id, turn_ids)
        self._delete_chat_tree(self._chat_ref(uid, chat_id))
        if chat is not None and chat.get("temporary") is True:
            # Its deadline goes with it; one left by a cascade resumed after
            # the chat document was gone ends at its sweep (expire_temporary_chats).
            self._temporary_ref(uid, chat_id).delete()
        if waiting is not None:
            raise waiting

    def _delete_workspace_part(self, uid: str, chat_id: str, part) -> None:
        """The chat's folder in the workspace with its processes, and its own
        VM from before (agent_vm.delete_chat_vm). Raises when the provider
        fails. No checkpoint from before may bring the folder back."""
        if not isinstance(part, dict):
            return
        from app.services.agent_vm import delete_chat_vm
        delete_chat_vm(uid, chat_id, part, store=self)
        if part.get("workspace"):
            from app.services import agent_workspace
            if part.get("temporary") is True:
                # Only the checkpoints of its lifetime (its own take none).
                agent_workspace.close_restore_gap(self, uid, part.get("created_at"))
            else:
                agent_workspace.raise_restore_floor(self, uid)

    def _deletion_job_ref(self, uid: str, chat_id: str):
        key = hashlib.sha256(f"{uid}:{chat_id}".encode("utf-8")).hexdigest()[:40]
        return self.db.collection(CHAT_DELETION_JOBS_COLLECTION).document(key)

    def _scrub_run_receipts(self, uid: str, chat_id: str, turn_ids) -> None:
        """The texts of the turns' root receipts (agent_runs.receipt_ref),
        kept only while the chat lives: RECEIPT_SCRUB_BATCH read in one round
        trip, a write only where there is something to remove (never a
        receipt that is not there). A run still finishing removes what it
        writes later (agent_runs.finish_run)."""
        calls = self.db.collection("users").document(uid).collection("llm_calls")
        refs = [calls.document(hashlib.sha256(f"agent\0{chat_id}\0{turn_id}\0completion:0".encode()).hexdigest())
                for turn_id in turn_ids]
        for start in range(0, len(refs), RECEIPT_SCRUB_BATCH):
            batch = refs[start:start + RECEIPT_SCRUB_BATCH]
            for ref, snapshot in zip(batch, read_together(batch, db=self.db)):
                data = (snapshot.to_dict() or {}) if snapshot.exists else {}
                present = [name for name in RUN_RECEIPT_TEXT_FIELDS if name in data]
                if present:
                    ref.update({name: firestore.DELETE_FIELD for name in present})

    def _temporary_ref(self, uid: str, chat_id: str):
        key = hashlib.sha256(f"{uid}:{chat_id}".encode("utf-8")).hexdigest()[:40]
        return self.db.collection(TEMPORARY_CHATS_COLLECTION).document(key)

    def _expire_later(self, transaction, uid: str, chat_id: str) -> None:
        """A temporary chat's deadline: TEMPORARY_CHAT_TTL from now
        (expire_temporary_chats). The two ids and times only, never content."""
        now = datetime.now(timezone.utc)
        transaction.set(self._temporary_ref(uid, chat_id), {
            "uid": uid, "chat_id": chat_id, "expires_at": now + TEMPORARY_CHAT_TTL, "updated_at": now,
        })

    def _delete_chat_tree(self, chat_ref) -> None:
        from app.services.agent_changes import delete_for_chat
        from app.services.agent_work_log import delete_turn_log
        # Deepest level first: an interrupted run can simply be repeated and
        # never leaves a level that is no longer reachable from its parent.
        for turn_ref in _child_documents(chat_ref.collection("turns")):
            for agent_ref in _child_documents(turn_ref.collection("agents")):
                for message_ref in _child_documents(agent_ref.collection("messages")):
                    message_ref.delete()
                agent_ref.delete()
            for event_ref in _child_documents(turn_ref.collection("agent_events")):
                event_ref.delete()
            # The agent's work log, full of user content: its stored content
            # first, then its entries (agent_work_log; nothing to do and no
            # object store call for a turn without one).
            delete_turn_log(turn_ref)
            for answer_ref in _child_documents(turn_ref.collection("model_answers")):
                answer_ref.delete()
            turn_ref.delete()
        for version_ref in _child_documents(chat_ref.collection("context_versions")):
            version_ref.delete()
        # Agent document versions hold full user content; their files are
        # already removed by AgentFiles.cleanup_chat before this cascade.
        for document_ref in _child_documents(chat_ref.collection("documents")):
            for version_ref in _child_documents(document_ref.collection("versions")):
                version_ref.delete()
            document_ref.delete()
        # The lines its answers changed in the workspace's files.
        delete_for_chat(chat_ref)
        # Proposed Google actions carry event/mail payloads and recipients.
        for action_ref in _child_documents(chat_ref.collection("actions")):
            action_ref.delete()
        # Gmail message references (account, headers) read in this chat.
        for evidence_ref in _child_documents(chat_ref.collection("google_evidence")):
            evidence_ref.delete()
        chat_ref.delete()

    def sweep_abandoned_turns(self, uid: str, chat_id: str) -> None:
        """purge_abandoned_turns before a new turn. Opportunistic, best
        effort: a new turn is the natural moment to notice that an earlier one
        was abandoned. This must never block the run, so every failure here
        is swallowed after logging."""
        try:
            self.purge_abandoned_turns(uid, chat_id)
        except Exception:
            logging.warning("abandoned-turn sweep failed for chat %s", chat_id)

    def purge_abandoned_turns(self, uid: str, chat_id: str, *, now=None) -> list[str]:
        """Retire pending turns that no run can ever finish.

        A reload or a closed tab drops the browser's turn binding, leaving a
        turn pending forever: invisible in the transcript, unfinishable, and
        skipped by every context build. Retiring them keeps the lifecycle
        honest. Completed and failed turns are never touched, and the sweep is
        bounded so it can sit on the turn-creation path.
        """
        now = now or datetime.now(timezone.utc)
        cutoff = now - timedelta(seconds=ABANDONED_TURN_MAX_AGE_SECONDS)
        turns_ref = self._chat_ref(uid, chat_id).collection("turns")
        query = turns_ref.where(
            filter=FieldFilter("status", "==", TURN_STATUS_PENDING)
        ).limit(ABANDONED_TURN_SWEEP_LIMIT)
        retired: list[str] = []
        # The turn an Agent run still works on, read once a turn is old
        # enough to go ("" until then, None: none).
        running = ""
        for snapshot in query.stream():
            data = snapshot.to_dict() or {}
            created_at = data.get("created_at")
            if not isinstance(created_at, datetime) or created_at.tzinfo is None:
                continue
            # A turn whose answer stands while its reviewers still work
            # (agent_runs.hand_over) ages from that moment: the chat's next
            # message comes right after it, and a two-hour workspace turn
            # is older than the cutoff by then. Its run's reaper ends it if
            # the reviewers die (agent_sessions.reap_delegation).
            fixed_at = data.get("agent_answer_fixed_at")
            if isinstance(fixed_at, datetime) and fixed_at.tzinfo is not None:
                created_at = max(created_at, fixed_at)
            if created_at > cutoff:
                continue
            if running == "":
                # A run that is alive renews the chat's lock with its lease
                # (agent_sessions: agent_lock_until). A workspace run of
                # forty minutes is older than the cutoff and not abandoned:
                # another message to its chat (a second tab, a Watch's run)
                # failed it here and then was refused itself, and the run
                # ended at its next step without an answer.
                chat = self._chat_ref(uid, chat_id).get().to_dict() or {}
                lock = chat.get("agent_lock_until")
                running = chat.get("agent_turn_id") if isinstance(lock, datetime) and lock > now else None
            if snapshot.id == running:
                continue
            try:
                self.fail_turn(uid, chat_id, snapshot.id, error_code="abandoned")
                retired.append(snapshot.id)
            except ChatStoreError:
                # Raced with a real completion or another sweep. The turn is no
                # longer pending, which is exactly the desired end state.
                continue
        return retired


def _is_live_chat(snapshot) -> bool:
    if not snapshot.exists:
        return False
    return (snapshot.to_dict() or {}).get("status") != CHAT_STATUS_DELETING


def read_together(refs, transaction=None, *, db=None):
    """``refs`` read in one round trip (Firestore's get_all), in their order;
    a missing document is a snapshot that does not exist. With
    ``transaction`` inside it, else through ``db``. Each read on its own
    costs a round trip of its own, and they add up on the way from Send to
    the first model request."""
    get_all = getattr(transaction, "get_all", None) if transaction is not None else getattr(db, "get_all", None)
    if get_all is None:
        return [ref.get(transaction=transaction) if transaction is not None else ref.get() for ref in refs]
    # Asked once each, however often a caller names one.
    unique = list({ref.path: ref for ref in refs}.values())
    found = {snapshot.reference.path: snapshot for snapshot in get_all(unique)}
    return [found[ref.path] for ref in refs]


def _workspace_part(chat: dict) -> dict | None:
    """What deleting the chat's part in the workspace needs from its record
    (``agent_vm``), small enough to outlive the chat on its job: the names
    (the folder's carries title words, as the folder itself still does) and
    when it first claimed the workspace."""
    record = chat.get("agent_vm")
    if not isinstance(record, dict):
        return None
    part = {key: record[key] for key in ("name", "workspace", "folder", "created_at") if key in record}
    part["temporary"] = chat.get("temporary") is True
    return part


def _new_deletion_job(uid: str, chat_id: str, now: datetime) -> dict:
    return {
        "schema_version": CHAT_DELETION_JOB_SCHEMA_VERSION,
        "uid": uid,
        "chat_id": chat_id,
        "status": "pending",
        "attempts": 0,
        "created_at": now,
        "updated_at": now,
        # Due immediately: the request itself runs the cascade right away, and
        # if that process dies the next retention tick picks the job up.
        "next_attempt_at": now,
    }


def resume_chat_deletions(db=None, *, now=None, limit: int = CHAT_DELETION_SWEEP_LIMIT) -> int:
    """Retry due single-chat deletion jobs; called by the hourly retention loop.

    Every job is idempotent: the cascade walks deepest level first and the
    counter was already decremented with the tombstone, so a repeat after a
    crash between any two batches only removes what is left. Returns the number
    of jobs completed in this tick.
    """
    if db is None:
        from app.core.security import db_firestore
        db = db_firestore
    now = now or datetime.now(timezone.utc)
    store = ChatStore(db)
    completed = 0
    # Single-field range on one collection: served by Firestore's automatic
    # index, no composite index to deploy.
    due_jobs = db.collection(CHAT_DELETION_JOBS_COLLECTION).where(
        filter=FieldFilter("next_attempt_at", "<=", now)
    ).limit(limit)
    for snapshot in due_jobs.stream():
        job = snapshot.to_dict() or {}
        uid = str(job.get("uid") or "")
        chat_id = str(job.get("chat_id") or "")
        if not uid or not _ID_RE.fullmatch(chat_id):
            snapshot.reference.delete()
            continue
        if store.run_chat_deletion(uid, chat_id, now=now):
            completed += 1
    return completed


def expire_temporary_chats(db=None, *, now=None, limit: int = TEMPORARY_CHAT_SWEEP_LIMIT) -> int:
    """Delete the temporary chats whose deadline passed (a tab closed without
    leaving them); called by the hourly retention loop. Each goes the regular
    durable way (request_chat_deletion, then run_chat_deletion): a failed
    cascade stays a deletion job. A deadline whose chat is gone, or not
    temporary, is dropped alone. Returns how many chats were deleted."""
    if db is None:
        from app.core.security import db_firestore
        db = db_firestore
    now = now or datetime.now(timezone.utc)
    store = ChatStore(db)
    deleted = 0
    # Single-field range on one collection: Firestore's automatic index.
    due = db.collection(TEMPORARY_CHATS_COLLECTION).where(
        filter=FieldFilter("expires_at", "<=", now)
    ).limit(limit)
    for snapshot in due.stream():
        try:
            if _expire_temporary_chat(store, snapshot, now=now):
                deleted += 1
        except Exception as exc:
            # One entry's failure (an account deleted meanwhile, a short
            # outage) never stops the sweep: it comes again after
            # TEMPORARY_CHAT_RETRY, behind the entries due before it.
            logging.warning("temporary chat expiry failed category=%s", safe_exception(exc))
            try:
                snapshot.reference.update({"expires_at": now + TEMPORARY_CHAT_RETRY})
            except Exception as retry_exc:
                logging.warning("temporary chat expiry not postponed category=%s", safe_exception(retry_exc))
    return deleted


def _expire_temporary_chat(store, snapshot, *, now) -> bool:
    """One due deadline: its chat deleted the durable way. A deadline whose
    chat is gone, not temporary or already being deleted (its deletion job
    goes on with its own backoff) is dropped alone. Returns whether the
    chat's cascade finished now."""
    entry = snapshot.to_dict() or {}
    uid = str(entry.get("uid") or "")
    chat_id = str(entry.get("chat_id") or "")
    if not uid or not _ID_RE.fullmatch(chat_id):
        snapshot.reference.delete()
        return False
    chat = store._chat_ref(uid, chat_id).get()
    data = (chat.to_dict() or {}) if chat.exists else {}
    if data.get("temporary") is not True or data.get("status") != CHAT_STATUS_ACTIVE:
        snapshot.reference.delete()
        return False
    # A message sent while the sweep worked through earlier deadlines moved
    # this one on: read as it is now, not as the query found it.
    current = (snapshot.reference.get().to_dict() or {}).get("expires_at")
    if isinstance(current, datetime) and current > now:
        return False
    try:
        store.request_chat_deletion(uid, chat_id)
    except ChatNotFound:
        snapshot.reference.delete()
        return False
    return store.run_chat_deletion(uid, chat_id, now=now)


# Texts the root receipt of an Agent run holds while it runs
# (agent_sessions.AgentSessionStore): the user's messages into the running
# response, the open pause with the agent's question or a reviewer's reason,
# and the decision on it. The receipt itself is billing and outlives its chat
# (agent_runs); these words go with the chat.
RUN_RECEIPT_TEXT_FIELDS = ("user_notes", "hold", "hold_decision")
RECEIPT_SCRUB_BATCH = 100


def _child_documents(collection_ref) -> list:
    """List a collection's document references, newest SDKs and fakes alike.

    ``list_documents`` also returns "missing" parent documents that exist only
    because a subcollection hangs beneath them, which ``stream`` skips. That
    matters for deletion, so it is preferred where available.
    """
    lister = getattr(collection_ref, "list_documents", None)
    if callable(lister):
        return list(lister())
    return [snapshot.reference for snapshot in collection_ref.stream()]


def _collapse_whitespace(value: object) -> str:
    if not isinstance(value, str):
        raise ValueError("value must be a string")
    return " ".join(unicodedata.normalize("NFKC", value).split())


def _safe_non_negative_int(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return 0
    return value


def _safe_positive_int(value: object, default: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return default
    return value


def _idempotent_turn_id(chat_id: str, client_request_id: str) -> str:
    digest = hashlib.sha256(
        f"chat-turn\0{chat_id}\0{client_request_id}".encode("utf-8")
    ).hexdigest()
    return digest[:32]


def same_turn_question(existing: dict, question: str) -> bool:
    # An old client may retry its original text against a v1 Agent turn
    # that stored only the folded question. New turns must match exactly.
    if existing.get("execution_mode") == "agent" and existing.get("schema_version", 1) == 1:
        question = unicodedata.normalize("NFKC", question).strip()
    return existing.get("question") == question


def _same_turn_request(
    existing: dict,
    *,
    question: str,
    mode: str,
    deep_search: bool,
    selected_models: list[str],
    consensus_model: str,
) -> bool:
    return (
        same_turn_question(existing, question)
        and existing.get("mode") == mode
        and existing.get("deep_search") is deep_search
        and existing.get("selected_models") == selected_models
        and existing.get("consensus_model") == consensus_model
    )


def _cursor_secret() -> bytes:
    value = (
        os.environ.get("CHAT_CURSOR_SECRET", "").strip()
        or os.environ.get("WATCH_UNSUBSCRIBE_SECRET", "").strip()
    )
    if len(value) < 16:
        raise ChatCursorUnavailable("Chat cursor signing is not configured")
    return value.encode("utf-8")


def _encode_chat_cursor(
    updated_at: object, document_id: str, *, owner_scope: str
) -> str:
    if not _ID_RE.fullmatch(str(document_id or "")):
        raise ChatStoreError("Chat cursor boundary has an invalid document ID")
    return _encode_cursor_payload(
        {
            "v": _CURSOR_VERSION,
            "k": "chats",
            "updated_at": _timestamp_to_cursor(updated_at),
            "id": document_id,
        },
        owner_scope=owner_scope,
    )


def _encode_turn_cursor(
    position: object, document_id: str, *, owner_scope: str
) -> str:
    if not _valid_turn_position(position):
        raise ChatStoreError("Turn cursor boundary has an invalid position")
    if not _ID_RE.fullmatch(str(document_id or "")):
        raise ChatStoreError("Turn cursor boundary has an invalid document ID")
    return _encode_cursor_payload(
        {
            "v": _CURSOR_VERSION,
            "k": "turns",
            "position": position,
            "id": document_id,
        },
        owner_scope=owner_scope,
    )


def _encode_cursor_payload(payload_data: dict, *, owner_scope: str) -> str:
    payload = json.dumps(
        payload_data,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    encoded_payload = _b64encode(payload)
    signature = hmac.new(
        _cursor_secret(),
        f"chat-cursor\0{owner_scope}\0{encoded_payload}".encode("utf-8"),
        hashlib.sha256,
    ).digest()
    return f"{encoded_payload}.{_b64encode(signature)}"


def _decode_chat_cursor(
    cursor: str, *, owner_scope: str
) -> tuple[DatetimeWithNanoseconds, str]:
    payload = _decode_cursor_payload(cursor, kind="chats", owner_scope=owner_scope)
    if set(payload) != {"v", "k", "updated_at", "id"}:
        raise InvalidChatCursor("Invalid chat cursor")
    try:
        timestamp = parse_cursor_timestamp(payload.get("updated_at"))
    except (TypeError, ValueError) as exc:
        raise InvalidChatCursor("Invalid chat cursor") from exc
    return timestamp, payload["id"]


def parse_cursor_timestamp(text: object) -> DatetimeWithNanoseconds:
    """Read back a ``format_cursor_timestamp`` value, losslessly.

    Raises ValueError for anything else. The pattern allows no more digits
    than the type holds, so a page cursor never starts a query at a rounded
    position.
    """
    if not isinstance(text, str) or not _CURSOR_TIMESTAMP_RE.fullmatch(text):
        raise ValueError("invalid cursor timestamp")
    return _CursorTimestamp.from_rfc3339(text)


def _decode_turn_cursor(cursor: str, *, owner_scope: str) -> tuple[int, str]:
    payload = _decode_cursor_payload(cursor, kind="turns", owner_scope=owner_scope)
    if set(payload) != {"v", "k", "position", "id"}:
        raise InvalidChatCursor("Invalid chat cursor")
    position = payload.get("position")
    if not _valid_turn_position(position):
        raise InvalidChatCursor("Invalid chat cursor")
    return position, payload["id"]


def _decode_cursor_payload(cursor: str, *, kind: str, owner_scope: str) -> dict:
    try:
        encoded_payload, encoded_signature = str(cursor).split(".", 1)
        expected = hmac.new(
            _cursor_secret(),
            f"chat-cursor\0{owner_scope}\0{encoded_payload}".encode("utf-8"),
            hashlib.sha256,
        ).digest()
        supplied = _b64decode(encoded_signature)
        if not hmac.compare_digest(expected, supplied):
            raise ValueError("invalid signature")
        payload = json.loads(_b64decode(encoded_payload).decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("invalid cursor payload")
        document_id = payload.get("id")
        version = payload.get("v")
        if (
            isinstance(version, bool)
            or not isinstance(version, int)
            or version != _CURSOR_VERSION
            or payload.get("k") != kind
        ):
            raise ValueError("invalid cursor scope")
        if not isinstance(document_id, str) or not _ID_RE.fullmatch(document_id):
            raise ValueError("invalid document id")
        return payload
    except ChatCursorUnavailable:
        raise
    except Exception as exc:
        raise InvalidChatCursor("Invalid chat cursor") from exc


def _timestamp_to_cursor(value: object) -> str:
    if not isinstance(value, datetime) or value.tzinfo is None:
        raise ChatStoreError("Chat cursor boundary has an invalid timestamp")
    try:
        offset = value.utcoffset()
    except (OverflowError, ValueError) as exc:
        raise ChatStoreError("Chat cursor boundary has an invalid timestamp") from exc
    if offset is None:
        raise ChatStoreError("Chat cursor boundary has an invalid timestamp")
    if isinstance(value, DatetimeWithNanoseconds):
        if offset.total_seconds() != 0:
            raise ChatStoreError("Chat cursor boundary timestamp must be UTC")
        return value.rfc3339()
    normalized = value.astimezone(timezone.utc)
    return normalized.isoformat(timespec="microseconds").replace("+00:00", "Z")


# The text form of a Firestore timestamp in a page cursor (bookmark list too).
format_cursor_timestamp = _timestamp_to_cursor


def _valid_turn_position(value: object) -> bool:
    return (
        not isinstance(value, bool)
        and isinstance(value, int)
        and 1 <= value <= _MAX_FIRESTORE_INTEGER
    )


def _b64encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _b64decode(value: str) -> bytes:
    decoded = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    if _b64encode(decoded) != value:
        raise ValueError("non-canonical base64")
    return decoded
