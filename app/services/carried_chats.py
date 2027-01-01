"""A conversation that goes on here and began somewhere else: on the user's own
computer (docs/connect.md "Ein Gespräch wechselt die Seite"; the way there is
connect/carried.mjs). The page hands over what was said, on the user's Send.

A new chat starts with these messages, as a branch does (chat_branches.py).
Going back to the chat they were carried from adds only what is new, and only
while nothing has happened there since. Carried is what was said, with the
name of the model that said it: no steps, no reviews, nothing that acts. The
model reads it as the past of the chat (AgentRunStore.messages).

An answer that came from there stays one of the user's own computer: what makes
answers public asks for that (share_snapshots.origin_of).

The turns keep their ids, so a message sent twice, or files that follow, find
the same ones. Everything fits one commit: a request holds at most 1 MB.
"""
from __future__ import annotations

import hashlib
from datetime import datetime, timezone

from firebase_admin import firestore

from app.services import persistence_guard
from app.services.chat_store import (
    CHAT_STATUS_ACTIVE, MAX_TURNS_PER_CHAT, TURN_SCHEMA_VERSION, ChatNotFound, ChatQuotaExceeded, TurnStatusConflict,
    latest_question_preview, normalize_attachment_meta, normalize_title, normalize_turn_sources,
)
from app.services.share_snapshots import ORIGIN_PLAN

MOST_TURNS = 100
# Of one answer (connect/carried.mjs FILES).
MOST_FILES = 10


def _id_of(uid, request):
    """The same request names the same chat, also when its answer was lost."""
    return hashlib.sha256(f"carried\0{uid}\0{request}".encode()).hexdigest()[:32]


def _moment(value, otherwise, *, ceiling=None):
    try:
        found = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (AttributeError, ValueError):
        return otherwise
    return min(found, ceiling or otherwise) if found.tzinfo else otherwise


def _document(turn, position, now, *, temporary):
    created = _moment(turn.get("created_at"), now)
    ended = max(created, _moment(turn.get("completed_at"), created, ceiling=now))
    model = " ".join(str(turn.get("model_id") or "").split())
    attachments = normalize_attachment_meta(turn.get("attachments"))
    return {
        "schema_version": TURN_SCHEMA_VERSION, "position": position, "status": turn["status"], "question": turn["question"],
        "mode": "Agent", "execution_mode": "agent", "deep_search": False, "selected_models": [model] if model else [],
        "consensus_model": model, "created_at": created, "updated_at": ended,
        "completed_at" if turn["status"] == "completed" else "failed_at": ended,
        "assistant_response": turn["answer"], "sources": normalize_turn_sources(turn.get("sources")), "agent_activity": [],
        "agent_settings": {"model_id": model, "label": " ".join(str(turn.get("label") or "").split()), "reasoning_effort": "default",
                           **({"answered_model": turn["answered_model"]} if (not model or model.startswith("plan:claude:")) and turn.get("answered_model") else {}),
                           "file_ids": [item["id"] for item in attachments if item.get("id")],
                           **({"temporary": True} if temporary else {})},
        # Its files may still come, until something is asked after it.
        "brought": True,
        # Also for a consens model's that comes back from there: these words
        # come from the user's browser and not from a run of this app.
        "answer_origin": ORIGIN_PLAN,
        **({"place_names": turn["place_names"]} if turn.get("place_names") else {}),
        **({"made_images": turn["made_images"]} if turn.get("made_images") else {}),
        **({"attachments": attachments} if attachments else {}),
    }


def carry(store, uid, *, request, turns, origin, title="", temporary=False, chat_id=None, after=None, mcp_servers=()):
    """Returns ``(chat id, newest turn's id)``. ``chat_id``: the chat the
    conversation goes back to, whose newest turn the page knows as ``after``;
    TurnStatusConflict where that is no longer so."""
    target = chat_id or _id_of(uid, request)
    ref, newest = store._chat_ref(uid, target), turns[-1]["id"]
    if not chat_id and not ref.get().exists:
        store.create_chat(uid, title=normalize_title(title), execution_mode="agent", temporary=temporary,
                          mcp_servers=mcp_servers, chat_id=target)

    def operation(tx):
        persistence_guard.ensure_account_write_allowed(uid=uid, db=store.db, transaction=tx)
        data = ref.get(transaction=tx).to_dict() or {}
        if data.get("status") != CHAT_STATUS_ACTIVE or data.get("execution_mode") != "agent":
            raise ChatNotFound("Chat not found")
        if data.get("agent_turn_id") == newest:
            return
        now, lock = datetime.now(timezone.utc), data.get("agent_lock_until")
        if (data.get("agent_turn_id") or None) != after or (chat_id and (data.get("temporary") or data.get("side_of"))) \
                or (isinstance(lock, datetime) and lock > now):
            raise TurnStatusConflict("This chat has gone on meanwhile")
        count = int(data.get("turn_count") or 0)
        if count + len(turns) > MAX_TURNS_PER_CHAT:
            raise ChatQuotaExceeded(f"At most {MAX_TURNS_PER_CHAT} turns per chat", error_code="turn_limit_reached")
        for index, turn in enumerate(turns):
            document = _document(turn, count + index + 1, now, temporary=data.get("temporary") is True)
            if turn["id"] == newest:
                # Where it went on: the page says so there, with the way back.
                # `more`: not all of it fitted, the beginning stands only there.
                document["carried"] = {"chat": origin["chat"], "entry": origin["entry"], **({"more": True} if origin.get("more") else {})}
            tx.set(store._turn_ref(uid, target, turn["id"]), document)
        tx.update(ref, {"turn_count": count + len(turns), "agent_turn_id": newest, "updated_at": firestore.SERVER_TIMESTAMP,
                        "latest_question": latest_question_preview(turns[-1]["question"])})
    store._transaction(operation)
    return target, newest


def takes(store, uid, chat_id, turn_id, file_id, *, answer):
    """Whether this file of a carried turn may still come. ``answer``: it came
    out of the answer; else the question names it."""
    chat = store._chat_ref(uid, chat_id).get().to_dict() or {}
    turn = store._turn_ref(uid, chat_id, turn_id).get().to_dict() or {}
    newest = store._turn_ref(uid, chat_id, chat.get("agent_turn_id") or turn_id).get().to_dict() or {}
    if turn.get("brought") is not True or newest.get("brought") is not True:
        return False
    return answer or any(item.get("id") == file_id for item in turn.get("attachments") or [])
