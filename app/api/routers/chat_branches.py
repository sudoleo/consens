"""A chat of its own from an earlier answer, the side chat beside a chat
(app/services/chat_branches.py), and a conversation from the user's own
computer that goes on here (app/services/carried_chats.py)."""
from types import SimpleNamespace
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.api.routers.agent import _save_bookmark, require_agent_access
from app.api.routers.chat_history import _chat_uid, _raise_store_error
from app.core.rate_limit import limiter
from app.core.security import db_firestore, require_ai_consent
from app.services import carried_chats, chat_branches, chat_projects, chat_text_search, mcp_connections, persistence_guard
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
    replaces: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")


ID = r"^[0-9a-f]{32}$"


class CarriedOrigin(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    # The page's ids of the chat and of its entry in the list.
    chat: str = Field(pattern=r"^[A-Za-z0-9_]{1,100}$")
    entry: str = Field(pattern=r"^[A-Za-z0-9_]{1,100}$")
    more: bool = False


class CarriedAttachment(BaseModel):
    model_config = ConfigDict(extra="ignore", strict=True)
    id: str = Field(pattern=ID)
    name: str = Field(min_length=1, max_length=200)
    mime: str = Field(default="", max_length=100)
    size: int = Field(default=0, ge=0)


Named = Annotated[str, Field(min_length=1, max_length=300)]


class PlaceNames(BaseModel):
    """What names the computer in this answer, as far as its words do (plan-share.js names)."""
    model_config = ConfigDict(extra="forbid", strict=True)
    # Whether it was written in a chat that works in the user's folders.
    reaches: bool = True
    folder: str = Field(default="", max_length=300)
    devices: list[Named] = Field(default_factory=list, max_length=20)
    users: list[Named] = Field(default_factory=list, max_length=20)
    roots: list[Named] = Field(default_factory=list, max_length=20)
    files: list[Named] = Field(default_factory=list, max_length=200)


class CarriedTurn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: str = Field(pattern=ID)
    question: str = Field(min_length=1, max_length=200_000, pattern=r"\S")
    answer: str = Field(default="", max_length=200_000)
    status: Literal["completed", "failed"]
    label: str = Field(default="", max_length=80)
    model_id: str = Field(default="", max_length=160)
    answered_model: str = Field(default="", max_length=80)
    created_at: str = Field(default="", max_length=40)
    completed_at: str = Field(default="", max_length=40)
    attachments: list[CarriedAttachment] = Field(default_factory=list, max_length=carried_chats.MOST_FILES)
    sources: list[dict] = Field(default_factory=list, max_length=50)
    made_images: int = Field(default=0, ge=0, lt=100)
    place_names: PlaceNames | None = None


class CarryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, populate_by_name=True)
    request: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
    title: str = Field(default="", max_length=400)
    temporary: bool = False
    origin: CarriedOrigin = Field(alias="from")
    turns: list[CarriedTurn] = Field(min_length=1, max_length=carried_chats.MOST_TURNS)
    # Back in the chat it was carried from, and its newest turn as the page knows it.
    chat: str | None = Field(default=None, pattern=ID)
    after: str | None = Field(default=None, pattern=ID)
    bookmark_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_]{1,100}$")
    mcp_servers: mcp_connections.Selection | None = None
    # Where the chat it came from stands: a new entry joins it.
    project_id: str | None = Field(default=None, pattern=r"^p_[A-Za-z0-9]{12}$")

    @model_validator(mode="after")
    def whole(self):
        if (self.chat is None) != (self.after is None) or len({turn.id for turn in self.turns}) != len(self.turns):
            raise ValueError("Invalid conversation")
        return self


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


@router.post("/agent/chats/carried", status_code=201)
@limiter.limit("20/minute")
def carry_chat(request: Request, payload: CarryRequest):
    """The conversation goes on here (carried_chats.py). Its entry in the list
    comes with it, or with the first answer where the page names none."""
    uid, store = _account(request, "carry_chat")
    require_ai_consent(uid)
    try:
        chat_id, turn_id = carried_chats.carry(
            store, uid, request=payload.request, title=payload.title[:120], temporary=payload.temporary,
            turns=[turn.model_dump() for turn in payload.turns], origin=payload.origin.model_dump(),
            chat_id=payload.chat, after=payload.after, mcp_servers=payload.mcp_servers)
        bookmark = None
        if payload.bookmark_id and not payload.temporary:
            bookmark = _save_bookmark(uid, SimpleNamespace(chat_id=chat_id, bookmark_id=payload.bookmark_id,
                                                           project_id=payload.project_id), store,
                                      store.get_turn(uid, chat_id, turn_id),
                                      extra={chat_text_search.INDEXED_FIELD: 0,
                                             **({"title_source": "generated"} if payload.title and not payload.chat else {})})
        return {"status": "success", "chat_id": chat_id, "temporary": payload.temporary, "bookmark_meta": bookmark}
    except Exception as exc:
        _raise_store_error(exc, operation="carry chat", uid=uid)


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
        side, replaced, created = chat_branches.open_side(store, uid, chat_id, fresh=payload.fresh, replaces=payload.replaces)
        if replaced:
            tasks.add_task(store.run_chat_deletion, uid, replaced)
        return {"status": "success", "chat_id": side, "created": created}
    except Exception as exc:
        _raise_store_error(exc, operation="open side chat", uid=uid)
