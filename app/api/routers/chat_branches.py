"""A chat of its own from an earlier answer, and the side chat beside a chat
(app/services/chat_branches.py)."""
from types import SimpleNamespace
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.api.routers.agent import _save_bookmark, require_agent_access
from app.api.routers.chat_history import _chat_uid, _raise_store_error
from app.core.rate_limit import limiter
from app.core.security import db_firestore
from app.services import chat_branches, chat_projects, chat_text_search, persistence_guard
from app.services.agent_runs import AgentRunStore

router = APIRouter()


class BranchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    # The answer the new chat goes on from; the newest finished one without it.
    turn_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")
    # The chat's sidebar entry: the branch joins its project.
    bookmark_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_]{1,100}$")


class SideRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    # Another side chat in place of the one there is.
    fresh: bool = False


def _account(request, operation):
    uid = _chat_uid(request, operation)
    require_agent_access(uid)
    return uid, AgentRunStore(db_firestore)


def _project_of(uid, chat_id, bookmark_id):
    if not bookmark_id:
        return None
    entry = (db_firestore.collection("users").document(uid).collection("bookmarks").document(bookmark_id)
             .get().to_dict() or {})
    project = entry.get(chat_projects.FIELD)
    return project if entry.get("chat_id") == chat_id and chat_projects.valid_id(project) else None


@router.post("/agent/chats/{chat_id}/branch", status_code=201)
@limiter.limit("10/minute")
def branch_chat(request: Request, chat_id: str, payload: BranchRequest):
    """A new chat with this one's messages up to an answer. For a side chat:
    the side chat kept, with what it knew of the chat it was opened beside."""
    uid, store = _account(request, "branch_chat")
    try:
        chat, turn_id = chat_branches.branch(store, uid, chat_id, payload.turn_id)
        target = SimpleNamespace(chat_id=chat["id"], bookmark_id=f"b_agent_{uuid4().hex}",
                                 project_id=_project_of(uid, chat_id, payload.bookmark_id))
        try:
            # "generated": the name stands; the chat gets no other one from its question.
            bookmark = _save_bookmark(uid, target, store, store.get_turn(uid, chat["id"], turn_id),
                                      # Its copied messages are searched once it is opened.
                                      extra={chat_text_search.INDEXED_FIELD: 0,
                                             **({"title_source": "generated"} if chat["title"] else {})})
        except Exception:
            # Without its entry nobody could open or delete it.
            store.delete_chat(uid, chat["id"])
            raise
        return {"status": "success", "chat_id": chat["id"], "bookmark_meta": bookmark}
    except persistence_guard.PersistenceLimitError as exc:
        raise HTTPException(status_code=409, detail={
            "error": "Your saved chats are full. Delete an old chat, then try again.", "error_code": exc.code}) from None
    except Exception as exc:
        _raise_store_error(exc, operation="branch chat", uid=uid)


@router.get("/agent/chats/{chat_id}/side")
@limiter.limit("60/minute")
def read_side_chat(request: Request, chat_id: str):
    uid, store = _account(request, "side_chat")
    try:
        return {"status": "success", "side": chat_branches.side_view(store, uid, chat_id)}
    except Exception as exc:
        _raise_store_error(exc, operation="read side chat", uid=uid)


@router.post("/agent/chats/{chat_id}/side", status_code=201)
@limiter.limit("20/minute")
def open_side_chat(request: Request, chat_id: str, payload: SideRequest, tasks: BackgroundTasks):
    uid, store = _account(request, "side_chat")
    try:
        side, replaced = chat_branches.open_side(store, uid, chat_id, fresh=payload.fresh)
        if replaced:
            tasks.add_task(store.run_chat_deletion, uid, replaced)
        return {"status": "success", "chat_id": side}
    except Exception as exc:
        _raise_store_error(exc, operation="open side chat", uid=uid)
