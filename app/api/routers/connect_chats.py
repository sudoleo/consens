"""The user's chats at consens, as a computer asks for them
(services/connect_chats.py). Beside the line, as the memory: see
connect_memory.py for who is heard and whose they are.
"""
from __future__ import annotations

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field
from starlette.responses import JSONResponse

from app.api.routers import connect
from app.core.rate_limit import limiter
from app.services.chat_store import ChatStore
from app.services.connect_chats import MOST_CHATS, connect_chats
from app.services.connect_relay import HEADERS

router = APIRouter()


class ChatsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    # The message it belongs to (client_request_id).
    run: str = Field(min_length=1, max_length=200)
    # With it that chat is read, its message number ``message`` or the last ones.
    chat_id: str = Field(default="", max_length=120)
    message: int | None = Field(default=None, ge=1, le=10_000)
    words: str = Field(default="", max_length=1000)
    since: str = Field(default="", max_length=40)
    until: str = Field(default="", max_length=40)
    most: int = Field(default=20, ge=1, le=MOST_CHATS)


@router.post("/connect/chats")
@limiter.limit("120/minute")
def earlier_chats(request: Request, body: ChatsRequest):
    uid, device_id = connect.open_computer(request, "connect_chats", 60)
    store = ChatStore(connect.db_firestore)
    said = (connect_chats.read(uid, device_id, body.run, body.chat_id, body.message, store=store) if body.chat_id
            else connect_chats.search(uid, device_id, body.run, body.words, body.since, body.until, body.most, store=store))
    return JSONResponse(said, headers=HEADERS)
