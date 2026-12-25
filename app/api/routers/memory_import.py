"""Settings › Memory: import memories from pasted text or from the memory note.

The rules live in services/memory_import.py. The preview sends the text to a
model and writes nothing but its counters; the import saves what the user
picked as one change, which ``POST /api/my/memory/changes/{id}/undo``
(routers/users.py) takes back, the emptied note included.
"""

from __future__ import annotations

import logging
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

import app.core.config as cfg
from app.core.observability import safe_exception
from app.core.rate_limit import limiter
from app.core.security import (
    AuthenticationUnavailable,
    TierStatusUnavailable,
    auth_unavailable_error,
    db_firestore,
    extract_id_token,
    get_user_tier,
    require_ai_consent,
    verify_user_token,
)
from app.services import agent_memory, memory_import, persistence_guard, user_memory


router = APIRouter()
memory_repository = agent_memory.FirestoreAgentMemoryRepository(db_firestore)
profile_repository = user_memory.FirestoreUserMemoryRepository(db_firestore)
service = memory_import.MemoryImportService(db_firestore)

PREVIEW_PATH = "/api/my/memory/import/preview"
IMPORT_PATH = "/api/my/memory/import"
_MAX_REVISION = 9_007_199_254_740_991

_STATUS = {
    "empty_text": 422,
    "text_too_long": 422,
    "no_note": 422,
    "invalid_request": 422,
    "import_limit": 429,
    "import_unavailable": 503,
    "revision_conflict": 409,
    "memory_full": 409,
}


# Where pasted text is from; an older browser sends none and gets the import as it was.
ImportedFrom = Literal[agent_memory.IMPORTED_FROM]


class ImportPreviewRequest(BaseModel):
    """``text`` (pasted, with ``imported_from``) or ``source: "note"`` (the
    stored note, which the browser does not send back). The length of
    ``text`` is the service's to refuse (``text_too_long``); the route's body
    cap bounds it."""

    model_config = ConfigDict(extra="forbid", strict=True)

    text: Optional[str] = None
    source: Optional[Literal["note"]] = None
    imported_from: Optional[ImportedFrom] = None


class ImportItem(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    text: str = Field(max_length=2_000)
    group: Optional[str] = Field(default=None, max_length=32)


class ImportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    items: list[ImportItem] = Field(min_length=1, max_length=agent_memory.MAX_ITEMS)
    expected_revision: int = Field(ge=0, le=_MAX_REVISION)
    clear_note: bool = False
    # The memory profile's revision (GET /api/my/memory "revision"); needed with clear_note.
    expected_memory_revision: Optional[int] = Field(default=None, ge=0, le=_MAX_REVISION)
    imported_from: Optional[ImportedFrom] = None


def _account_uid(request: Request) -> str:
    token = extract_id_token(request, {})
    if not token:
        raise HTTPException(status_code=401, detail="Authentication required")
    try:
        return verify_user_token(token)
    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except Exception:
        raise HTTPException(status_code=401, detail="Authentication failed") from None


def _refuse(code: str, message: str, *, retry_after: int | None = None, **extra):
    headers = {"Retry-After": str(int(retry_after))} if retry_after else None
    raise HTTPException(status_code=_STATUS.get(code, 422), detail={"error_code": code, "message": message, **extra},
                        headers=headers) from None


def _deleting():
    raise HTTPException(status_code=403, detail="This account is being deleted.") from None


@router.post(PREVIEW_PATH)
@limiter.limit("6/minute")
def preview_memory_import(request: Request, payload: ImportPreviewRequest):
    """Proposed memories for the pasted text or the stored note; nothing is saved."""
    uid = _account_uid(request)
    from_note = payload.source == "note"
    # The note is its own source; imported_from describes pasted text.
    if from_note == (payload.text is not None) or (from_note and payload.imported_from is not None):
        _refuse("invalid_request", "Send either the text to import or source \"note\".")
    # The text (or the note) goes to a model.
    require_ai_consent(uid)
    try:
        result = service.preview(uid, text=payload.text, from_note=from_note, imported_from=payload.imported_from)
    except memory_import.MemoryImportError as exc:
        _refuse(exc.code, exc.message, retry_after=exc.retry_after)
    except persistence_guard.AccountDeletionInProgress:
        _deleting()
    except Exception as exc:
        logging.error("memory import preview failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Memory is temporarily unavailable.") from None
    return {"status": "success", **result}


def _conflict(uid: str, exc: agent_memory.AgentMemoryError):
    """409 with both current revisions, read again (best effort): the
    browser reloads Memory and imports its picks against them."""
    current = {}
    try:
        current["items_revision"] = memory_repository.get(uid)[1]
        current["memory_revision"] = profile_repository.get_with_revision(uid)[1]
    except Exception as read_error:
        logging.warning("memory import conflict reread failed category=%s", safe_exception(read_error))
    _refuse(exc.code, exc.message, revision=exc.revision, **current)


@router.post(IMPORT_PATH)
@limiter.limit("20/minute")
def save_memory_import(request: Request, payload: ImportRequest):
    """Save the picked memories as one change, with ``clear_note`` emptying the
    memory note in the same transaction (both undone by one Undo); each new
    memory keeps ``imported_from``."""
    uid = _account_uid(request)
    try:
        tier = get_user_tier(uid)
    except TierStatusUnavailable:
        raise HTTPException(status_code=503, detail="Our database isn’t responding right now. Try again in a moment.") from None
    try:
        result = service.commit(uid, [item.model_dump() for item in payload.items],
                                expected_revision=payload.expected_revision, clear_note=payload.clear_note,
                                expected_memory_revision=payload.expected_memory_revision,
                                imported_from=payload.imported_from)
    except memory_import.MemoryImportError as exc:
        _refuse(exc.code, exc.message)
    except agent_memory.AgentMemoryError as exc:
        if exc.code == "revision_conflict":
            _conflict(uid, exc)
        index = getattr(exc, "index", None)
        _refuse(exc.code, exc.message, **({"index": index} if index is not None else {}))
    except persistence_guard.AccountDeletionInProgress:
        _deleting()
    except Exception as exc:
        logging.error("memory import write failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Memory could not be saved.") from None
    # Saved. A failed reread must not report it as failed (the user would
    # import twice): success without the lists, and the browser reloads.
    try:
        items, items_revision, review = memory_repository.get_with_review(uid)
        profile, revision = profile_repository.get_with_revision(uid, max_notes_chars=cfg.get_memory_char_limit(tier))
    except Exception as exc:
        logging.warning("memory import reread failed category=%s", safe_exception(exc))
        return {"status": "success", **result, "items_stale": True}
    return {"status": "success", **result, "items": [agent_memory.public_item(item) for item in items],
            "items_revision": int(items_revision), "last_review": review, "groups": list(agent_memory.GROUPS),
            "memory": profile, "revision": int(revision)}
