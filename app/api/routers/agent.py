"""Bounded Agent turns in the existing chat storage (every signed-in account)."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import dataclasses
from datetime import datetime, timezone
import logging
import re
from typing import Literal, Optional
from fastapi import APIRouter, HTTPException, Request, Query
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator
from firebase_admin import firestore

from app.core.observability import provider_diagnostic, safe_exception, safe_traceback
from app.services.error_alerts import report_server_exception
from app.core import config as cfg
from app.core.rate_limit import limiter, api_uid_limiter, ApiUidRateLimitExceeded
from app.core.storage_patience import carried, fault_of
from app.core.security import (
    TierStatusUnavailable, db_firestore, get_user_tier, is_user_admin, is_user_pro, require_ai_consent,
)
from app.api.routers.chat_history import _chat_uid, _raise_store_error
from app.api.routers.bookmarks import _bookmark_meta, _running_agent_turn, prepare_agent_share_result
from app.services import agent_questions, chat_inbox, chat_projects, chat_text_search, connect_share, persistence_guard, prompt_config
from app.services import agent_changes, agent_quota, agent_secrets, agent_vm, push
from app.services.agent_memory import FirestoreAgentMemoryRepository, MemorySnapshot
from app.services.agent_comparison import AgentPreferences, comparison_selection
from app.services.agent_runs import AgentRunStore, DICTATED_NOTE, get_agent_turn_context
from app.services.agent_sessions import HoldActionRefused, NotesFull
from app.services.agent_policy import AgentPolicy
from app.services import agent_mcp, mcp_connections, quote_refs
from app.services.agent_delegation import DelegationLoop
from app.services.agent_provider_limits import AgentProviderCooldown, agent_failure, provider_cooldowns
from app.services.agent_tools import configured_model
from app.services.chat_branches import Beside
from app.services.agent_runtime import AgentCapacityExceeded, AgentStreamingResponse, agent_capacity
from app.services import account_changes
from app.services.account_changes import RunSigns
from app.services.agent_background import AgentRunDuplicate, AgentRunStopped, AgentShuttingDown, agent_background
from app.services.chat_store import (MAX_APP_CONTEXT_CHARS, branch_servers, chat_metadata, derive_title, same_turn_question,
                                     validate_question, ChatNotFound,
                                     TurnNotResumable, TurnStatusConflict, _idempotent_turn_id)
from app.services.llm.agent_client import (PRO_REASONING_EFFORTS, REASONING_EFFORT_PATTERN, AgentCompletion, agent_model,
                                           agent_model_options, default_agent_model_id, free_default_effort,
                                           resolve_agent_model)
from app.services.llm.attachments import MAX_ATTACHMENTS
from app.services.llm.credentials import resolve_developer_api_keys, openrouter_api_key
from app.services.llm.provider_runtime import AnalysisBudgetExceeded, ProviderCancellation, ProviderCancelled
from app.services.llm.streaming import SSE_HEADERS, SSE_PADDING
from app.services.agent_live import agent_live
from app.services.llm.mock_llm import mock_llm_enabled
from app.services.agent_calendar import GoogleSelection
from app.services.user_settings import MAX_REVIEWER_INSTRUCTIONS_CHARS, reviewer_instructions

router = APIRouter()
# The highest frame or entry a reader can ask to follow on from: past it,
# a position is no number a stream gives (islice and Firestore's cursors
# take nothing above 2**63; JavaScript counts exactly up to 2**53).
MAX_AFTER = 2 ** 53


def require_agent_access(uid):
    """Agent is open to every signed-in account.

    The daily token account (agent_quota) limits it per tier; what stays Pro
    are the premium models (require_model_access) and the high reasoning
    levels (require_reasoning_access).
    The tier is still read here (cached) although it does not decide
    access: every Agent route reads it again for the token account, and an
    unavailable tier service must answer 503 up front, before any write,
    rather than fail later inside a route.
    """
    if not uid:
        raise HTTPException(status_code=401, detail="Log in to use Agent.")
    try:
        get_user_tier(uid)
    except TierStatusUnavailable:
        raise HTTPException(
            status_code=503, detail="Our database isn’t responding right now. Try again in a moment."
        ) from None


def _premium_allowed(uid):
    try:
        return is_user_pro(uid) or is_user_admin(uid)
    except TierStatusUnavailable:
        raise HTTPException(
            status_code=503, detail="Our database isn’t responding right now. Try again in a moment."
        ) from None


def require_model_access(uid, model_ids):
    """Premium models stay Pro in Agent exactly as in Compare and Consensus.
    Checks the current form of a migrated ID, the model the run uses
    (comparison_selection): kimi-k3 runs as Kimi K3.1 Pro."""
    model_ids = [cfg.canonical_model_id(model_id) for model_id in model_ids if model_id]
    premium = [model_id for model_id in model_ids if model_id and model_id in cfg.PREMIUM_MODELS]
    if premium and not _premium_allowed(uid):
        labels = ", ".join(cfg.get_model_label(model_id) for model_id in premium)
        raise HTTPException(status_code=403, detail=f"{labels} is available on Pro. Choose another model.")


# The expensive reasoning levels are Pro: they multiply the
# chat model's thinking tokens. Without Pro, Auto runs as Medium where the
# model offers it (agent_client.free_default_effort, below in run_agent).


def require_reasoning_access(uid, reasoning_effort):
    if reasoning_effort in PRO_REASONING_EFFORTS and not _premium_allowed(uid):
        raise HTTPException(status_code=403, detail="High reasoning levels are available on Pro. Choose Auto or a lower level.")


# One mode for every account (agent_audit.py): the agent
# answers itself, the user's comparison models follow its work and review its
# answer, and it may ask them its question (compare_models). Its workspace,
# the account's Linux VM (workspace, live view, restore), only for admins
# after the workspace's security audit; AGENT_VM_ACCESS=all
# gives it to every account (agent_vm.open_to_all).
def vm_allowed(uid):
    if agent_vm.open_to_all():
        return True
    try:
        return is_user_admin(uid)
    except TierStatusUnavailable:
        raise HTTPException(
            status_code=503, detail="Our database isn’t responding right now. Try again in a moment."
        ) from None


# The user handed the workspace's browser back this recently: they just
# worked in it (the hand-back button sends "Done in the browser.",
# agent-chat.js continueAfterHandback).
RECENT_HANDBACK_SECONDS = 600


def browser_turn(record):
    """The user and the workspace's browser in its ``record``
    (agent_workspace.control_of): 0 while they have it, the seconds since
    they handed it back when that was within RECENT_HANDBACK_SECONDS, else
    None."""
    import time
    from app.services import agent_workspace
    has, returned = agent_workspace.control_of(record)
    if has:
        return 0
    ago = time.time() - returned if returned else None
    return ago if ago is not None and 0 <= ago < RECENT_HANDBACK_SECONDS else None


def workspace_turn(uid):
    """The workspace as a message starts, from one read of its record:
    (browser_turn, the sites its browser is logged in to as the agent noted
    them, agent_workspace.sign_ins). (None, []) when it cannot be read."""
    from app.services import agent_workspace
    try:
        record = agent_workspace.record(db_firestore, uid)
    except Exception as exc:
        logging.warning("Agent workspace browser state unavailable category=%s", safe_exception(exc))
        return None, []
    return browser_turn(record), agent_workspace.sign_ins(record)


def workspace_closed(chat_data, browser):
    """Whether this message starts without the workspace's tools, only with
    open_workspace (agent_vm.on_demand, DelegationLoop._open_workspace).
    It starts with them where the chat's last message used the workspace
    (finish_run: agent_workspace_used) or the user has its browser or just
    handed it back (``browser``, browser_turn): the work goes on there. With
    the browser's state unknown it starts closed: the agent can open it."""
    return agent_vm.on_demand() and not chat_data.get("agent_workspace_used") and browser is None


def _memory_snapshot(uid):
    """The user's memory for one turn: one batched read, fail-open.

    Read per turn and never cached across requests: a memory the user deleted
    a moment ago must not reach the next prompt.
    """
    try:
        tier = get_user_tier(uid)
    except TierStatusUnavailable:
        tier = None
    return FirestoreAgentMemoryRepository(db_firestore).snapshot(
        uid, max_notes_chars=cfg.get_memory_char_limit(tier))


class FirstChat(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    title: str = Field(max_length=120)
    mcp_servers: mcp_connections.Selection | None = None


class AgentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    chat_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    client_request_id: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
    bookmark_id: str = Field(pattern=r"^[A-Za-z0-9_]{1,100}$")
    question: str
    stream: Literal[True] = True
    recover_only: bool = False
    new_chat: FirstChat | None = None
    model_id: str | None = Field(default=None, min_length=1, max_length=160)
    reasoning_effort: str = Field(default="default", pattern=REASONING_EFFORT_PATTERN)
    comparison_models: dict[str, str] | None = Field(default=None, max_length=9)
    # Ignored: the contradiction source check is gone; pages still open
    # from before keep sending it.
    check_sources: bool = False
    file_ids: list[str] = Field(default_factory=list, max_length=MAX_ATTACHMENTS)
    google_selection: GoogleSelection | None = None
    google_data_consent: bool = False
    # Ignored since the Agent has one mode: the route sets what
    # a message runs with (AgentPreferences). Pages still open from before
    # keep sending depth, quorum, autonomy, judges, audit and vm.
    agent_preferences: dict | None = None
    # Who checks this message's work (account setting ``reviewers``,
    # user_settings.py): the value the composer showed, sent with it. Older
    # pages send none: the reviewers follow.
    # Kept with the turn (agent_settings.reviewers), no part of the request's
    # identity: a turn recovers after the setting changed.
    reviewers: Literal["always", "workspace", "off"] = "always"
    # Whether the reviewers' findings reach the agent (account setting
    # ``findings_to_agent``, agent_review_feedback): sent like ``reviewers``,
    # so no message pays a read for it; older pages send none = off. No part
    # of the request's identity either.
    findings_to_agent: bool = False
    # Whether the page shows the user's likely next message in the empty field
    # (account setting ``suggest_next``, next_message.py): sent like
    # ``reviewers``; older pages and a Watch's runs send none = off.
    suggest_next: bool = False
    # The user's own words to the reviewers (account setting
    # ``reviewer_instructions``, agent_audit.REVIEW_PROMPT_INSTRUCTIONS): sent
    # like ``reviewers``; older pages send none. Only the reviewers' prompt
    # holds them, never the turn or the agent's. No part of the request's
    # identity either.
    reviewer_instructions: str | None = Field(default=None, max_length=MAX_REVIEWER_INSTRUCTIONS_CHARS)
    # The composer's microphone wrote at least part of the message
    # (static/js/dictated-text.js). The turn keeps it (agent_settings) for an
    # edit or a retry; the models read it in the message's app context. No
    # part of the request's identity.
    dictated: bool = False
    # The browser's IANA zone (Intl): the date in the message's app context.
    # A name the server does not know counts as none (the app's zone).
    timezone: str | None = Field(default=None, max_length=64)
    # A new chat started in one of the account's projects (the sidebar's
    # "New chat" of a project, chat-projects.js): its sidebar entry joins the
    # project when it is first written (_save_bookmark). No part of the
    # request's identity.
    project_id: str | None = Field(default=None, pattern=r"^p_[A-Za-z0-9]{12}$")
    # The first message of a chat in a project: the project's name and its newest
    # chats, which the user has on the page they write on (chat_projects.page_note).
    # Quoted to the model in the message's app context. No part of the request's identity.
    project_page: chat_projects.ProjectPage | None = None
    # "Retry" under a message that failed: that turn. With nothing in it to
    # keep, this one stands in its place (chat_store.create_turn), and the run
    # waits for a busy provider from its first step on
    # (DelegationLoop.asked_again). No part of the request's identity.
    replaces: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,128}$")
    # "Continue" under a response that broke off: the turn it goes on from.
    # Refused once the chat has gone on (a second click, tab or device), so
    # the work is not picked up twice. Its run waits for a busy provider like
    # one that was asked again. No part of the request's identity.
    resume_turn_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,128}$")

    # The open questions of the chat this message answers, by their ids: the
    # user tapped them under the newest answer (agent_questions.py). All others
    # stay open, whatever they wrote. No part of the request's identity.
    answers: list[str] | None = Field(default=None, min_length=1, max_length=agent_questions.MOST_OPEN)

    @field_validator("answers")
    @classmethod
    def valid_answers(cls, value):
        return question_ids(value)

    @field_validator("timezone")
    @classmethod
    def known_timezone(cls, value):
        from zoneinfo import ZoneInfo
        try:
            return value if value and ZoneInfo(value) else None
        except Exception:
            return None

    @field_validator("reviewer_instructions")
    @classmethod
    def valid_reviewer_instructions(cls, value):
        return reviewer_instructions(value)

    @field_validator("file_ids")
    @classmethod
    def valid_files(cls, value):
        import re
        if len(set(value)) != len(value) or any(not re.fullmatch(r"[a-f0-9]{32}", item) for item in value):
            raise ValueError("Invalid file IDs")
        return value

    @field_validator("question")
    @classmethod
    def valid_question(cls, value):
        return validate_question(value)


def question_ids(value):
    if value is not None and (len(set(value)) != len(value) or not all(agent_questions.ID.fullmatch(one) for one in value)):
        raise ValueError("Invalid question IDs")
    return value


def _save_bookmark(uid, payload, store, turn, *, quiet=False, started=False, extra=None, chat_data=None, news=False):
    """The chat's sidebar entry after ``turn``. ``quiet``: a Watch's run that
    found nothing keeps the entry where it is; only a chat that has none yet
    (one the Watches page opened, agent_watches.create) gets it. ``started``:
    the turn only began, so the entry is made and never replaced: written
    beside the run, it can come after the answer's. ``extra``: more fields of
    the entry (a branch's name, routers/chat_branches.py). ``chat_data``: the
    chat's stored fields, read just now with the turn (_saved_turn).
    ``news``: the turn has ended, and nobody may have been there (chat_inbox.py)."""
    chat = store.get_chat(uid, payload.chat_id) if chat_data is None else chat_metadata(payload.chat_id, chat_data)
    if chat["status"] != "active":
        raise ChatNotFound("Chat not found")
    ref = db_firestore.collection("users").document(uid).collection("bookmarks").document(payload.bookmark_id)
    # Before a normal save only the transaction needs the entry. A
    # project is chosen only at creation, and a quiet run usually writes
    # nothing at all.
    project = getattr(payload, "project_id", None)
    if project or quiet or started:
        existing = ref.get()
        if existing.exists:
            project = None
            if (existing.to_dict() or {}).get("chat_id") != payload.chat_id:
                raise TurnStatusConflict("Bookmark belongs to another conversation")
            if quiet or started:
                return _bookmark_meta(payload.bookmark_id, existing.to_dict())

    kept, asked = None, False

    def current_guard(current):
        nonlocal kept, asked
        asked = bool(news and agent_questions.open_in(current))
        if not current:
            return True
        if current.get("chat_id") != payload.chat_id:
            raise TurnStatusConflict("Bookmark belongs to another conversation")
        if quiet or started or current.get("agent_turn_position", 0) > turn["position"]:
            kept = current
            return False
        if news:
            # By the entry as the transaction reads it: another page may have answered meanwhile.
            for name in (agent_questions.FIELD, agent_questions.OPEN_FIELD, agent_questions.SETTLED_FIELD, agent_questions.TURN_FIELD):
                patch.pop(name, None)
            patch.update(agent_questions.after_turn(current, turn))
        return True

    def chat_guard(_tx, snapshot):
        if not snapshot.exists or (snapshot.to_dict() or {}).get("status") != "active":
            raise ChatNotFound("Chat not found")
    patch = {
        "query": turn["question"], "title": chat["title"], "mode": "Agent",
        "execution_mode": "agent", "chat_id": payload.chat_id, "turn_id": turn["id"],
        "agent_turn_position": turn["position"],
        "timestamp": firestore.SERVER_TIMESTAMP, "sources": [], "attachments": turn.get("attachments", []),
        "previous_question": "", "previous_turn": {}, "share_result_id": "",
        "consensus_model": turn["consensus_model"], "included_providers": [], "model_labels": {},
        "responses": {"consensus": turn.get("consensus", ""), "differences": "", "differences_data": None},
    }
    if turn["position"] == 1:
        # Its text is indexed message by message from here on (_index_text).
        patch[chat_text_search.INDEXED_FIELD] = chat_text_search.INDEX_VERSION
    if project and _project_exists(uid, project):
        patch[chat_projects.FIELD] = project
    if news and not quiet:
        patch.update(chat_inbox.mark(uid, turn))
    patch.update(extra or {})
    try:
        bookmark = persistence_guard.write_bookmark(
            uid=uid, db=db_firestore, doc_ref=ref, transaction_guard=chat_guard,
            guarded_ref=store._chat_ref(uid, payload.chat_id), current_guard=current_guard, patch=patch)
    except persistence_guard.PersistenceConflictError:
        if kept is None:
            raise
        bookmark = kept
    if asked and not agent_questions.open_in(bookmark):
        # The model withdrew the last one itself: no device goes on asking.
        push.over(uid, payload.bookmark_id)
    return _bookmark_meta(payload.bookmark_id, bookmark)


def _index_text(uid, payload, store, turn):
    """The message's words for the sidebar's search, beside the answer
    (chat_text_search.py). A Watch's run that found nothing adds none."""
    if not _temporary(turn) and not _quiet_watch_run(turn):
        chat_text_search.later(store.db, uid, payload.chat_id, payload.bookmark_id, [turn])


def _list_started_chat(uid, payload, store, turn):
    """A new chat's entry while its first answer is still being written:
    another device, or the app opened again, finds the chat and follows its
    run (agent-chat.js followRunning). Without it the chat stands nowhere
    until the answer is saved, and a pause there cannot be decided."""
    try:
        _save_bookmark(uid, payload, store, turn, started=True)
    except persistence_guard.PersistenceConflictError:
        # The answer's entry came first.
        pass
    except Exception as exc:
        # The answer's own save makes the entry, and says so if it cannot.
        logging.warning("Agent chat entry not made at the start category=%s", safe_exception(exc))


def _project_exists(uid, project_id):
    """Whether a new chat's entry may join ``project_id``. A project deleted
    meanwhile, or a list that cannot be read, leaves the chat among the
    others: the answer is saved either way."""
    if not project_id:
        return False
    try:
        return any(project["id"] == project_id for project in chat_projects.list_projects(db_firestore, uid))
    except Exception as exc:
        logging.warning("Agent chat project unavailable category=%s", safe_exception(exc))
        return False


def _temporary(turn):
    """The turn belongs to a temporary chat (chat_store.create_chat): it has
    no sidebar entry, so none is written for it."""
    return (turn.get("agent_settings") or {}).get("temporary") is True


def _repeats(turn):
    """Time-based recurring Watches stay quiet without a finding. A one-time
    or webhook task always shows its result in the chat."""
    watch_run = (turn.get("agent_settings") or {}).get("watch_run")
    return bool(watch_run) and not (isinstance(watch_run, dict) and (watch_run.get("once") or watch_run.get("event")))


def _quiet_watch_run(turn):
    """A Watch's scheduled run that found nothing for the user (agent_watches.py):
    its chat keeps its place in the sidebar. A pause is mailed like a finding."""
    run = turn.get("agent_watch_run") if isinstance(turn.get("agent_watch_run"), dict) else {}
    return _repeats(turn) and not (run.get("finding") or run.get("done") or run.get("pause"))


def _watch_history_chars():
    from app.services import agent_watches
    return agent_watches.HISTORY_CHARS


def _saved_turn(uid, payload, store, turn_id):
    """The chat's stored fields and the turn, in one round trip."""
    chat_data, turn = store.chat_and_turn(uid, payload.chat_id, turn_id)
    if turn is None:
        raise ChatNotFound("Chat not found")
    return chat_data, turn


def _final(uid, payload, store, turn, *, chat_data=None):
    """The frame a finished answer goes out with. The browser frees the
    composer on it, so what can be read beside the chat entry's save is.
    ``chat_data`` as for _save_bookmark."""
    allowance = _ALLOWANCE_READS.submit(carried(agent_quota.snapshot), store.db, uid)
    bookmark_meta = None if _temporary(turn) else _save_bookmark(uid, payload, store, turn,
                                                                quiet=_quiet_watch_run(turn), chat_data=chat_data, news=True)
    _index_text(uid, payload, store, turn)
    # Tell the browser whether the next message needs Google consent. The
    # chat marker can be set by a tool during this turn (Gmail evidence).
    settings = turn.get("agent_settings") or {}
    google_data = bool(settings.get("google_data"))
    google_consent = google_data and settings.get("google_data_consent") is True
    servers = []
    if not google_data:
        try:
            chat = (chat_data if chat_data is not None
                    else store._chat_ref(uid, payload.chat_id).get().to_dict() or {})
            servers = branch_servers(chat)
            google_data = bool(chat.get("google_data"))
            google_consent = google_data and chat.get("google_consent") is True
        except Exception as exc:
            # A hint for the composer only; the server rule still enforces consent.
            logging.warning("Agent chat Google marker unavailable category=%s", safe_exception(exc))
    final = {"chat_id": payload.chat_id, "turn_id": turn["id"], "turn": turn,
             **({"mcp_servers": servers} if servers else {}),
             "response": turn.get("consensus", ""), "execution_mode": "agent", "bookmark_meta": bookmark_meta,
             "google_data": google_data, "google_consent": google_consent, "temporary": _temporary(turn)}
    try:
        final["token_budget"] = allowance.result()
    except Exception as exc:
        # Answer and chat entry are saved; without it the browser asks for the allowance itself.
        logging.warning("Agent allowance unavailable category=%s", safe_exception(exc))
    return final


def _handover_frame(uid, payload, store, event):
    """The ``handover`` frame: the turn as the final frame names it, its
    answer fixed and its review still running, and the chat entry saved. None
    when it cannot be read or saved; the final frame follows anyway."""
    try:
        chat_data, turn = _saved_turn(uid, payload, store, event["turn_id"])
        return _final(uid, payload, store, turn, chat_data=chat_data)
    except Exception as exc:
        logging.warning("Agent hand-over frame unavailable category=%s", safe_exception(exc))
        return None


def _bookmark_limit_failure(exc):
    """The answer is saved in the chat, but the sidebar entry hit a storage cap.

    Freeing space and recovering adds the entry; an answer too large for any
    entry cannot be recovered that way.
    """
    if exc.code == "bookmark_too_large":
        return {"error": "This answer is too large to keep in your chats.", "code": exc.code, "recoverable": False}
    return {"error": "Your saved chats are full. Delete an old chat, then recover this answer.",
            "code": exc.code, "recoverable": True, "recovery_state": "saved"}


def _save_interrupted(uid, payload, store, turn_id):
    try:
        turn = store.get_turn(uid, payload.chat_id, turn_id)
    except Exception as exc:
        logging.warning("Interrupted Agent snapshot unavailable category=%s", safe_exception(exc))
        return None
    if turn["status"] == "failed" and not _temporary(turn):
        try:
            # A Watch's failed run moves nothing in the sidebar either.
            turn["bookmark_meta"] = _save_bookmark(uid, payload, store, turn,
                                                   quiet=_repeats(turn), news=True)
            _index_text(uid, payload, store, turn)
        except Exception as exc:
            logging.warning("Interrupted Agent bookmark unavailable category=%s", safe_exception(exc))
    return turn


@router.get("/agent/models")
@limiter.limit("60/minute")
def available_agent_models(request: Request):
    from fastapi.responses import JSONResponse
    uid = _chat_uid(request)
    require_agent_access(uid)
    return JSONResponse({**agent_model_options(), "new_chat": True,
                         "token_budget": agent_quota.snapshot(db_firestore, uid)},
                        headers={"Cache-Control": "private, no-store"})


@router.get("/agent/budget")
@limiter.limit("60/minute")
def available_agent_budget(request: Request):
    uid = _chat_uid(request)
    require_agent_access(uid)
    return JSONResponse({"token_budget": agent_quota.snapshot(db_firestore, uid)},
                        headers={"Cache-Control": "private, no-store"})


# Reads a new message needs before its turn exists, side by side
# (_turn_reads). One after another, with the turn's creation, its history and
# the first step's admission, about 25 Firestore round trips lay between Send
# and the first model request, 2-3 s in prod before a model saw the question.
_TURN_READS = ThreadPoolExecutor(max_workers=24, thread_name_prefix="agent-turn-read")


def _project_instructions(uid, payload, reads):
    """The user's instructions of the project the chat sits in: "" for none,
    None when they could not be read (the agent is told, the message goes
    on). By the chat's own entry, before its first answer by the project the
    chat was started in; a side question has its chat's. A temporary chat
    sits in none."""
    chat = reads["turn"].result()[0]
    entry = reads["bookmark"].result()
    try:
        if chat.get("side_of"):
            project_id = chat_projects.of_chat(db_firestore, uid, chat["side_of"])
        elif chat.get("temporary") is True:
            project_id = None
        else:
            project_id = (entry.to_dict() or {}).get(chat_projects.FIELD) if entry.exists else payload.project_id
        return chat_projects.load_instructions(db_firestore, uid, project_id) if chat_projects.valid_id(project_id) else ""
    except Exception as exc:
        logging.warning("Agent project instructions unavailable category=%s", safe_exception(exc))
        return None


def _turn_reads(uid, payload, store, *, history=True, event=False):
    """Futures of what run_agent reads for a new message, all started at
    once. Each is taken where the route needs it, so a failing read
    still fails the request at that point. Only reads: the one write
    among them, the reaper of runs whose lease expired (recover_allowance),
    runs on any allowance read too (agent_quota.snapshot). The sweep of
    abandoned turns, which may fail a turn, waits for the checks
    (sweep_after)."""
    from app.services.agent_files import AgentFiles, public_file
    files = AgentFiles(db_firestore)
    chat_id = payload.chat_id
    bookmark = db_firestore.collection("users").document(uid).collection("bookmarks").document(payload.bookmark_id)
    jobs = {
        "turn": lambda: store.chat_and_turn(uid, chat_id, _idempotent_turn_id(chat_id, payload.client_request_id)),
        "recover": lambda: store.recover_allowance(uid),
        "bookmark": bookmark.get,
        "files": lambda: [public_file(files.get(uid, chat_id, fid)) for fid in payload.file_ids],
        "memory": lambda: _memory_snapshot(uid),
        "workspace": lambda: workspace_turn(uid) if vm_allowed(uid) else (None, []),
        # What the reviewers' output shares divide, read before the first
        # step's claim reserves from it (AnswerAudit.output_share).
        "allowance": lambda: agent_quota.remaining_allowance(db_firestore, uid),
        # Before the turn exists: messages checks that it still holds
        # (AgentRunStore.history_current). Both are used only after the
        # turn's creation found the chat live.
        # Not for a Watch's run: it reads the chat's end, which begins at the
        # new turn's position (messages ``history_chars``).
        # A first message can only run if the transaction creates its
        # empty chat. A replay returns before either result is used.
        **({"history": lambda: {"snapshots": []} if payload.new_chat else
            store.history_page(uid, chat_id, checked=True)} if history else {}),
        "catalog": lambda: [] if payload.new_chat else files.list(uid, chat_id, checked=True),
    }
    if event:
        for name in ("catalog", "workspace", "memory"):
            del jobs[name]
    reads = {name: _TURN_READS.submit(carried(job)) for name, job in jobs.items()}
    if event:
        return reads
    # Waits in its worker for the chat and its entry, both submitted before
    # it to the same first-in-first-out pool, so it never holds them up.
    reads["project"] = _TURN_READS.submit(carried(_project_instructions), uid, payload, reads)
    return reads


def _mcp_read(uid, ids):
    return _TURN_READS.submit(carried(mcp_connections.Connections(db_firestore, uid).turn_index), ids)


def sweep_after(store, uid, chat_id, recover):
    """The sweep of abandoned turns for a message that passed every check:
    after the reaper (``recover``, which ends an expired run as it should
    end) and beside the rest of the route's work."""
    def sweep():
        recover.result()
        store.sweep_abandoned_turns(uid, chat_id)
    return _TURN_READS.submit(carried(sweep))


def _read_or_none(read):
    try:
        return read.result()
    except Exception as exc:
        logging.warning("Agent allowance read ahead unavailable category=%s", safe_exception(exc))
        return None


def _first_history_page(read, replaced=None):
    """The history page read beside the turn's creation, None when that read
    failed: messages then reads it itself. ``replaced``: the failed turn the
    new one took the place of, still in a page read before."""
    try:
        page = read.result()
        kept = [snapshot for snapshot in page["snapshots"] if snapshot.id != replaced]
        return {**page, "snapshots": kept, "replaced": page.get("replaced", 0) + len(page["snapshots"]) - len(kept)}
    except Exception as exc:
        logging.warning("Agent history read ahead unavailable category=%s", safe_exception(exc))
        return None


# Reads of the account's allowance for the browser's quota frames, beside the
# run: read in between by the stream, the first step's request would wait
# three round trips for it after "started", every later step after its usage.
_ALLOWANCE_READS = ThreadPoolExecutor(max_workers=4, thread_name_prefix="agent-allowance")


def quota_frames(allowances, *, wait=False):
    """The quota frames of the reads in ``allowances`` that are done (all of
    them with ``wait``), oldest first; an unreadable allowance is left out."""
    while allowances and (wait or allowances[0].done()):
        try:
            yield {"token_budget": allowances.pop(0).result()}
        except Exception as exc:
            logging.warning("Agent allowance unavailable category=%s", safe_exception(exc))


# How long a message waits here for the answer stopped before it to be saved.
# Below what a browser gives a request without a word (agent-live.js
# UNANSWERED_MS); after it the message waits there (connect-outbox.js).
CLOSING_SECONDS = 3.0


@router.post("/agent")
@limiter.limit("30/minute")
def run_agent(request: Request, payload: AgentRequest):
    opening = payload.new_chat and not payload.recover_only
    uid = _chat_uid(request, "create_chat") if opening else _chat_uid(request)
    return start_agent_turn(uid, payload)


def _request_conflict(reason: str) -> JSONResponse:
    # A busy chat can be retried. Reusing an id for different contents cannot.
    return JSONResponse({"error": reason, "code": "request_conflict", "recoverable": False}, status_code=409)


def _recovery_fields(payload, interrupted):
    failure = {}
    if interrupted is not None:
        pending = interrupted["status"] == "pending"
        if (interrupted.get("agent_failure") or {}).get("resumable"):
            failure["resumable"] = True
        failure["recoverable"] = True
        failure["recovery_state"] = "running" if pending else "saved"
        # A temporary chat's answer has no sidebar entry, but is saved
        # with its turn all the same (_temporary): the page shows it.
        # A turn still pending is no answer yet: the page follows it.
        if not pending and (interrupted.get("bookmark_meta") or _temporary(interrupted)):
            saved = dict(interrupted)
            bookmark_meta = saved.pop("bookmark_meta", None)
            failure["saved_answer"] = {"chat_id": payload.chat_id, "turn_id": saved["id"],
                "turn": saved, "response": saved.get("consensus", ""), "bookmark_meta": bookmark_meta,
                "temporary": _temporary(saved)}
    return failure


def _preparation_error(exc, uid, payload, interrupted):
    # A refused request can go back into the composer. Once create_turn
    # succeeded, Retry must instead name that turn, even before the first byte.
    try:
        if isinstance(exc, HTTPException):
            raise exc
        if isinstance(exc, AgentProviderCooldown):
            raise HTTPException(status_code=429, detail=str(exc), headers={"Retry-After": str(exc.retry_after)}) from None
        if isinstance(exc, (AgentCapacityExceeded, AgentShuttingDown)):
            raise HTTPException(status_code=503, detail=str(exc), headers={"Retry-After": "5"}) from None
        if isinstance(exc, ValueError) and fault_of(exc) is None:
            raise HTTPException(status_code=422, detail=str(exc)) from None
        _raise_store_error(exc, operation="prepare agent turn", uid=uid)
    except HTTPException as error:
        if interrupted is not None:
            error.error_fields = {**getattr(error, "error_fields", {}), **jsonable_encoder(_recovery_fields(payload, interrupted))}
        raise


def start_agent_turn(uid, payload: AgentRequest, *, watch_run=None, errand=""):
    """A message of the account ``uid`` as POST /agent runs it: the turn on
    its own thread, the response only a tail of its frames. ``watch_run``:
    a Watch's scheduled run (agent_watches.start_run),
    with nobody following; it reads only the chat's newest messages, has the
    run's tools, and its end is noted on the Watch (agent_watches.turn_ended). ``errand``:
    an order for the workspace from the AI of a chat on the user's computer
    (connect_cloud.py), in the words this message's context says it with."""
    require_agent_access(uid)
    first_chat = payload.new_chat.model_dump() if payload.new_chat and not payload.recover_only else None
    if first_chat and (payload.file_ids or payload.google_selection or payload.replaces or payload.resume_turn_id):
        raise HTTPException(422, "The new chat couldn’t be created. Try again.")
    store = AgentRunStore(db_firestore)
    turn = None
    lease = None
    settled = False
    try:
        # Before the reads: they are to find the stopped answer as it was saved.
        if not (payload.recover_only or watch_run or agent_background.closed(
                uid, payload.chat_id, payload.client_request_id, CLOSING_SECONDS)):
            return JSONResponse({"error": "The stopped answer is still being saved. Try again in a moment.",
                                 "code": "closing", "recoverable": False}, status_code=409)
        # A new message starts all its reads at once; a request that only
        # recovers a saved answer reads its turn alone.
        event = bool(watch_run and watch_run.get("event"))
        reads = None if payload.recover_only else _turn_reads(uid, payload, store, history=watch_run is None, event=event)
        # Read before applying today's configuration: old requests remain
        # replayable after a model/price/key change without another paid call.
        chat_data, existing = (reads["turn"].result() if reads else store.chat_and_turn(
            uid, payload.chat_id, _idempotent_turn_id(payload.chat_id, payload.client_request_id)))
        if existing:
            if existing.get("execution_mode") != "agent" or not same_turn_question(existing, payload.question):
                return _request_conflict("Request identity conflicts with another turn")
            selection = {"model_id": payload.model_id, "reasoning_effort": payload.reasoning_effort}
            prior_selection = existing.get("agent_settings", {}).get("selection", {"model_id": None, "reasoning_effort": "default"})
            if existing.get("agent_settings", {}).get("file_ids", []) != payload.file_ids:
                return _request_conflict("Request identity conflicts with different files")
            previous_google = existing.get("agent_settings", {}).get("google_selection")
            if (GoogleSelection.model_validate(previous_google).model_dump() if previous_google else None) != (payload.google_selection.model_dump() if payload.google_selection else None):
                return _request_conflict("Request identity conflicts with different Google permissions")
            if existing.get("agent_settings", {}).get("google_data_consent", False) != payload.google_data_consent:
                return _request_conflict("Request identity conflicts with different Google data consent")
            if prior_selection != selection:
                return _request_conflict("Request identity conflicts with different agent settings")
            if existing.get("agent_settings", {}).get("comparison_selection") != payload.comparison_models:
                return _request_conflict("Request identity conflicts with different comparison models")
            # The turn's agent_preferences are the server's (below), not the
            # request's: no part of its identity, so an older turn or one
            # from before the account's VM access changed still recovers.
            if payload.recover_only and existing["status"] == "pending":
                # A lost producer has no live SSE/poller to close its lease.
                # Reap only expired runs; this never starts a paid step.
                store.reap_delegation(uid, payload.chat_id, existing["id"])
                existing = store.get_turn(uid, payload.chat_id, existing["id"])
            if existing["status"] == "completed":
                return _final(uid, payload, store, existing)
            if payload.recover_only and existing["status"] == "failed":
                return _final(uid, payload, store, existing)
            failed = existing["status"] == "failed"
            return JSONResponse({"error": "No answer was saved. Send a new message to try again." if failed
                else "This request is still running. You can check its saved answer after it finishes.",
                "code": "answer_unavailable" if failed else "request_running", "recoverable": not failed,
                "recovery_state": "unavailable" if failed else "running"}, status_code=409)
        if payload.recover_only:
            return JSONResponse({"error": "No saved answer is available for this request.",
                "code": "answer_unavailable", "recoverable": False}, status_code=404)
        if first_chat and chat_data:
            raise TurnStatusConflict("Chat already created")
        # A branch keeps the turn id for its files, but the run belongs to the source even after deletion.
        if payload.resume_turn_id and (
            (chat_data or {}).get("agent_turn_id") != payload.resume_turn_id
            or (store._turn_ref(uid, payload.chat_id, payload.resume_turn_id)
                .get(field_paths=["copied_from"]).to_dict() or {}).get("copied_from")
        ):
            raise TurnNotResumable
        # A new message of the account goes to the AI providers: only with its
        # consent. A Watch's run was set up from a chat that had it.
        if watch_run is None or event:
            require_ai_consent(uid)
        # Only a new turn counts: a browser following a running turn asks
        # with recover_only (above) and must not use up the send limit. A
        # Watch's runs are bounded by their schedule (agent_watches.py).
        try:
            if watch_run is None:
                api_uid_limiter.check(uid, "agent:turn", 20)
        except ApiUidRateLimitExceeded as exc:
            raise HTTPException(status_code=429, detail="Too many agent requests. Please wait.",
                                headers=exc.headers) from None
        if agent_background.shutting_down:
            raise AgentShuttingDown("The server is restarting. Please send your message again in a moment.")
        if agent_background.running(uid, payload.chat_id, payload.client_request_id):
            return JSONResponse({"error": "This request is still running.", "code": "request_running",
                                 "recoverable": True, "recovery_state": "running"}, status_code=409)
        try:
            effort = payload.reasoning_effort
            if effort == "default" and not _premium_allowed(uid):
                # Auto without Pro: Medium instead of the model's own default
                # (Sonnet's is "high", a Pro level). The request identity and
                # the saved selection keep what the browser sent.
                effort = free_default_effort(payload.model_id) or effort
            model = configured_model(resolve_agent_model(payload.model_id, effort))
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None
        # None means the preset default, which is never a premium model. The
        # operator's chat model is open to every tier ("Early access"); the same
        # model as a comparison model still needs Pro.
        chat_model = [] if model.selection_id == default_agent_model_id() else [model.selection_id]
        require_model_access(uid, [*chat_model, *(payload.comparison_models or {}).values()])
        require_reasoning_access(uid, payload.reasoning_effort)
        # A temporary chat (chat_store.create_chat) does
        # what any chat of the account does and keeps nothing beyond
        # itself: no sidebar entry
        # (_final), memory read but never written (MemorySnapshot), no
        # share; its folder and processes in the workspace go with it
        # (agent_vm.delete_chat_vm).
        temporary = chat_data.get("temporary") is True
        # What the message runs with: the one mode, with the account's
        # workspace where it has one.
        # A side question reads the chat it is asked beside as that stands
        # now. Without the workspace: that chat may be at work in it.
        beside = Beside(store, uid, chat_data["side_of"]) if chat_data.get("side_of") else None
        if beside and payload.file_ids:
            raise HTTPException(status_code=422, detail="Files can only be added in the chat itself.")
        preferences = AgentPreferences(vm="on" if not event and vm_allowed(uid) and not beside else "off")
        key = openrouter_api_key(resolve_developer_api_keys())
        if not key and not mock_llm_enabled():
            raise HTTPException(status_code=503, detail="Agent model is not configured.")
        reads["recover"].result()
        sweep = None if first_chat else sweep_after(store, uid, payload.chat_id, reads["recover"])
        bookmark = reads["bookmark"].result()
        if (chat_data.get("mcp_servers") and not (beside or watch_run or payload.google_selection
                                                  or chat_data.get("google_data")) and mcp_connections.configured()):
            reads["mcp"] = _mcp_read(uid, chat_data["mcp_servers"])
        # A temporary chat has no bookmark: its id is the page's and unused.
        if not temporary and bookmark.exists and (bookmark.to_dict() or {}).get("chat_id") != payload.chat_id:
            raise TurnStatusConflict("Bookmark belongs to another conversation")
        new_chat = not bookmark.exists
        from app.services.agent_files import AgentFiles, FileContext
        files = AgentFiles(db_firestore)
        file_meta = reads["files"].result()
        file_context = FileContext(files, uid, beside.chat_id if beside else payload.chat_id, payload.file_ids)
        if event:
            file_context = None
        elif not beside:
            file_context.preload(reads["catalog"])
        if payload.google_selection:
            from app.services.google_connections import user_allowed
            if not user_allowed(uid):
                raise HTTPException(403, "Google is not available for this account yet.")
        # Google data enters a chat through a Gmail/Calendar selection or a file
        # picked from Google Drive; once there, the chat keeps the Google rules.
        drive_files = any(meta.get("kind") == "drive_file" for meta in file_meta)
        google_data = bool(payload.google_selection or drive_files or chat_data.get("google_data")
                           or (beside and beside.google_data))
        if google_data:
            from app.services.google_connections import restricted_model
            if not payload.google_data_consent:
                raise HTTPException(422, "This chat contains Google information. Review and enable Google model-sharing consent before sending.")
            model = restricted_model(model)
        if watch_run:
            # A busy provider: the Watch comes again in a few minutes
            # (agent_watches._refused). A message of the user's begins and the
            # run's own gate ends or holds it, so its question and files stand
            # in the chat with the ways to ask again.
            # After the route is set: a chat with Google data waits only for a
            # 429 on its own zero-retention route (ProviderCooldowns.key).
            provider_cooldowns.check(model, key or "")
        if google_data:
            def mark_google(tx):
                files.guard(uid, payload.chat_id, tx)
                ref = store._chat_ref(uid, payload.chat_id)
                if not temporary and not chat_data.get("google_data"):
                    count = ref.get(transaction=tx).to_dict().get("turn_count", 0)
                    chat_text_search.remove_on_google_mark(store.db, uid, payload.chat_id, tx, count)
                # The consent covers this chat from now on (the browser offers
                # it once per chat); every request still has to carry it.
                tx.update(ref, {"google_data": True, "google_consent": True})
            store._transaction(mark_google)
            if not temporary and not chat_data.get("google_data"):
                chat_text_search.forget_chat(uid, payload.chat_id)
        if payload.google_selection:
            from app.services.google_connections import GoogleConnections, configuration
            configuration()
            connections = GoogleConnections(db_firestore)
            connections.get(uid, payload.google_selection.connection_id, "calendar_read" if payload.google_selection.calendar else None)
            if payload.google_selection.gmail and not {"gmail_read", "gmail_send"} & set(connections.get(uid, payload.google_selection.connection_id)["capabilities"]):
                raise HTTPException(403, "Authorize Gmail for the selected account first.")
        lease = agent_capacity.acquire()
        config = prompt_config.get_config()
        # Helpers run on the chat model or the default one, the same path as
        # the agent's own steps: the admin switch alone decides.
        delegation_config = config["delegation"]
        policy = AgentPolicy.for_chat(delegation_config)
        comparisons = comparison_selection(payload.comparison_models)
        # No reviewer chosen ("No cross-check" in the composer): nobody
        # checks, whatever the account's setting says.
        reviewers = payload.reviewers if comparisons else "off"
        # Read beside the others; a temporary chat reads it and writes nothing.
        memory = MemorySnapshot() if event else reads["memory"].result()
        if temporary:
            memory = dataclasses.replace(memory, temporary=True)
        # One context for the question: the turn keeps it, so the next
        # message repeats this question byte for byte (prompt cache).
        app_context = get_agent_turn_context(model, config, payload.timezone)
        if payload.dictated:
            app_context += "\n" + DICTATED_NOTE
        if quote_refs.numbered(payload.question):
            app_context += "\n" + quote_refs.NOTE
        if payload.project_page and not (event or temporary or beside):
            app_context += "\n" + chat_projects.page_note(payload.project_page)
        # The user restored the VM since the last message (restore_agent_vm):
        # this message's context says so, once.
        restored = (chat_data.get("agent_vm") or {}).get("restored") if preferences.vm == "on" else None
        if isinstance(restored, dict) and not restored.get("told"):
            app_context += "\n" + agent_vm.VM_RESTORED_NOTE
        # What the user took back of the files its answers changed, once too.
        undone = chat_data.get(agent_changes.UNDONE) if preferences.vm == "on" else None
        if undone:
            app_context += "\n" + agent_changes.news(undone)
        # The user works in the workspace's browser or just did (browser_turn),
        # and where it is logged in (agent_workspace.sign_ins).
        browser, signed_in = reads["workspace"].result() if preferences.vm == "on" else (None, [])
        if browser:
            app_context += "\n" + agent_vm.HANDED_BACK_NOTE.format(minutes=max(1, round(browser / 60)))
        if signed_in:
            from app.services import agent_workspace
            app_context += "\n" + agent_workspace.sign_ins_note(signed_in)
        if watch_run:
            from app.services import agent_watches
            app_context += "\n" + agent_watches.run_context(watch_run)
        if beside:
            app_context += "\n" + beside.note()
        if errand:
            app_context += "\n" + errand
        # What earlier answers left to the user (agent_questions.py). A run
        # that begins by itself or goes on settles nothing: nobody spoke.
        entry = (bookmark.to_dict() or {}) if bookmark.exists else {}
        asks = not (beside or temporary or watch_run or errand)
        tapped = None if payload.resume_turn_id else payload.answers
        if asks and entry.get(agent_questions.FIELD):
            told = agent_questions.note(agent_questions.spoken(entry, tapped)[2])
            if told:
                app_context += "\n" + told
        findings_to_agent = payload.findings_to_agent and reviewers != "off"
        if findings_to_agent:
            # The previous answer's open findings, saved on the chat while
            # that answer was the chat's newest (AnswerAudit._save_open).
            from app.services.agent_review_feedback import open_findings_context
            saved = chat_data.get("agent_open_findings")
            if isinstance(saved, dict) and saved.get("turn_id") and saved["turn_id"] == chat_data.get("agent_turn_id"):
                found = open_findings_context(saved, MAX_APP_CONTEXT_CHARS - len(app_context) - 1)
                if found:
                    app_context += "\n" + found
        if sweep:
            sweep.result()
        agent_settings = {**model.settings(), "policy": policy.snapshot(), "config_revision": config["revision"],
                          "delegation_config": delegation_config,
                          "file_ids": payload.file_ids,
                          "google_selection": payload.google_selection.model_dump() if payload.google_selection else None,
                          "google_data_consent": payload.google_data_consent,
                          "google_data": google_data,
                          "comparison_selection": payload.comparison_models,
                          "agent_preferences": preferences.model_dump(),
                          "reviewers": reviewers,
                          **({"findings_to_agent": True} if findings_to_agent else {}),
                          **({"dictated": True} if payload.dictated else {}),
                          **({"answers": payload.answers} if payload.answers else {}),
                          **({"temporary": True} if temporary else {}),
                          **({"side": {"chat_id": beside.chat_id, "position": beside.position}} if beside else {}),
                          **({"watch_run": watch_run} if watch_run else {}),
                          "comparison_models": {p: m.snapshot() for p, m in comparisons.items()},
                          "memory": memory.settings(),
                          "answer_mode": "merged",
                          "selection": {"model_id": payload.model_id, "reasoning_effort": payload.reasoning_effort}}
        if asks and not payload.resume_turn_id and (payload.answers or entry.get(agent_questions.FIELD)):
            agent_questions.begin(db_firestore, uid, payload.bookmark_id, payload.chat_id, payload.client_request_id, payload.answers)
            settled = True
        turn = store.create_turn(
            uid, payload.chat_id, question=payload.question, mode="Agent", deep_search=False,
            selected_models=[model.model], consensus_model=model.model,
            client_request_id=payload.client_request_id, execution_mode="agent", attachments=file_meta,
            agent_settings=agent_settings,
            app_context=app_context, sweep=False, read_back=False, replaces=payload.replaces,
            resume_turn_id=payload.resume_turn_id, first_chat=first_chat,
        )
        if first_chat:
            chat_data["mcp_servers"] = turn.pop("chat_mcp_servers")
            if chat_data["mcp_servers"]:
                reads["mcp"] = _mcp_read(uid, chat_data["mcp_servers"])
        if turn["status"] == "completed":
            lease.release()
            return _final(uid, payload, store, store.get_turn(uid, payload.chat_id, turn["id"]))
        # A Watch's failed run, asked again by the user: this message is it now.
        asked_run = turn.get("asked_watch_run")
        if asked_run:
            asked_run = {**asked_run, "request_id": payload.client_request_id, "asked": True}
        if turn.get("chat_google_data") and not google_data:
            # The chat gained Google data after the route first read it (a
            # turn in another tab imported mail before it ended): its rules
            # hold for this message too, as the turn's creation saw the chat.
            if not payload.google_data_consent:
                raise HTTPException(422, "This chat contains Google information. Review and enable Google model-sharing consent before sending.")
            from app.services.google_connections import restricted_model
            google_data, model = True, restricted_model(model)
        if isinstance(restored, dict) and not restored.get("told"):
            _vm_restore_told(store, uid, payload.chat_id)
        if undone:
            agent_changes.told(store, uid, payload.chat_id, undone)
        chat_sources = []
        # A long history is summarized in the run's first step (agent_compaction "Summaries").
        history_summary = {}
        messages = store.messages(uid, payload.chat_id, turn, model=model, config=config, sources=chat_sources,
                                  context=app_context, first_page=_first_history_page(reads["history"], turn.get("replaced")) if watch_run is None else None,
                                  history_chars=_watch_history_chars() if watch_run else None,
                                  summary=history_summary, corrected=turn.get("chat_answer_corrected"),
                                  before=beside.turns if beside else None)
        cancellation = ProviderCancellation()
        servers = {}
        if not (beside or watch_run or google_data) and chat_data.get("mcp_servers") and "mcp" in reads:
            try:
                servers = agent_mcp.enabled(reads["mcp"].result(), chat_data["mcp_servers"])
            except Exception:
                logging.warning("MCP index unavailable")
        loop = DelegationLoop(store=store, uid=uid, chat_id=payload.chat_id, turn_id=turn["id"],
                         mcp_servers=servers,
                         model=model, messages=messages, api_key=key or "", cancellation=cancellation,
                         completion_factory=AgentCompletion, policy=policy, file_context=file_context,
                         google_selection=payload.google_selection,
                         google_data_consent=payload.google_data_consent, google_data=google_data,
                         delegation_config=delegation_config, cooldowns=provider_cooldowns,
                         comparison_models=comparisons, agent_preferences=preferences, memory=memory,
                         chat_sources=chat_sources, reviewers=reviewers, temporary=temporary,
                         findings_to_agent=findings_to_agent,
                         suggest_next=payload.suggest_next,
                         open_questions={agent_questions.FIELD: agent_questions.spoken(entry, tapped)[0]} if asks else None,
                         reviewer_instructions=payload.reviewer_instructions if reviewers != "off" else None,
                         watch_run=watch_run, history_summary=history_summary or None, side=beside is not None,
                         asked_again=bool(payload.replaces or payload.resume_turn_id),
                         workspace_closed=preferences.vm == "on" and not errand and workspace_closed(chat_data, browser),
                         project_instructions=None if event else reads["project"].result(),
                         mock_answer="Agent test answer: " + payload.question if mock_llm_enabled() else None)
        if memory.writable and not watch_run:
            # The daily memory review comes a few hours after the account's
            # last message (memory_review.py); one small write beside the run.
            from app.services import memory_review
            _TURN_READS.submit(memory_review.mark_due, db_firestore, uid)
        if loop.vm_tools is not None:
            # A new account's workspace is made while it talks to the agent,
            # before a call needs it (agent_workspace.provision).
            from app.services import agent_workspace
            agent_workspace.provision(store, uid)
        # Whether "tomorrow at 9" is still ahead (agent_watch.WatchTools).
        loop.timezone = payload.timezone
        if loop.comparison is not None:
            loop.comparison.auditor.allowance = _read_or_none(reads["allowance"])
            # The reviewers count "today" in the device's zone, as the agent does.
            loop.comparison.auditor.timezone = payload.timezone
        # Every view follows the run through this buffer (POST tail, GET .../live).
        live, live_owned = agent_live.acquire(uid, payload.chat_id, payload.client_request_id)
    except Exception as exc:
        interrupted = None
        if settled and not turn:
            agent_questions.undo(db_firestore, uid, payload.bookmark_id, payload.chat_id, payload.client_request_id)
        try:
            if turn:
                store.release_unclaimed(uid, payload.chat_id, turn["id"], failure=agent_failure(exc))
                interrupted = _save_interrupted(uid, payload, store, turn["id"])
        finally:
            if lease:
                lease.release()
        if isinstance(exc, agent_questions.QuestionsChanged):
            return JSONResponse(_QUESTIONS_CHANGED, status_code=409)
        if isinstance(exc, TurnNotResumable):
            return JSONResponse({"error": "This answer has gone on already. Open the chat again to see it.",
                                 "code": "not_resumable", "recoverable": False}, status_code=409)
        if isinstance(exc, persistence_guard.PersistenceLimitError):
            # Recovering a finished answer whose bookmark does not fit.
            return JSONResponse(_bookmark_limit_failure(exc), status_code=409)
        _preparation_error(exc, uid, payload, interrupted)

    # Only then can words into this run settle something (add_agent_note).
    left_open = bool(loop.question_tools and loop.question_tools.before)
    # A Watch's run mails and messages by itself; a temporary chat has no address.
    entry = (bookmark.to_dict() or {}) if bookmark.exists else {}
    news = push.RunNews(uid, payload.bookmark_id, silent=temporary or watch_run is not None,
                        # As the list of chats calls it (bookmarks.py, _bookmark_title), or will after the first save.
                        name=entry.get("title") or entry.get("query") or derive_title(payload.question))
    # The account's other open pages: what they need to follow this run.
    signs = RunSigns(uid, payload.bookmark_id, {"chat_id": payload.chat_id, "request": payload.client_request_id,
                     "turn": _running_agent_turn([{**turn, "agent_settings": agent_settings}])}, silent=temporary or watch_run is not None)

    def pack(event_type, data):
        # One sequence per run: the SSE id line and the live replay share it,
        # so the browser can drop frames it already applied from a poll.
        seq, text = agent_live.record(live, event_type, data)
        news.frame(event_type, data)
        signs.frame(event_type, data)
        if left_open and event_type == "activity" and data.get("from_user"):
            agent_questions.heard(db_firestore, uid, payload.bookmark_id, payload.chat_id, str(data.get("id") or "").rpartition("note-")[2])
        if not temporary and watch_run is None:
            if ((event_type == "hold" and isinstance(data.get("hold"), dict))
                    or (event_type == "activity" and data.get("from_user"))
                    or (event_type == "error" and data.get("code") != "cancelled" and not data.get("saved_answer"))):
                chat_inbox.wake(uid, payload.bookmark_id, store.db)
            elif event_type == "accepted" and bookmark.exists:
                entry = bookmark.to_dict() or {}
                if entry.get(persistence_guard.SNOOZE_FIELD):
                    chat_inbox.wake(uid, payload.bookmark_id, store.db, version=entry[persistence_guard.SNOOZE_VERSION])
        return f"id: {seq}\nevent: {event_type}\ndata: {text}\n\n"

    def events():
        completion = loop.completion
        status = "failed"
        error = "The agent response could not be completed. Please try a new message."
        failure = {}
        # The allowance after a step started or settled, read beside the run
        # and sent with the next frame once read (quota_frames).
        allowances = []
        try:
            # Give the browser a durable identity while admission is still
            # waiting, so Stop/status do not depend on a paid call starting.
            yield pack("accepted", {"chat_id": payload.chat_id, "turn_id": turn["id"]})
            source = loop.run()
            closing = False
            try:
                for event in source:
                    if event and event["type"] == "handover":
                        # The answer stands and the chat is free (agent_runs.hand_over):
                        # the browser takes it like a final answer, its review follows.
                        handed = _handover_frame(uid, payload, store, event)
                        if handed:
                            yield pack("handover", handed)
                    elif event:
                        yield pack(event["type"], event)
                        if event["type"] == "started" or (event["type"] == "activity" and event.get("kind") == "usage"):
                            allowances.append(_ALLOWANCE_READS.submit(agent_quota.live_snapshot, store.db, uid))
                    for frame in quota_frames(allowances):
                        yield pack("quota", frame)
                for frame in quota_frames(allowances, wait=True):
                    yield pack("quota", frame)
            except GeneratorExit:
                closing = True
                raise
            finally:
                try:
                    source.close()
                except Exception as exc:
                    if not closing:
                        raise
                    # An account tombstone can refuse settlement during close.
                    # Preserve GeneratorExit: yielding an error frame now would
                    # violate the generator protocol and strand the producer.
                    logging.warning("Agent stream cleanup unavailable category=%s", safe_exception(exc))
            status = "succeeded"
        except GeneratorExit:
            # The producer itself closed the stream (never a client: the run
            # is not tied to a connection). No frame may follow.
            status = "cancelled"
            if not loop.claimed:
                store.release_unclaimed(uid, payload.chat_id, turn["id"], failure={
                    "code": "cancelled", "error": "Response stopped before a model call started."})
            _save_interrupted(uid, payload, store, turn["id"])
            raise
        except ProviderCancelled:
            # Stop: the loop has settled and saved (an unclaimed turn as
            # "cancelled"); tell every view still following the run (another
            # tab, a reconnecting browser).
            status = "cancelled"
            error = "This response was stopped."
            failure = {"code": "cancelled"}
            if (getattr(completion, "failure", None) or {}).get("code") == "hold_timeout":
                # A pause nobody decided (DelegationLoop._hold_wait): said so.
                error = completion.failure["error"]
                failure = {key: completion.failure[key] for key in ("code", "unattended") if key in completion.failure}
        except (AgentCapacityExceeded, TurnStatusConflict, AnalysisBudgetExceeded) as exc:
            failure = agent_failure(exc)
            error = failure.pop("error")
            logging.warning("Agent admission stopped category=%s model=%s reason=%s", safe_exception(exc), model.model, error)
        except AgentProviderCooldown as exc:
            error = str(exc)
            failure = {"code": "provider_rate_limited", "retry_after": exc.retry_after}
        except Exception as exc:
            provider_cooldowns.record(model, key or "", exc)
            failure = agent_failure(exc)
            error = failure.pop("error")
            logging.warning("Agent completion failed category=%s model=%s code=%s retry_after=%s detail=%s where=%s",
                            safe_exception(exc), model.model, failure["code"], failure.get("retry_after"),
                            provider_diagnostic(exc), safe_traceback(exc))
            # Providerfehler landen hier regulaer; gemeldet wird nur ein
            # Programmierfehler (error_context.is_unexpected_exception).
            report_server_exception(exc, where="agent.turn_stream")
        if status != "succeeded":
            for event in loop._events():
                yield pack(event["type"], event)
            interrupted = _save_interrupted(uid, payload, store, turn["id"])
            failure.update(_recovery_fields(payload, interrupted))
            if interrupted and interrupted.get("agent_review"):
                yield pack("review", {"review": interrupted["agent_review"]})
            yield pack("activity", {"version": 1, "step_id": "run", "id": "run/usage", "kind": "usage", "usage": completion.usage})
            try:
                failure["token_budget"] = agent_quota.snapshot(store.db, uid)
            except Exception as exc:
                logging.warning("Agent allowance unavailable category=%s", safe_exception(exc))
            yield pack("error", {"error": error, **failure})
            return
        try:
            chat_data, completed = _saved_turn(uid, payload, store, turn["id"])
            yield pack("final", _final(uid, payload, store, completed, chat_data=chat_data))
        except persistence_guard.PersistenceLimitError as exc:
            refused = _bookmark_limit_failure(exc)
            logging.warning("Agent bookmark refused code=%s", refused["code"])
            yield pack("error", refused)
        except Exception as exc:
            logging.warning("Agent bookmark failed category=%s", safe_exception(exc))
            yield pack("error", {"error": "The answer was saved, but it couldn’t be added to your chats. Recover the saved answer to reopen it.",
                                 "code": "bookmark_unavailable", "recoverable": True, "recovery_state": "saved"})

    def produce():
        # The whole run, on its own thread: every frame goes into the live
        # buffer, nothing waits for a reader.
        try:
            if not lease.start():
                return
            if asked_run:
                from app.services import agent_watches
                agent_watches.take_over(asked_run, turn["replaced"], db=store.db)
            if watch_run or asked_run:
                account_changes.changes.watches_changed(uid)
            for _frame in events():
                pass
        finally:
            # Capacity first: whoever sees the run end may start the next.
            lease.release()
            agent_live.finish(live)
            news.close()
            signs.close()
            if watch_run or asked_run:
                from app.services import agent_watches
                agent_watches.turn_ended(uid, payload.chat_id, turn["id"], watch_run or asked_run)
                # Only now the list says what came of it.
                account_changes.changes.watches_changed(uid)

    if not live_owned:
        # Another request of this identity made the buffer and starts the run
        # of this same turn. Never this one: its start could come first, and
        # the maker's duplicate refusal then discarded the buffer this run
        # fed. Its buffer and turn stay untouched.
        lease.release()
        return JSONResponse({"error": "This request is still running.", "code": "request_running",
                             "recoverable": True, "recovery_state": "running"}, status_code=409)

    def interrupt(reason):
        # Shutdown: end with this reason instead of a plain Stop, so the
        # saved turn says why it is incomplete.
        loop.watch_error = reason
        cancellation.cancel()

    try:
        agent_background.start(uid=uid, chat_id=payload.chat_id, request_id=payload.client_request_id,
                               turn_id=turn["id"], target=produce, cancel=cancellation.cancel, interrupt=interrupt,
                               loop=loop)
    except AgentRunDuplicate as exc:
        # Two identical requests at once: the first one runs this turn; its
        # buffer and saved state stay untouched.
        lease.release()
        agent_live.discard(live)
        return JSONResponse({"error": str(exc), "code": "request_running", "recoverable": True,
                             "recovery_state": "running"}, status_code=409)
    except Exception as exc:
        try:
            agent_live.finish(live)
            failure = ({"code": "cancelled", "error": str(exc)} if isinstance(exc, AgentRunStopped)
                       else {"code": "run_interrupted", "error": str(exc)} if isinstance(exc, AgentShuttingDown)
                       else agent_failure(exc))
            store.release_unclaimed(uid, payload.chat_id, turn["id"], failure=failure)
            interrupted = _save_interrupted(uid, payload, store, turn["id"])
        finally:
            lease.release()
        if isinstance(exc, AgentRunStopped):
            return JSONResponse({"error": str(exc), "code": "cancelled", "recoverable": False}, status_code=409)
        if isinstance(exc, AgentShuttingDown) or interrupted is not None:
            _preparation_error(exc, uid, payload, interrupted)
        raise

    if new_chat and not temporary and watch_run is None:
        # Beside the run, whose first step waits for no write. A Watch's run
        # lists its chat itself, once it knows whether it found something.
        _TURN_READS.submit(_list_started_chat, uid, payload, store, turn)
    return AgentStreamingResponse(
        agent_live.tail_sse(live, lead=SSE_PADDING), lease=lease,
        media_type="text/event-stream", headers={**SSE_HEADERS, "Cache-Control": "private, no-store, no-transform"},
    )


@router.get("/agent/chats/{chat_id}/turns/{turn_id}/agents")
@limiter.limit("120/minute")
def list_agents(request: Request, chat_id: str, turn_id: str):
    return _agent_details(request, chat_id, turn_id)


@router.get("/agent/chats/{chat_id}/turns/{turn_id}/agents/{agent_id}")
@limiter.limit("120/minute")
def agent_details(request: Request, chat_id: str, turn_id: str, agent_id: str,
                  after: int = Query(0, ge=0, le=MAX_AFTER), limit: int = Query(25, ge=1, le=50)):
    return _agent_details(request, chat_id, turn_id, agent_id=agent_id, after=after, limit=limit)


def _details_home(store, uid, chat_id, turn_id):
    """Where a copied message's helpers and work log are: in the chat it was
    first written in (chat_branches._copied), as long as that exists. None
    for a message at home in ``chat_id``. Read only where nothing was found."""
    turn = store._turn_ref(uid, chat_id, turn_id).get().to_dict() or {}
    home = turn.get("copied_from")
    return home if home and home != chat_id and store._chat_ref(uid, home).get().exists else None


def _agent_details(request, chat_id, turn_id, **kwargs):
    from fastapi.responses import JSONResponse
    uid = _chat_uid(request)
    require_agent_access(uid)
    try:
        store = AgentRunStore(db_firestore)
        # A run of this process answers for itself; a page asks every few seconds.
        live = None if kwargs else store.live_view(uid, chat_id, turn_id)
        if live is not None:
            if live["status"] in {"running", "pending"}:
                live["token_budget"] = agent_quota.live_snapshot(db_firestore, uid)
            return JSONResponse(live, headers={"Cache-Control": "private, no-store"})
        try:
            data = store.delegation_view(uid, chat_id, turn_id, **kwargs)
            home = None if kwargs or data["agents"] else _details_home(store, uid, chat_id, turn_id)
        except ChatNotFound:
            home = _details_home(store, uid, chat_id, turn_id) if kwargs else None
            if not home:
                raise
        if home:
            data = store.delegation_view(uid, home, turn_id, **kwargs)
        if not kwargs and data["status"] in {"running", "pending"}:
            # Only a run changes it: a finished message's page has it already.
            data["token_budget"] = agent_quota.snapshot(db_firestore, uid)
        return JSONResponse(data, headers={"Cache-Control": "private, no-store"})
    except Exception as exc:
        _raise_store_error(exc, operation="read agent sessions", uid=uid)


@router.get("/agent/chats/{chat_id}/turns/{turn_id}/work-log")
@limiter.limit("120/minute")
def agent_work_log(request: Request, chat_id: str, turn_id: str,
                   after: int = Query(0, ge=0, le=MAX_AFTER), limit: int = Query(100, ge=1, le=200)):
    """The turn's work log (agent_work_log.py) in order, after entry
    ``after`` (live: poll with the last ``seq``). Every turn writes one;
    only its owner reads it (the turn is looked up under the
    caller's account). Long contents come shortened (``ref``); the entry
    endpoint below returns one whole."""
    uid = _chat_uid(request)
    require_agent_access(uid)
    try:
        store = AgentRunStore(db_firestore)
        data = store.read_work_log(uid, chat_id, turn_id, after=after, limit=limit)
        home = None if data["entries"] else _details_home(store, uid, chat_id, turn_id)
        if home:
            data = store.read_work_log(uid, home, turn_id, after=after, limit=limit)
        return JSONResponse(data, headers={"Cache-Control": "private, no-store"})
    except Exception as exc:
        _raise_store_error(exc, operation="read agent work log", uid=uid)


@router.get("/agent/chats/{chat_id}/turns/{turn_id}/work-log/{seq}")
@limiter.limit("120/minute")
def agent_work_log_entry(request: Request, chat_id: str, turn_id: str, seq: int):
    uid = _chat_uid(request)
    require_agent_access(uid)
    if not 1 <= seq <= 999_999:
        raise HTTPException(status_code=404, detail="Not found")
    try:
        store = AgentRunStore(db_firestore)
        try:
            data = store.work_log_entry(uid, chat_id, turn_id, seq)
        except ChatNotFound:
            home = _details_home(store, uid, chat_id, turn_id)
            if not home:
                raise
            data = store.work_log_entry(uid, home, turn_id, seq)
        return JSONResponse(data, headers={"Cache-Control": "private, no-store"})
    except Exception as exc:
        _raise_store_error(exc, operation="read agent work log entry", uid=uid)


@router.get("/agent/chats/{chat_id}/live")
@limiter.limit("120/minute")
def agent_live_events(request: Request, chat_id: str,
                      request_id: str = Query(..., min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"),
                      after: int = Query(0, ge=0, le=MAX_AFTER)):
    """The running stream's frames after ``after``, for networks that buffer SSE.

    Process memory only (no Firestore read): ``known: false`` means this
    process holds no stream for uid + chat + request, e.g. another worker,
    a restart or an expired buffer. The buffer is keyed by the caller's uid,
    so another account can never address it.
    """
    uid = _chat_uid(request)
    require_agent_access(uid)
    if not re.fullmatch(r"[0-9a-f]{32}", chat_id):
        raise HTTPException(status_code=404, detail="Chat not found")
    return JSONResponse(agent_live.read(uid, chat_id, request_id, after),
                        headers={"Cache-Control": "private, no-store"})


def _note_stop(store, uid, chat_id, turn_id, source):
    """After the Stop went through: which control it came from (note_stop)."""
    try:
        store.note_stop(uid, chat_id, turn_id, source)
    except Exception as exc:
        logging.warning("Agent stop source not saved category=%s", safe_exception(exc))


@router.post("/agent/chats/{chat_id}/turns/{turn_id}/stop")
@limiter.limit("30/minute")
def stop_agent_run(request: Request, chat_id: str, turn_id: str):
    uid = _chat_uid(request)
    require_agent_access(uid)
    try:
        # This process runs it: cancel at once. Otherwise (or as well) the
        # saved flag stops it wherever it runs, at the watcher's next look.
        agent_background.stop(uid, chat_id, turn_id=turn_id)
        store = AgentRunStore(db_firestore)
        store.stop_delegation(uid, chat_id, turn_id)
        _note_stop(store, uid, chat_id, turn_id, "agents_sidebar")
        return JSONResponse({"status": "stopping"}, headers={"Cache-Control": "private, no-store"})
    except Exception as exc:
        _raise_store_error(exc, operation="stop agent sessions", uid=uid)


@router.post("/agent/chats/{chat_id}/turns/{turn_id}/share-result")
@limiter.limit("10/minute")
def prepare_agent_share(request: Request, chat_id: str, turn_id: str,
                        confirmed: connect_share.PlanShareRequest | None = None):
    """The pending share result of one finished Agent answer (Share under it).

    Any answer of the chat, not only its latest; ``POST /api/share`` then
    publishes it like a Consensus result. Sharing needs no Agent quota.
    ``confirmed``: the words of an answer that came from the user's own
    computer, as the page showed them.
    """
    uid = _chat_uid(request)
    if not re.fullmatch(r"[0-9a-f]{32}", chat_id) or not re.fullmatch(r"[0-9a-f]{32}", turn_id):
        raise HTTPException(status_code=404, detail="This chat no longer exists.")
    return JSONResponse(prepare_agent_share_result(uid, chat_id, turn_id, confirmed=confirmed),
                        headers={"Cache-Control": "private, no-store"})


def _vm_restore_told(store, uid, chat_id):
    """The next message carries the restore in its context: told once."""
    ref = store._chat_ref(uid, chat_id)

    def operation(tx):
        record = dict((ref.get(transaction=tx).to_dict() or {}).get("agent_vm") or {})
        if isinstance(record.get("restored"), dict):
            tx.update(ref, {"agent_vm": {**record, "restored": {**record["restored"], "told": True}}})
    try:
        store._transaction(operation)
    except Exception as exc:
        logging.warning("Agent VM restore note not marked category=%s", safe_exception(exc))


def _refuse_closed_workspace(uid):
    """403 while the server's safety rules have closed the account's
    workspace (workspace_guard.py): nothing wakes or writes its VMs then."""
    from app.services import workspace_guard
    guard = workspace_guard.status(uid)
    if guard.closed:
        raise HTTPException(status_code=403, detail=workspace_guard.user_text(guard))


@router.post("/agent/chats/{chat_id}/turns/{turn_id}/vm-restore")
@limiter.limit("10/minute")
def restore_agent_vm(request: Request, chat_id: str, turn_id: str):
    """Return the chat's VM to the checkpoint taken before this message
    (VMSession.ready; accounts with the VM, vm_allowed). Never while a response
    runs in the chat; the next message is told (VM_RESTORED_NOTE)."""
    uid = _chat_uid(request)
    require_agent_access(uid)
    if not vm_allowed(uid):
        raise HTTPException(status_code=403, detail="The workspace is not available on your account.")
    _refuse_closed_workspace(uid)
    if not re.fullmatch(r"[0-9a-f]{32}", chat_id) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", turn_id):
        raise HTTPException(status_code=404, detail="Message not found")
    store = AgentRunStore(db_firestore)
    try:
        turn = store.get_turn(uid, chat_id, turn_id)
        chat = store._chat_ref(uid, chat_id).get().to_dict() or {}
    except ChatNotFound:
        raise HTTPException(status_code=404, detail="Message not found") from None
    except Exception as exc:
        _raise_store_error(exc, operation="read agent vm restore", uid=uid)
    checkpoint = (turn.get("agent_vm") or {}).get("checkpoint")
    if not checkpoint:
        return JSONResponse({"error": "This message has no saved workspace to go back to.", "code": "no_checkpoint"},
                            status_code=409)
    lock = chat.get("agent_lock_until")
    from app.services import agent_workspace
    workspace = agent_workspace.record(db_firestore, uid)
    # Only a checkpoint of this account's workspace, recent and taken after
    # the last sign-out everywhere or chat deletion.
    if not agent_workspace.restorable(workspace, turn.get("agent_vm")):
        return JSONResponse({"error": "The workspace can no longer go back to before this message.", "code": "expired"},
                            status_code=409)
    # The workspace is the account's: no chat's message may be using it, also
    # not one whose lease ran out while its response still runs (in_use).
    if turn.get("status") == "pending" or (isinstance(lock, datetime) and lock > datetime.now(timezone.utc)) or \
            agent_workspace.in_use(store, uid):
        return JSONResponse({"error": "Wait until the response is done, then restore the workspace.", "code": "running"},
                            status_code=409)
    try:
        agent_vm.restore_workspace(uid, checkpoint)
    except agent_vm.VMUnavailable as exc:
        logging.warning("Agent VM restore unavailable category=%s", safe_exception(exc))
        return JSONResponse({"error": "The workspace could not be restored right now. Try again later.",
                             "code": "vm_unavailable"}, status_code=503)
    # Before any write that may fail: the checkpoint may lack the kit.
    agent_workspace.forget_kit(uid)
    # Any newer checkpoint holds what the user just threw away: a stuck
    # workspace heals to this one (agent_workspace.heal).
    agent_workspace.record_checkpoint(db_firestore, uid, checkpoint, turn["agent_vm"].get("checkpoint_at"))
    ref = store._chat_ref(uid, chat_id)

    def record(tx):
        current = dict((ref.get(transaction=tx).to_dict() or {}).get("agent_vm") or {})
        tx.update(ref, {"agent_vm": {**current, "restored": {"checkpoint": checkpoint, "turn_id": turn_id,
                                                             "at": datetime.now(timezone.utc).isoformat()}}})
    try:
        store._transaction(record)
        # The other chats' next messages in the workspace are told too.
        if (chat.get("agent_vm") or {}).get("workspace"):
            agent_workspace.mark_restored(store, uid)
    except Exception as exc:
        # Restored all the same; only the next message's note is missing.
        logging.warning("Agent VM restore not recorded category=%s", safe_exception(exc))
    return JSONResponse({"status": "restored", "checkpoint": checkpoint}, headers={"Cache-Control": "private, no-store"})


class AgentNoteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    text: str = Field(min_length=1, max_length=4000)
    # "Send now": the message breaks off what runs (DelegationLoop._hurry).
    now: bool = False
    # Made by the page, so that it knows the message in the run's activity
    # also when this answer never reaches it. The same id again counts once.
    note_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{12}$")
    dictated: bool = False  # as AgentRequest.dictated
    # As AgentRequest.answers. ``bookmark_id``: the chat's entry, which holds
    # what is open.
    answers: list[str] | None = Field(default=None, min_length=1, max_length=agent_questions.MOST_OPEN)
    bookmark_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_]{1,100}$")

    @field_validator("answers")
    @classmethod
    def valid_answers(cls, value):
        return question_ids(value)


_QUESTIONS_CHANGED = {"error": "This has already been answered.", "code": "questions_changed", "recoverable": False}
_NOT_RUNNING = "This response is no longer running. Send your message as a new one."


def _running_turn_id(store, uid, chat_id, request_id):
    """The turn of a response that still runs, by the browser's request
    identity, or None."""
    if not re.fullmatch(r"[0-9a-f]{32}", chat_id) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", request_id):
        raise HTTPException(status_code=404, detail="Request not found")
    turn_id = _idempotent_turn_id(chat_id, request_id)
    try:
        turn = store.get_turn(uid, chat_id, turn_id)
    except ChatNotFound:
        turn = None
    return turn_id if turn and turn.get("status") == "pending" else None


@router.post("/agent/chats/{chat_id}/requests/{request_id}/notes")
@limiter.limit("30/minute")
def add_agent_note(request: Request, chat_id: str, request_id: str, payload: AgentNoteRequest):
    """A message into the running response, by the browser's request identity
    (Enter while it runs, agent-chat.js deliver). The run takes it before its
    next step (DelegationLoop._take_notes); with ``now`` at once (_hurry)."""
    uid = _chat_uid(request)
    require_agent_access(uid)
    text = payload.text
    if not text.strip():
        raise HTTPException(status_code=422, detail="Write a message first.")
    try:
        store = AgentRunStore(db_firestore)
        turn_id = _running_turn_id(store, uid, chat_id, request_id)
        if turn_id is None:
            return JSONResponse({"error": _NOT_RUNNING, "code": "not_running"}, status_code=409)
        # With an id alone the same message is known when it comes once more.
        settles = bool(payload.answers and payload.bookmark_id and payload.note_id)
        if settles:
            agent_questions.said(db_firestore, uid, payload.bookmark_id, chat_id, payload.note_id, payload.answers)
        try:
            note = store.add_user_note(uid, chat_id, turn_id, text, now=payload.now, note_id=payload.note_id,
                                       dictated=payload.dictated)
        except Exception:
            if settles:
                agent_questions.heard(db_firestore, uid, payload.bookmark_id, chat_id, payload.note_id, taken_back=True)
            raise
        loop = agent_background.run_loop(uid, chat_id, request_id)
        if loop is not None:
            # This process runs it: the run has it at once.
            loop.receive({"user_notes": [note]})
        return JSONResponse({"status": "added", "id": note["id"]}, headers={"Cache-Control": "private, no-store"})
    except agent_questions.QuestionsChanged:
        return JSONResponse(_QUESTIONS_CHANGED, status_code=409)
    except TurnStatusConflict as exc:
        return JSONResponse({"error": str(exc), "code": "not_running"}, status_code=409)
    except HTTPException:
        raise
    except Exception as exc:
        _raise_store_error(exc, operation="add agent note", uid=uid)


@router.post("/agent/chats/{chat_id}/requests/{request_id}/notes/{note_id}/now")
@limiter.limit("30/minute")
def hurry_agent_note(request: Request, chat_id: str, request_id: str, note_id: str):
    """"Send now" on a message already sent into the running response
    (agent-chat.js hurry): the run breaks off what it does for it, unless
    it has read it already (DelegationLoop._receive_notes)."""
    uid = _chat_uid(request)
    require_agent_access(uid)
    if not re.fullmatch(r"[0-9a-f]{12}", note_id):
        raise HTTPException(status_code=404, detail="Message not found")
    try:
        store = AgentRunStore(db_firestore)
        turn_id = _running_turn_id(store, uid, chat_id, request_id)
        if turn_id is None:
            return JSONResponse({"error": _NOT_RUNNING, "code": "not_running"}, status_code=409)
        saved = store.hurry_user_note(uid, chat_id, turn_id, note_id)
        loop = agent_background.run_loop(uid, chat_id, request_id)
        if loop is not None:
            loop.receive(saved)
        return JSONResponse({"status": "now"}, headers={"Cache-Control": "private, no-store"})
    except TurnStatusConflict as exc:
        return JSONResponse({"error": str(exc), "code": "not_running"}, status_code=409)
    except KeyError:
        raise HTTPException(status_code=404, detail="Message not found")
    except HTTPException:
        raise
    except Exception as exc:
        _raise_store_error(exc, operation="hurry agent note", uid=uid)


@router.delete("/agent/chats/{chat_id}/requests/{request_id}/notes/{note_id}")
@limiter.limit("30/minute")
def withdraw_agent_note(request: Request, chat_id: str, request_id: str, note_id: str,
                        bookmark_id: str = Query(default="", pattern=r"^[A-Za-z0-9_]{0,100}$")):
    """Takes back a message sent into the running response (agent-chat.js
    withdraw): gone, or refused because the agent has it already
    (AgentSessionStore.withdraw_user_note). The user's computer answers the
    same for a chat that lives there (connect/api.mjs)."""
    uid = _chat_uid(request)
    require_agent_access(uid)
    if (not re.fullmatch(r"[0-9a-f]{12}", note_id) or not re.fullmatch(r"[0-9a-f]{32}", chat_id)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", request_id)):
        raise HTTPException(status_code=404, detail="Message not found")
    try:
        store = AgentRunStore(db_firestore)
        turn_id = _idempotent_turn_id(chat_id, request_id)
        store.get_turn(uid, chat_id, turn_id)
        saved = store.withdraw_user_note(uid, chat_id, turn_id, note_id)
        if saved is False:
            return JSONResponse({"error": "The agent already has this message.", "code": "note_read"}, status_code=409)
        loop = agent_background.run_loop(uid, chat_id, request_id)
        if loop is not None:
            loop.receive(saved)
        if bookmark_id:
            agent_questions.heard(db_firestore, uid, bookmark_id, chat_id, note_id, taken_back=True)
        return JSONResponse({"status": "withdrawn"}, headers={"Cache-Control": "private, no-store"})
    except HTTPException:
        raise
    except Exception as exc:
        _raise_store_error(exc, operation="withdraw agent note", uid=uid)


def _decide_hold(store, uid, chat_id, request_id, turn_id, hold_id, action, text="", choice=None, revision=None,
                 mcp_hash=None, dictated=False):
    """The user's decision on the run's open hold: saved on its root
    (decide_hold) and, when this process runs it, handed to the run at once
    (DelegationLoop.receive), not with its watcher's next look, which still
    reads the same. A hold whose save failed is known only to its run
    (DelegationLoop.unsaved_hold): the run takes the decision itself, so a
    pause stays decidable. Raises as decide_hold when neither knows it open."""
    loop = agent_background.run_loop(uid, chat_id, request_id)
    try:
        saved = store.decide_hold(uid, chat_id, turn_id, hold_id, action, text, choice, revision, mcp_hash, dictated)
    except NotesFull:
        raise
    except TurnStatusConflict:
        if loop is None or not loop.decide_unsaved(hold_id, action, text, choice, revision, mcp_hash, dictated):
            raise
        return
    if loop is not None:
        loop.receive(saved)


class AgentHoldDecision(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: str = Field(pattern=r"^[0-9a-f]{12}$")
    # "deny": not allowed, for the agent's own question (agent_ask.py); on
    # any other hold 422 (deniable).
    # "choose": one of the answers of the agent's choice card, by its index
    # in ``choice``; 422 elsewhere (check_answer).
    action: Literal["continue", "stop", "steer", "deny", "choose"]
    text: str = Field(default="", max_length=4000)
    dictated: bool = False  # as AgentRequest.dictated, of ``text``
    choice: Optional[int] = Field(default=None, ge=0, le=9)
    # The card's ``revision`` the user decided on (joined_halt): a reviewer's
    # halt that joined the card after it opens as the next card. An older
    # page sends none: the decision covers all.
    revision: Optional[int] = Field(default=None, ge=0, le=1_000_000)
    mcp_hash: Optional[str] = Field(default=None, max_length=64)


@router.post("/agent/chats/{chat_id}/requests/{request_id}/hold")
@limiter.limit("30/minute")
def decide_agent_hold(request: Request, chat_id: str, request_id: str, payload: AgentHoldDecision):
    """The user's decision when a reviewer paused the response (agent_audit.py
    halt, DelegationLoop.request_hold): let it go on, stop
    it, or go on with a message to the agent. The agent learns only of the
    message, as one the user wrote while it worked. On the agent's own
    question (agent_ask.py) "continue" allows its step and "deny" does not."""
    uid = _chat_uid(request)
    require_agent_access(uid)
    if not re.fullmatch(r"[0-9a-f]{32}", chat_id) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", request_id):
        raise HTTPException(status_code=404, detail="Request not found")
    text = payload.text.strip()
    if payload.action == "steer" and not text:
        raise HTTPException(status_code=422, detail="Write what the agent should do instead.")
    try:
        store = AgentRunStore(db_firestore)
        turn_id = _idempotent_turn_id(chat_id, request_id)
        try:
            turn = store.get_turn(uid, chat_id, turn_id)
        except ChatNotFound:
            turn = None
        if not turn or turn.get("status") != "pending":
            return JSONResponse({"error": "This response is no longer running.", "code": "not_running"}, status_code=409)
        try:
            _decide_hold(store, uid, chat_id, request_id, turn_id, payload.id, payload.action, text, payload.choice,
                         payload.revision, payload.mcp_hash, payload.dictated)
        except NotesFull as exc:
            # Nothing decided: the card stays for another answer.
            return JSONResponse({"error": str(exc), "code": "notes_full"}, status_code=409)
        except HoldActionRefused as exc:
            # Nothing decided. The user can still decline a tool call.
            return JSONResponse({"error": str(exc), "code": "invalid_action"}, status_code=422)
        except TurnStatusConflict as exc:
            return JSONResponse({"error": str(exc), "code": "hold_over"}, status_code=409)
        if payload.action == "stop":
            if not agent_background.stop(uid, chat_id, request_id=request_id):
                store.stop_delegation(uid, chat_id, turn_id)
            _note_stop(store, uid, chat_id, turn_id, "pause_card")
        return JSONResponse({"status": "decided"}, headers={"Cache-Control": "private, no-store"})
    except HTTPException:
        raise
    except Exception as exc:
        _raise_store_error(exc, operation="decide agent hold", uid=uid)


class AgentSecret(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: str = Field(pattern=r"^[0-9a-f]{12}$")
    value: str = Field(min_length=1, max_length=agent_secrets.VALUE_CHARS)


@router.post("/agent/chats/{chat_id}/requests/{request_id}/secret")
@limiter.limit("10/minute")
def save_agent_secret(request: Request, chat_id: str, request_id: str, payload: AgentSecret):
    """The key the agent asked for (ask_user with secret, agent_secrets.py):
    written to the account's workbench as the agent's
    user, then the card is answered. The key goes into no turn, log or
    model's context: the agent hears the file's path."""
    uid = _chat_uid(request)
    require_agent_access(uid)
    if not re.fullmatch(r"[0-9a-f]{32}", chat_id) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", request_id):
        raise HTTPException(status_code=404, detail="Request not found")
    if not payload.value.strip():
        raise HTTPException(status_code=422, detail="Paste the key first.")
    _refuse_closed_workspace(uid)
    try:
        store = AgentRunStore(db_firestore)
        turn_id = _idempotent_turn_id(chat_id, request_id)
        try:
            turn = store.get_turn(uid, chat_id, turn_id)
        except ChatNotFound:
            turn = None
        if not turn or turn.get("status") != "pending":
            return JSONResponse({"error": "This response is no longer running.", "code": "not_running"}, status_code=409)
        hold = store.open_hold(uid, chat_id, turn_id)
        if not hold:
            # Its save failed: only the run of this process knows it (_decide_hold).
            loop = agent_background.run_loop(uid, chat_id, request_id)
            hold = loop.unsaved_hold() if loop is not None else None
        name = str((hold or {}).get("secret") or "")
        if not hold or hold.get("id") != payload.id or hold.get("ask") != "secret" or not agent_secrets.NAME.fullmatch(name):
            return JSONResponse({"error": "This question is already over.", "code": "hold_over"}, status_code=409)
        vm = agent_vm.backend()
        if vm is None:
            return JSONResponse({"error": "Your workspace is not reachable right now. Try again.",
                                 "code": "vm_unavailable"}, status_code=503)
        try:
            agent_secrets.save(vm, uid, name, payload.value, ProviderCancellation(), db=db_firestore)
        except agent_vm.VMUnavailable as exc:
            logging.warning("Agent secret not saved category=%s", safe_exception(exc))
            return JSONResponse({"error": "Your workspace is not reachable right now. Try again.",
                                 "code": "vm_unavailable"}, status_code=503)
        finally:
            vm.close()
        try:
            _decide_hold(store, uid, chat_id, request_id, turn_id, payload.id, "continue")
        except TurnStatusConflict as exc:
            return JSONResponse({"error": str(exc), "code": "hold_over"}, status_code=409)
        return JSONResponse({"status": "saved", "path": agent_secrets.path(name)},
                            headers={"Cache-Control": "private, no-store"})
    except HTTPException:
        raise
    except Exception as exc:
        _raise_store_error(exc, operation="save agent secret", uid=uid)


@router.post("/agent/chats/{chat_id}/requests/{request_id}/stop")
@limiter.limit("30/minute")
def stop_agent_request(request: Request, chat_id: str, request_id: str):
    """Stop a message by the browser's request identity (the Stop button).

    A run does not end when its connection does, so Stop is explicit. It
    works before the browser knows the turn id, and a Stop that overtakes
    its own POST keeps that request from starting.
    """
    uid = _chat_uid(request)
    require_agent_access(uid)
    if not re.fullmatch(r"[0-9a-f]{32}", chat_id) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}", request_id):
        raise HTTPException(status_code=404, detail="Request not found")
    turn_id = _idempotent_turn_id(chat_id, request_id)
    if agent_background.stop(uid, chat_id, request_id=request_id):
        _note_stop(AgentRunStore(db_firestore), uid, chat_id, turn_id, "stop_button")
        return JSONResponse({"status": "stopping"}, headers={"Cache-Control": "private, no-store"})
    try:
        store = AgentRunStore(db_firestore)
        try:
            turn = store.get_turn(uid, chat_id, turn_id)
        except ChatNotFound:
            turn = None
        if turn and turn.get("status") == "pending":
            store.stop_delegation(uid, chat_id, turn_id)
            _note_stop(store, uid, chat_id, turn_id, "stop_button")
        return JSONResponse({"status": "stopping" if turn and turn.get("status") == "pending" else "not_running"},
                            headers={"Cache-Control": "private, no-store"})
    except Exception as exc:
        _raise_store_error(exc, operation="stop agent request", uid=uid)
