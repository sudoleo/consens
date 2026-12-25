"""The files an answer changed in the workspace (agent_changes.py): the lines
of one, and taking them back or bringing them back again. The page asks the
same of a program on the user's computer (docs/connect.md), in the same words."""
from __future__ import annotations

import re

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.api.routers.agent import _details_home, _refuse_closed_workspace, require_agent_access, vm_allowed
from app.api.routers.chat_history import _chat_uid, _raise_store_error
from app.core.rate_limit import limiter
from app.core.security import db_firestore
from app.services import agent_changes
from app.services.agent_runs import AgentRunStore

router = APIRouter()
PRIVATE = {"Cache-Control": "private, no-store"}


class UndoRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    back: bool
    paths: list[str] | None = Field(default=None, min_length=1, max_length=agent_changes.LISTED)


def _checked(chat_id, turn_id):
    if not re.fullmatch(r"[0-9a-f]{32}", chat_id) or not re.fullmatch(r"[0-9a-f]{32}", turn_id):
        raise HTTPException(status_code=404, detail="Message not found")


@router.get("/agent/chats/{chat_id}/turns/{turn_id}/changes/{index}")
@limiter.limit("120/minute")
def changed_lines(request: Request, chat_id: str, turn_id: str, index: int):
    """From the server's own store: the VM may sleep."""
    uid = _chat_uid(request)
    require_agent_access(uid)
    _checked(chat_id, turn_id)
    try:
        store = AgentRunStore(db_firestore)
        turn = store.get_turn(uid, chat_id, turn_id)
        files = (turn.get("changes") or {}).get("files") or []
        found = None
        if 0 <= index < len(files) and files[index].get("lines"):
            home = _details_home(store, uid, chat_id, turn_id) or chat_id
            found = agent_changes.read_lines(uid, home, turn_id, index)
    except Exception as exc:
        _raise_store_error(exc, operation="read agent changes", uid=uid)
    if found is None:
        return JSONResponse({"error": "These lines are not available.", "code": "changes_gone"}, status_code=404,
                            headers=PRIVATE)
    return JSONResponse({"path": files[index]["path"], "kind": files[index]["kind"], **found}, headers=PRIVATE)


@router.post("/agent/chats/{chat_id}/turns/{turn_id}/undo")
@limiter.limit("30/minute")
def undo_changes(request: Request, chat_id: str, turn_id: str, payload: UndoRequest):
    uid = _chat_uid(request)
    require_agent_access(uid)
    if not vm_allowed(uid):
        raise HTTPException(status_code=403, detail="The workspace is not available on your account.")
    _refuse_closed_workspace(uid)
    _checked(chat_id, turn_id)
    try:
        files = agent_changes.take_back(AgentRunStore(db_firestore), uid, chat_id, turn_id, back=payload.back,
                                        paths=payload.paths)
    except agent_changes.Refused as exc:
        return JSONResponse({"error": "The files could not be changed.", "code": exc.code, **exc.data},
                            status_code=exc.status, headers=PRIVATE)
    except Exception as exc:
        _raise_store_error(exc, operation="take back agent changes", uid=uid)
    return JSONResponse({"files": files}, headers=PRIVATE)
