import logging
from typing import Any, Literal, Optional
from firebase_admin import auth, firestore
from fastapi import APIRouter, BackgroundTasks, Request, Body, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.core.rate_limit import limiter, api_uid_limiter, ApiUidRateLimitExceeded
from app.core.i18n_middleware import request_language
from app.core.observability import safe_exception
import app.core.config as cfg
from app.core.entitlements import entitlements_for
from app.core.security import (
    AuthenticationUnavailable,
    TierStatusUnavailable,
    verify_user_token,
    extract_id_token,
    get_user_tier,
    is_user_pro,
    is_user_admin,
    invalidate_tier_cache,
    db_firestore,
    auth_unavailable_error,
    require_ai_consent,
)
from app.core import security
from app.services import agent_quota, agent_vm, chat_inbox, connect_access, dictation, mcp_connections
from app.services.usage_repository import (
    FirestoreUsageRepository,
    UsageRunNotFound,
    UsageTransitionError,
)
from app.services.account_deletion import FirestoreAccountDeletion
from app.services import account_language, ai_consent, apple_sign_in, agent_memory, memory_edit, persistence_guard, usage_overview, user_memory, user_settings
from app.services.user_memory import FirestoreUserMemoryRepository

router = APIRouter()
run_usage_repository = FirestoreUsageRepository(db_firestore)
account_deletion = FirestoreAccountDeletion(db_firestore)
user_memory_repository = FirestoreUserMemoryRepository(db_firestore)
memory_edit_repository = memory_edit.FirestoreMemoryEditRepository(db_firestore)
memory_edit_service = memory_edit.MemoryEditService(memory_edit_repository)
agent_memory_repository = agent_memory.FirestoreAgentMemoryRepository(db_firestore)
user_settings_repository = user_settings.FirestoreUserSettingsRepository(db_firestore)


class UsageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id_token: str = Field(min_length=1, max_length=8192)


def _token_budget(uid: str, tier):
    """The shared daily token account, as Agent and the pipeline report it."""
    try:
        return run_usage_repository.account_snapshot(uid, agent_quota.account_tier(uid, tier))
    except TierStatusUnavailable:
        raise HTTPException(
            status_code=503,
            detail="Our database isn’t responding right now. Try again in a moment.",
        ) from None
    except Exception as exc:
        logging.error("Token budget read failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Our database isn’t responding right now. Try again in a moment.") from None

def _account_status_unavailable() -> HTTPException:
    """A token that could not be checked is no rejected token: 503 + Retry-After."""
    return auth_unavailable_error()


@router.get("/user_status")
@limiter.limit("20/minute")
def get_user_status(request: Request, background_tasks: BackgroundTasks):
    """
    Prüft den Status des Nutzers (Free vs. Pro) basierend auf dem ID-Token.
    Wird beim Seiten-Load (checkUserStatusOnLoad) aufgerufen. Nebenbei merkt
    sich das Konto die Sprache der Seite für spätere Mails (account_language),
    erst nach der Antwort.
    """
    auth_header = request.headers.get("Authorization")
    if not auth_header or not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid Authorization header")

    token = auth_header.split(" ")[1]

    try:
        uid = verify_user_token(token)

        try:
            tier = get_user_tier(uid)
            consented = security.has_ai_consent(uid)
            audio_consent = security.has_audio_consent(uid)
        except TierStatusUnavailable:
            raise HTTPException(
                status_code=503,
                detail="Our database isn’t responding right now. Try again in a moment.",
            ) from None
        entitlements = entitlements_for(tier)
        background_tasks.add_task(
            account_language.record, uid, request_language(request), db=db_firestore,
        )

        # The Agent's VM: admins only unless AGENT_VM_ACCESS=all (routers/agent.py vm_allowed).
        vm_access = agent_vm.open_to_all() or is_user_admin(uid)
        return {
            "uid": uid,
            # is_pro heisst weiterhin "Frontier-Modelle" und ist
            # fuer Plus False; "tier" traegt die vollstaendige Stufe.
            "is_pro": entitlements.is_pro,
            # Agent is open to every signed-in account; premium
            # models inside it still follow is_pro.
            "agent_access": True,
            **({"mcp_enabled": True} if mcp_connections.configured() else {}),
            "tier": entitlements.tier,
            "attachments": entitlements.attachments,
            "resolve": entitlements.resolve,
            # One daily token account for every mode (Agent and pipeline).
            "token_budget": _token_budget(uid, tier),
            # The account's own Claude and ChatGPT plans (docs/connect.md),
            # each while its switch is open for this account.
            "connect": {name: True for name in connect_access.open_providers(uid, is_admin=is_user_admin(uid))},
            # Only the operator's own browsers switch analytics off with it
            # (analytics-opt-out.js); same cached flags as the tier above.
            "is_admin": is_user_admin(uid),
            # The sidebar shows what needs its user instead of every chat (static/js/inbox.js).
            **({"inbox": True} if chat_inbox.open_to(uid) else {}),
            # Its VM time today (agent_vm_time.py), for the settings; only
            # where the account's messages have a VM, which the settings then promise.
            **({"vm_time": _vm_time(uid)} if vm_access and agent_vm.configured() else {}),
            # Whether its questions may go to the AI providers yet; without
            # it the browser asks before the first one (ai-consent.js).
            "ai_consent": consented,
            "dictation": bool(dictation.configured_key()),
            "audio_consent": audio_consent,
        }

    except HTTPException:
        raise
    except AuthenticationUnavailable:
        # The account check could not be read (a short Firestore outage): no
        # refusal, or the browser would turn Agent off for the session. A 5xx
        # makes it ask again (firebase.js checkUserStatusOnLoad).
        raise _account_status_unavailable() from None
    except Exception as exc:
        logging.error("User status check failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=401, detail="Authentication failed")

def _vm_time(uid):
    """Today's VM time, or None when it cannot be read (the settings then say
    nothing about it)."""
    from app.services import agent_vm_time
    try:
        return agent_vm_time.status(db_firestore, uid)
    except Exception as exc:
        logging.warning("VM time status unavailable category=%s", safe_exception(exc))
        return None


@router.post("/usage")
@limiter.limit("20/minute")
def get_usage_post(request: Request, data: UsageRequest):
    """
    Liefert das gemeinsame Tokenkonto des aktuellen UTC-Tags zurück.
    """
    token = data.id_token
    
    try:
        uid = verify_user_token(token)
    except AuthenticationUnavailable:
        raise _account_status_unavailable() from None
    except Exception:
        raise HTTPException(status_code=401, detail="Authentication failed")

    try:
        tier = get_user_tier(uid)
    except TierStatusUnavailable:
        raise HTTPException(
            status_code=503,
            detail="Our database isn’t responding right now. Try again in a moment.",
        ) from None
    entitlements = entitlements_for(tier)

    # Ein Kontodokument pro UTC-Tag (und Reset-Generation) traegt Agent und
    # Pipeline gemeinsam.
    token_budget = _token_budget(uid, tier)

    return {
        "is_pro": entitlements.is_pro,
        "tier": entitlements.tier,
        "attachments": entitlements.attachments,
        "resolve": entitlements.resolve,
        "token_budget": token_budget,
        "utc_date": token_budget["day"],
    }


@router.post("/usage/run/release")
@limiter.limit("20/minute")
def release_usage_run(request: Request, data: dict = Body(...)):
    token = extract_id_token(request, data)
    if not token:
        raise HTTPException(status_code=401, detail="Authentication required")
    try:
        uid = verify_user_token(token)
    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except Exception:
        raise HTTPException(status_code=401, detail="Authentication failed")

    key = data.get("usage_run_key")
    if not isinstance(key, str) or not key.strip():
        raise HTTPException(status_code=400, detail="Missing usage_run_key")
    try:
        result = run_usage_repository.release(uid, key.strip())
    except UsageRunNotFound:
        raise HTTPException(status_code=404, detail="Usage run not found") from None
    except UsageTransitionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None

    return {
        "status": result.status.value,
        "utc_date": result.utc_date,
    }

class UserMemoryRequest(BaseModel):
    """Das selbst geschriebene Profil samt grosser, manueller Notiz.

    Die Grenzen hier sind Missbrauchsschutz; die verbindlichen Laengen setzt
    ``user_memory.sanitize_profile``. Grosszuegigere API-Werte verhindern 422er
    fuer Text, der nach der Normalisierung laengst passt.
    """

    model_config = ConfigDict(extra="forbid")

    enabled: bool = True
    role: str = Field(default="", max_length=1000)
    focus: str = Field(default="", max_length=1000)
    style: str = Field(default="", max_length=1000)
    constraints: str = Field(default="", max_length=1000)
    # ``None`` unterscheidet alte Browser, die das additive Feld noch nicht
    # kennen, von einem bewussten Leeren durch die aktuelle UI (``""``).
    notes: Optional[str] = Field(default=None, max_length=30_000)
    # "Let Agent update memory". ``None`` (older browsers) keeps the stored value.
    auto_memory: Optional[bool] = None
    # Die Revision, die der Editor geladen hat (Compare-and-swap). Alte
    # Browser senden sie nicht: sie bekommen 409 mit Reload-Hinweis, statt
    # neuere Inhalte (anderer Tab, Remember/Correct, Undo) still zu
    # ueberschreiben.
    expected_revision: Optional[int] = Field(default=None, ge=0, le=9_007_199_254_740_991)


class UserMemoryEditRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    client_request_id: str = Field(min_length=8, max_length=128)
    source_kind: str = Field(min_length=1, max_length=32)
    selected_text: str = Field(min_length=1, max_length=memory_edit.MAX_SOURCE_CHARS)
    intent: Literal["add", "correct"] = "correct"
    # Das autoritative Limit kommt aus der Admin-Konfiguration; der groessere
    # Pydantic-Cap verhindert nur unbeschraenkte Request-Bodies.
    correction: str = Field(min_length=1, max_length=2_000)


class MemoryItemChange(BaseModel):
    """``group``: one of ``agent_memory.GROUPS``; on an update, an explicit
    ``null`` means "not sorted yet" and a missing one keeps the group (with
    a group and no text an update only moves the memory). ``origin``:
    "import" marks an add as imported pasted text; any other value is the
    user's own (a client never writes as Agent)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    op: Literal["add", "update", "delete"]
    id: str = Field(default="", max_length=16)
    text: str = Field(default="", max_length=2_000)
    group: Optional[str] = Field(default=None, max_length=32)
    origin: Optional[str] = Field(default=None, max_length=16)


class MemoryItemsRequest(BaseModel):
    """Changes the user makes to saved memories in Settings (compare-and-swap)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    changes: list[MemoryItemChange] = Field(min_length=1, max_length=agent_memory.MAX_USER_CHANGES_PER_REQUEST)
    expected_revision: int = Field(ge=0, le=9_007_199_254_740_991)


class UserMemoryUndoRequest(BaseModel):
    """``revision_id`` as the edit's response named it: a change of the saved
    memories (16 hex) or an edit of the memory note (32 hex, answered only)."""

    model_config = ConfigDict(extra="forbid", strict=True)

    revision_id: str = Field(pattern=r"^(?:[0-9a-f]{16}|[0-9a-f]{32})$")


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


class AudioConsentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: str = Field(max_length=32)
    allowed: bool


@router.put("/api/my/dictation-consent")
@limiter.limit("10/minute")
def set_audio_consent(request: Request, payload: AudioConsentRequest):
    uid = _account_uid(request)
    if payload.allowed:
        require_ai_consent(uid)
        if payload.version != security.AUDIO_CONSENT_VERSION or not dictation.configured_key():
            raise HTTPException(status_code=409, detail="Reload before enabling dictation.")
    try:
        ai_consent.record(uid, db=db_firestore, audio=payload.allowed)
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except Exception as exc:
        logging.error("Audio consent not recorded category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Consent could not be saved.") from None
    return {"audio_consent": payload.allowed}


class DictationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    pcm16: str = Field(min_length=1, max_length=3_840_000)


@router.post("/api/my/dictation")
@limiter.limit("15/minute")
def dictate(request: Request, payload: DictationRequest):
    uid = _account_uid(request)
    key = dictation.configured_key()
    if not key:
        raise HTTPException(status_code=503, detail="Dictation is unavailable.")
    require_ai_consent(uid)
    try:
        pcm = dictation.decode(payload.pcm16)
    except ValueError:
        raise HTTPException(status_code=422, detail="Invalid recording.") from None
    try:
        api_uid_limiter.check(uid, "dictation", 8)
        text = dictation.transcribe(db_firestore, uid, key, pcm, language=request_language(request))
    except ApiUidRateLimitExceeded as exc:
        raise HTTPException(status_code=429, detail="Too many recordings.", headers=exc.headers) from None
    except dictation.ConsentRequired:
        raise HTTPException(status_code=403, detail={"code": "audio_consent_required",
                                                    "error": "Allow audio transcription first."}) from None
    except dictation.DailyLimit:
        raise HTTPException(status_code=429, detail={"code": "dictation_limit",
                                                    "error": "Daily dictation limit reached."}) from None
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except dictation.TranscriptionFailed:
        raise HTTPException(status_code=502, detail="Transcription failed.") from None
    except Exception as exc:
        logging.error("Dictation unavailable category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Dictation is unavailable.") from None
    return JSONResponse({"text": text}, headers={"Cache-Control": "no-store"})


def _memory_tier(uid: str) -> str:
    try:
        return get_user_tier(uid)
    except TierStatusUnavailable:
        raise HTTPException(
            status_code=503,
            detail="Our database isn’t responding right now. Try again in a moment.",
        ) from None


def _items_listing(items: list, revision: int, review) -> dict:
    # last_review: the daily review's latest change (memory_review.py), for
    # its one line with Undo in Settings › Memory; counts only, no texts.
    return {"items": [agent_memory.public_item(item) for item in items], "items_revision": int(revision),
            "last_review": review, "groups": list(agent_memory.GROUPS)}


def _memory_items(uid: str) -> dict:
    return _items_listing(*agent_memory_repository.get_with_review(uid))


def _memory_response(profile: dict, *, tier, revision: int, items: Optional[dict] = None) -> dict:
    from app.services.memory_import import MAX_IMPORT_CHARS
    notes_limit = cfg.get_memory_char_limit(tier)
    return {
        "status": "success",
        "memory": profile,
        "revision": int(revision),
        "groups": list(agent_memory.GROUPS),
        **(items or {}),
        "limits": {
            "items": agent_memory.MAX_ITEMS,
            "item_chars": agent_memory.MAX_ITEM_CHARS,
            "field_chars": user_memory.MAX_FIELD_CHARS,
            "notes_chars": notes_limit,
            "profile_chars": notes_limit + (
                user_memory.MAX_PROFILE_CHARS - user_memory.MAX_NOTES_CHARS
            ),
            "import_chars": MAX_IMPORT_CHARS,
        },
    }


def _read_memory(uid: str, tier) -> tuple[dict, int, list, int, Any]:
    profile, revision = user_memory_repository.get_with_revision(uid, max_notes_chars=cfg.get_memory_char_limit(tier))
    return (profile, revision, *agent_memory_repository.get_with_review(uid))


def _migrated(uid: str, profile: dict, items: list) -> bool:
    """Move the short profile fields into saved memories when there is
    something to move (agent_memory.migrate_profile). Fail-open: Settings
    show the fields as they are and the next read tries again."""
    try:
        if not agent_memory.profile_migration_pending(profile, items):
            return False
        return bool(agent_memory_repository.migrate_profile(uid).get("written"))
    except persistence_guard.AccountDeletionInProgress:
        return False
    except Exception as exc:
        logging.warning("memory profile move failed category=%s", safe_exception(exc))
        return False


@router.get("/api/my/memory")
@limiter.limit("30/minute")
def get_user_memory(request: Request, background_tasks: BackgroundTasks):
    uid = _account_uid(request)
    tier = _memory_tier(uid)
    try:
        profile, revision, items, items_revision, review = _read_memory(uid, tier)
        if _migrated(uid, profile, items):
            profile, revision, items, items_revision, review = _read_memory(uid, tier)
    except Exception as exc:
        logging.error("user memory read failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Memory is temporarily unavailable.") from None
    if profile.get("enabled") and profile.get("auto_memory") and any(item.get("group") is None for item in items):
        # Memories without a group, in an account whose memory the agent may
        # write: the next review tick sorts them (memory_review.py). Only
        # with the opt-in: without it no model reads the memory.
        from app.services import memory_review
        background_tasks.add_task(memory_review.mark_sort_due, getattr(agent_memory_repository, "db", None), uid)
    return _memory_response(profile, tier=tier, revision=revision,
                            items=_items_listing(items, items_revision, review))


@router.put("/api/my/memory")
@limiter.limit("20/minute")
def put_user_memory(request: Request, payload: UserMemoryRequest):
    uid = _account_uid(request)
    if payload.expected_revision is None:
        # Transition rule for a tab still running an older app version: it
        # cannot prove which Memory it edited, so it must reload first. A plain
        # string detail keeps that old UI's error line readable.
        raise HTTPException(
            status_code=409,
            detail="Memory was updated by a newer version of consens.io. Reload the page before saving.",
        )
    tier = _memory_tier(uid)
    fields = payload.model_dump(exclude={"expected_revision"})
    try:
        profile, revision = user_memory_repository.save_with_revision(
            uid,
            fields,
            max_notes_chars=cfg.get_memory_char_limit(tier),
            expected_revision=payload.expected_revision,
        )
    except user_memory.MemoryRevisionConflict as exc:
        # Only the revision number goes back; the editor keeps its draft and
        # offers to load the newer Memory or to keep editing deliberately.
        raise HTTPException(
            status_code=409,
            detail={
                "error_code": "revision_conflict",
                "message": "Memory changed in another tab or through Remember/Correct memory. Your draft was not saved.",
                "revision": exc.current_revision,
            },
        ) from None
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except Exception as exc:
        logging.error("user memory write failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Memory could not be saved.") from None
    return _memory_response(profile, tier=tier, revision=revision)


_MEMORY_EDIT_HTTP_STATUS = {
    "disabled": 503,
    "provider_unavailable": 503,
    "memory_unavailable": 503,
    "provider_failed": 502,
    "invalid_model_patch": 502,
    "daily_limit": 429,
    "minute_limit": 429,
    "global_limit": 429,
    "edit_in_progress": 409,
    "idempotency_conflict": 409,
    "revision_conflict": 409,
    "memory_full": 409,
    "undo_expired": 409,
    "undo_conflict": 409,
    "not_undoable": 409,
    "interrupted": 409,
    "lease_lost": 409,
    "revision_not_found": 404,
}


_AGENT_MEMORY_HTTP_STATUS = {
    "revision_conflict": 409,
    "undo_conflict": 409,
    "not_undoable": 409,
    "not_found": 404,
    "memory_full": 409,
}


def _raise_agent_memory_error(exc: agent_memory.AgentMemoryError):
    detail = {"error_code": exc.code, "message": exc.message}
    if exc.revision is not None:
        detail["revision"] = exc.revision
    raise HTTPException(status_code=_AGENT_MEMORY_HTTP_STATUS.get(exc.code, 422), detail=detail) from None


def _items_write(uid: str, operation):
    try:
        result = operation()
    except agent_memory.AgentMemoryError as exc:
        _raise_agent_memory_error(exc)
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except HTTPException:
        raise
    except Exception as exc:
        logging.error("saved memories write failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Memory could not be saved.") from None
    # The write is committed. A failed follow-up read must not report the
    # save as failed (the user would retry an applied change): answer success
    # without the list and let the browser reload it (`items_stale`).
    try:
        listing = _memory_items(uid)
    except Exception as exc:
        logging.warning("saved memories reread failed category=%s", safe_exception(exc))
        return {"status": "success", **(result or {}), "items_stale": True}
    return {"status": "success", **(result or {}), **listing}


@router.post("/api/my/memory/items")
@limiter.limit("30/minute")
def change_memory_items(request: Request, payload: MemoryItemsRequest):
    """Add, edit, regroup or delete saved memories by hand, or save imported
    ones (adds with ``origin: "import"``; the request is then logged as an
    import). Same rules as Agent, minus evidence."""
    uid = _account_uid(request)

    def operation():
        changes = []
        for change in payload.changes:
            # Unset fields stay unset: an update without "group" keeps the group.
            data = change.model_dump(exclude_unset=True)
            imported = data.pop("origin", None) == agent_memory.IMPORT_SOURCE
            normalized = agent_memory.normalize_change(data, origin="user")
            if imported and normalized["op"] == "add":
                normalized["origin"] = agent_memory.IMPORT_SOURCE
            changes.append(normalized)
        source = agent_memory.IMPORT_SOURCE if any(change.get("origin") for change in changes) else ""
        result = agent_memory_repository.apply(
            uid, changes, origin="user", expected_revision=payload.expected_revision, source=source)
        # The id lets Settings offer Undo for a change made by hand, the way
        # it does for Agent's: a deleted memory comes back.
        return {"result": result.get("status"), "change_id": result.get("change_id")}

    return _items_write(uid, operation)


@router.delete("/api/my/memory/items")
@limiter.limit("10/minute")
def clear_memory_items(request: Request):
    """Delete every saved memory and its Undo history."""
    uid = _account_uid(request)
    return _items_write(uid, lambda: {"result": "cleared", "cleared_revision": agent_memory_repository.clear(uid)})


@router.get("/api/my/memory/changes")
@limiter.limit("30/minute")
def list_memory_changes(request: Request):
    """The change log of the last 30 days, newest first, with whether each
    change can be undone right now (agent_memory.public_change)."""
    uid = _account_uid(request)
    try:
        changes = agent_memory_repository.list_changes(uid)
    except Exception as exc:
        logging.error("memory changes read failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Memory is temporarily unavailable.") from None
    return {"changes": changes}


@router.post("/api/my/memory/changes/{change_id}/undo")
@limiter.limit("20/minute")
def undo_memory_change(request: Request, change_id: str):
    """Undo one change Agent (or the user) made, if nothing changed it since."""
    uid = _account_uid(request)
    if not agent_memory.CHANGE_ID_RE.fullmatch(change_id):
        raise HTTPException(status_code=404, detail={"error_code": "not_found",
                                                     "message": "This memory change is no longer available."})
    return _items_write(uid, lambda: {"result": agent_memory_repository.undo(uid, change_id)["status"]})


def _raise_memory_edit_error(exc: memory_edit.MemoryEditError):
    raise HTTPException(
        status_code=_MEMORY_EDIT_HTTP_STATUS.get(exc.code, 422),
        detail={"error_code": exc.code, "message": exc.safe_message},
    ) from None


@router.post("/api/my/ai-consent")
@limiter.limit("10/minute")
def agree_to_ai_providers(request: Request):
    """The account agrees, once, that its questions go to the AI providers
    (app/services/ai_consent.py). Agreeing again only renews the date."""
    uid = _account_uid(request)
    try:
        ai_consent.record(uid, db=db_firestore)
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except Exception as exc:
        logging.error("AI consent not recorded category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Your consent could not be saved. Please try again.") from None
    return {"ai_consent": True}


@router.post("/api/my/memory/edit")
@limiter.limit("10/minute")
def edit_user_memory(request: Request, payload: UserMemoryEditRequest):
    uid = _account_uid(request)
    tier = _memory_tier(uid)
    # The selected text and the correction go to a model.
    require_ai_consent(uid)
    try:
        result = memory_edit_service.edit(
            uid,
            tier=tier,
            client_request_id=payload.client_request_id,
            source_kind=payload.source_kind,
            selected_text=payload.selected_text,
            correction=payload.correction,
            intent=payload.intent,
            config=cfg.get_memory_edit_config(),
        )
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except memory_edit.MemoryEditError as exc:
        _raise_memory_edit_error(exc)
    if result.get("status") == "reserved":
        return JSONResponse(status_code=202, content={"status": "processing"})
    return result


@router.post("/api/my/memory/undo")
@limiter.limit("10/minute")
def undo_user_memory(request: Request, payload: UserMemoryUndoRequest):
    """Undo of a Remember/Correct memory edit, from its notice in the chat.
    The same change can be undone in Settings' history as well."""
    uid = _account_uid(request)
    try:
        return memory_edit_repository.undo(uid, payload.revision_id)
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except memory_edit.MemoryEditError as exc:
        _raise_memory_edit_error(exc)


class UserSettingsPatchRequest(BaseModel):
    """Only the named settings change; ``null`` resets one to the app default.

    Values are checked setting by setting (user_settings.validate_changes):
    one the server does not take is reported in ``rejected`` and the others
    are still saved.
    """

    model_config = ConfigDict(extra="forbid", strict=True)

    settings: dict[str, Any] = Field(min_length=1, max_length=user_settings.MAX_PATCH_FIELDS)


def _settings_response(state, rejected: Optional[list] = None) -> dict:
    values, revision, field_revisions = state
    response = {"settings": values, "revision": int(revision), "field_revisions": field_revisions}
    if rejected is not None:
        response["rejected"] = rejected
    return response


def _settings_unavailable(exc: Exception, action: str):
    logging.error("user settings %s failed category=%s", action, safe_exception(exc))
    raise HTTPException(
        status_code=503,
        detail="Settings are temporarily unavailable." if action == "read" else "Settings could not be saved.",
    ) from None


@router.get("/api/my/settings")
@limiter.limit("30/minute")
def get_user_settings(request: Request):
    uid = _account_uid(request)
    try:
        return _settings_response(user_settings_repository.get(uid))
    except Exception as exc:
        _settings_unavailable(exc, "read")


@router.get("/api/my/usage")
@limiter.limit("30/minute")
def get_usage_overview(request: Request):
    """For the page Usage: the list prices it estimates with, and the account's
    use of the models of consens per day in requests and tokens, never in money.
    Without the latter the page still has everything about the user's own plans."""
    uid = _account_uid(request)
    try:
        days = usage_overview.consens_days(db_firestore, uid)
    except Exception as exc:
        logging.error("usage overview read failed category=%s", safe_exception(exc))
        days = None
    return {"prices": usage_overview.prices(), "consens": days}


@router.patch("/api/my/settings")
@limiter.limit("60/minute")
def patch_user_settings(request: Request, payload: UserSettingsPatchRequest):
    uid = _account_uid(request)
    try:
        # Per account, beside the per-address limit above.
        api_uid_limiter.check(uid, "settings:write", 60)
    except ApiUidRateLimitExceeded as exc:
        raise HTTPException(status_code=429, detail="Too many settings changes. Please wait.",
                            headers=exc.headers) from None
    changes, rejected = user_settings.validate_changes(payload.settings)
    try:
        state = (user_settings_repository.update(uid, changes) if changes
                 else user_settings_repository.get(uid))
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except Exception as exc:
        _settings_unavailable(exc, "write")
    return _settings_response(state, rejected)


@router.post("/delete_account")
@limiter.limit("3/minute")
def delete_account(request: Request, data: dict = Body(default={})):
    """
    Löscht den Account vollständig (DSGVO Art. 17) über einen dauerhaften
    Löschauftrag (FirestoreAccountDeletion.start, dann cleanup_uid).
    allow_unverified=True, damit auch unbestätigte Accounts gelöscht werden können.
    """
    id_token = extract_id_token(request, data)
    if not id_token:
        raise HTTPException(status_code=401, detail="Authentication required")

    try:
        # Account deletion is a deliberately rare sensitive action. Pay the
        # live Firebase revocation/disabled-user lookup here instead of on every
        # ordinary app read.
        uid = verify_user_token(
            id_token,
            allow_unverified=True,
            check_revoked=True,
        )
    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except Exception:
        raise HTTPException(status_code=401, detail="Authentication failed")
    try:
        user = auth.get_user(uid)
        apple = apple_sign_in.grant(data.get("apple"))
        account_deletion.start(uid, email=str(user.email or ""), **({"apple": apple} if apple else {}))
    except Exception as exc:
        logging.error(
            "delete_account: durable deletion job could not start category=%s",
            safe_exception(exc),
        )
        raise HTTPException(
            status_code=503,
            detail="Account deletion could not be started safely. Please try again.",
        ) from None

    try:
        errors = account_deletion.cleanup_uid(uid)
    except Exception as exc:
        # start() has already persisted the fail-closed job. A transient read
        # or cleanup coordinator outage must therefore remain an honest 202;
        # the maintenance loop will retry the same idempotent job.
        logging.error(
            "delete_account: cleanup attempt failed category=%s",
            safe_exception(exc),
        )
        errors = ["cleanup_coordinator"]
    invalidate_tier_cache(uid)
    if errors:
        return JSONResponse(
            status_code=202,
            content={
                "status": "cleanup_pending",
                "cleanup_pending": True,
                "message": (
                    "Account access is blocked. Remaining personal-data cleanup "
                    "is queued and will be retried automatically."
                ),
            },
        )
    return {"status": "deleted", "cleanup_pending": False}


@router.post("/track-interest")
@limiter.limit("5/minute")
def track_interest(request: Request, data: dict = Body(...)):
    """
    Speichert das Interesse an der Pro-Version in der DB.
    """
    token = data.get("id_token")
    source = data.get("source", "unknown")
    
    if not token:
         raise HTTPException(status_code=401, detail="Authentication failed")

    try:
        uid = verify_user_token(token)
        if is_user_pro(uid):
            raise HTTPException(status_code=409, detail="Pro access is already active.")
        user_email = auth.get_user(uid).email
        waitlist = db_firestore.collection("pro_waitlist")
        request_ref = waitlist.document(uid)
        existing = request_ref.get()
        legacy_pending = False
        if not existing.exists:
            legacy_pending = any(
                waitlist.where("uid", "==", uid).limit(1).stream()
            )
        if existing.exists or legacy_pending:
            return {
                "status": "pending",
                "already_requested": True,
                "message": "Your Pro beta request is already pending.",
            }

        source = str(source or "unknown")[:80]
        if source not in {"pro_beta_modal", "unknown"}:
            source = "other"
        interest_data = {
            "uid": uid,
            "email": user_email,
            "timestamp": firestore.SERVER_TIMESTAMP,
            "source": source,
            "status": "pending",
        }
        created = persistence_guard.create_pro_beta_request(
            uid=uid,
            doc_ref=request_ref,
            payload=interest_data,
            db=db_firestore,
        )
        if not created:
            return {
                "status": "pending",
                "already_requested": True,
                "message": "Your Pro beta request is already pending.",
            }
        return {
            "status": "success",
            "already_requested": False,
            "message": "Your Pro beta request has been received.",
        }

    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except HTTPException:
        raise
    except Exception as exc:
        logging.error("Pro beta request failed category=%s", safe_exception(exc))
        raise HTTPException(
            status_code=503,
            detail="Could not request Pro access. Please try again later.",
        ) from exc
