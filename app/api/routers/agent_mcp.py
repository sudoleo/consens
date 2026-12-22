"""Remote MCP connections belong to the signed-in user, never to an agent tool."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from threading import BoundedSemaphore
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.api.routers.agent import require_agent_access
from app.api.routers.chat_history import _chat_uid
from app.core.rate_limit import limiter
from app.core.security import db_firestore
from app.services.mcp_client import BUSY, CAPACITY, MCPError
from app.services.mcp_connections import Connections, OFF, Selection, ServerId, configured, public

router = APIRouter(prefix="/agent/mcp")
_workers = ThreadPoolExecutor(max_workers=CAPACITY, thread_name_prefix="mcp-api")
_slots = BoundedSemaphore(CAPACITY)


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Add(Strict):
    name: str = Field(min_length=1, max_length=48)
    address: str = Field(min_length=1, max_length=2048)
    key: str = Field(default="", max_length=4096, repr=False)
    header: str = Field(default="", max_length=64)


class Default(Strict):
    default: bool


class Right(Strict):
    tool: str = Field(min_length=1, max_length=128)
    right: Literal["allow", "ask", "off"]
    digest: str = Field(pattern=r"^[0-9a-f]{64}$")


class Select(Strict):
    ids: Selection


def invoke(request, action, *, manage=False):
    uid = _chat_uid(request)
    if not manage:
        require_agent_access(uid)
    try:
        if not configured():
            raise MCPError(OFF)
        result = action(Connections(db_firestore, uid))
        return JSONResponse(result, headers={"Cache-Control": "private, no-store"})
    except MCPError as exc:
        raise HTTPException(422, str(exc)) from None
    except Exception:
        raise HTTPException(503, OFF) from None


async def remote(request, action):
    # Keep slow servers out of FastAPI's shared worker pool. No queue, and
    # even if the request is cancelled the worker owns its slot until done.
    if not _slots.acquire(blocking=False):
        raise HTTPException(429, BUSY)
    try:
        work = _workers.submit(copy_context().run, invoke, request, action)
    except Exception:
        _slots.release()
        raise
    work.add_done_callback(lambda _: _slots.release())
    return await asyncio.wrap_future(work)


@router.get("")
@limiter.limit("60/minute")
def servers(request: Request, chat: ServerId | None = None):
    def load(store):
        index = store.index()
        # Removal invalidates the ID everywhere without a sweep through all
        # past chats. A stale ID must not prevent saving the next choice.
        selected = [key for key in store.chat(chat) if key in index] if chat else None
        return {"servers": list(index.values()), "selected": selected}
    return invoke(request, load, manage=True)


@router.post("")
@limiter.limit("10/minute")
async def add(request: Request, payload: Add):
    return await remote(request, lambda store: public(store.add(**payload.model_dump())))


@router.get("/{identifier}")
@limiter.limit("60/minute")
def details(request: Request, identifier: ServerId):
    return invoke(request, lambda store: public(store.get(identifier)), manage=True)


@router.post("/{identifier}/test")
@limiter.limit("10/minute")
async def refresh(request: Request, identifier: ServerId):
    def test(store):
        server = store.get(identifier)
        return public(store.refresh(server, store.session(server)))
    return await remote(request, test)


@router.patch("/{identifier}")
@limiter.limit("90/minute")
def change(request: Request, identifier: ServerId, payload: Default | Right):
    return invoke(request, lambda store: public(store.change(identifier, **payload.model_dump())))


@router.delete("/{identifier}")
@limiter.limit("20/minute")
def remove(request: Request, identifier: ServerId):
    return invoke(request, lambda store: store.remove(identifier) or {"removed": True}, manage=True)


@router.put("/chats/{chat}")
@limiter.limit("60/minute")
def select(request: Request, chat: ServerId, payload: Select):
    return invoke(request, lambda store: store.select(chat, payload.ids) or {"selected": payload.ids})
