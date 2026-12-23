"""Remote MCP connections belong to the signed-in user, never to an agent tool."""
import asyncio
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from contextvars import copy_context
from threading import BoundedSemaphore, Lock
from typing import Literal
from urllib.parse import urlencode

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field

from app.api.routers.agent import require_agent_access
from app.api.routers.chat_history import _chat_uid
from app.core import i18n, oauth_callback
from app.core.i18n_middleware import request_language
from app.core.rate_limit import limiter
from app.core.security import db_firestore
from app.core.site import SITE_URL
from app.services import mcp_oauth
from app.services.mcp_client import BUSY, CAPACITY, MCPError
from app.services.mcp_connections import (COOKIE, LATE, OFF, STATE_SECONDS, Connections, Selection, ServerId,
                                          attempt_in, configured, cookie_name, opened_by, public)

router = APIRouter(prefix="/agent/mcp")
COOKIE_PATH = "/agent/mcp/oauth"
# The iPhone app's sign-in sheet (ios/Consens/WebSignIn.swift) ends at this
# scheme. Nothing registers it: outside that sheet it opens no app.
APP_SCHEME = "consens-sign-in"
_workers = ThreadPoolExecutor(max_workers=CAPACITY, thread_name_prefix="mcp-api")
_slots = BoundedSemaphore(CAPACITY)
# Of these one account holds at most so many: its own server may be slow.
SHARE = CAPACITY // 2
_held = Counter()
_held_lock = Lock()


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Add(Strict):
    # Empty: named after the host.
    name: str = Field(default="", max_length=48)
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


class SignIn(Strict):
    id: ServerId | None = None
    name: str = Field(default="", max_length=48)
    address: str = Field(default="", max_length=2048)
    mode: Literal["window", "page", "app"] = "window"


class Finish(Strict):
    state: str = Field(pattern=r"^[A-Za-z0-9_.-]{20,200}$", repr=False)
    code: str | None = Field(default=None, max_length=8192, repr=False)
    iss: str | None = Field(default=None, max_length=2048)
    error: str | None = Field(default=None, max_length=200)


def invoke(request, action, *, manage=False, uid=None):
    uid = uid or _chat_uid(request)
    if not manage:
        require_agent_access(uid)
    try:
        if not configured():
            raise MCPError(OFF)
        result = action(Connections(db_firestore, uid))
        return JSONResponse(result, headers={"Cache-Control": "private, no-store"})
    except HTTPException:
        raise
    except MCPError as exc:
        raise HTTPException(422, str(exc)) from None
    except Exception:
        raise HTTPException(503, OFF) from None


@contextmanager
def share(uid):
    with _held_lock:
        if _held[uid] >= SHARE:
            raise HTTPException(429, BUSY)
        _held[uid] += 1
    try:
        yield
    finally:
        with _held_lock:
            _held[uid] -= 1
            if not _held[uid]:
                del _held[uid]


async def remote(request, action, **options):
    # Keep slow servers out of FastAPI's shared worker pool. No queue, and
    # even if the request is cancelled the worker owns its slot until done.
    def within_share(store):
        with share(store.uid):
            return action(store)

    if not _slots.acquire(blocking=False):
        raise HTTPException(429, BUSY)
    try:
        work = _workers.submit(copy_context().run, lambda: invoke(request, within_share, **options))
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
    def connect(store):
        added = store.add(**payload.model_dump())
        return added if "needs" in added else public(added)
    return await remote(request, connect)


@router.get("/oauth/client.json")
def client(request: Request):
    """Who consens is, for the sign-in services that read it from our client ID."""
    return JSONResponse(mcp_oauth.client_metadata(), headers={"Cache-Control": "public, max-age=3600"})


@router.post("/oauth/start")
@limiter.limit("10/minute")
async def start_sign_in(request: Request, payload: SignIn):
    cookie = {}

    def begin(store):
        data, cookie["key"], cookie["value"] = store.sign_in(**payload.model_dump())
        return data
    response = await remote(request, begin)
    response.set_cookie(**cookie, max_age=STATE_SECONDS, httponly=True, secure=SITE_URL.startswith("https:"),
                        samesite="lax", path=COOKIE_PATH)
    return response


@router.delete("/oauth")
@limiter.limit("20/minute")
def drop_sign_ins(request: Request):
    """Whoever signs out leaves no open sign-in behind: the next person here
    would finish it for the old account. The cookies are the proof, since
    nobody is signed in any more."""
    response = JSONResponse({"dropped": True}, headers={"Cache-Control": "private, no-store"})
    for name, value in [(n, v) for n, v in request.cookies.items() if n.startswith(COOKIE)][:20]:
        try:
            uid, key, _ = attempt_in(value)
            Connections(db_firestore, uid).drop_attempt(key)
        except MCPError:
            pass  # Too old to be redeemed, or not ours.
        except Exception:
            raise HTTPException(503, OFF) from None
        response.delete_cookie(name, path=COOKIE_PATH)
    return response


@router.get("/oauth/callback")
def callback(request: Request):
    """Where the sign-in service sends the person back."""
    query = request.query_params
    if query.get("state", "").startswith("app."):
        # The app started this in its own web view, which holds the cookie.
        # Its sheet hands it the answer; only there can it be redeemed.
        fields = {key: query[key] for key in ("state", "code", "iss", "error") if key in query}
        return RedirectResponse(f"{APP_SCHEME}://callback?{urlencode(fields)}", 302, headers={"Cache-Control": "no-store"})
    return oauth_callback.finishing_page(request, finish=COOKIE_PATH + "/finish")


@router.post("/oauth/finish")
@limiter.limit("20/minute")
async def finish_sign_in(request: Request, payload: Finish):
    """Redeem the answer. The cookie names the account and proves the browser
    that asked; a request that is signed in as well must be the same account."""
    name = cookie_name(payload.state)
    signed_in = ""
    if request.headers.get("authorization"):
        # May ask the database about the account.
        signed_in = await run_in_threadpool(_chat_uid, request)
    try:
        if not configured():
            raise MCPError(OFF)
        uid, browser = opened_by(payload.state, request.cookies.get(name, ""))
        if signed_in and signed_in != uid:
            raise MCPError(LATE)

        def finish(store):
            done = store.finish(payload.state, browser, code=payload.code, iss=payload.iss, error=payload.error)
            return {"id": done["server"]["id"], "mode": done["mode"]}
        response = await remote(request, finish, uid=uid)
    except (MCPError, HTTPException) as exc:
        detail, status = (exc.detail, exc.status_code) if isinstance(exc, HTTPException) else (str(exc), 422)
        # The finishing page has no dictionary of its own.
        response = JSONResponse({"detail": detail if signed_in else i18n.t(detail, request_language(request))}, status,
                                headers={"Cache-Control": "private, no-store"})
        if status == 429:
            # Nothing was tried yet: the same answer may still be redeemed.
            return response
    response.delete_cookie(name, path=COOKIE_PATH)
    return response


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
async def remove(request: Request, identifier: ServerId):
    return await remote(request, lambda store: {"removed": True, "revoked": store.remove(identifier)}, manage=True)


@router.put("/chats/{chat}")
@limiter.limit("60/minute")
def select(request: Request, chat: ServerId, payload: Select):
    return invoke(request, lambda store: store.select(chat, payload.ids) or {"selected": payload.ids})
