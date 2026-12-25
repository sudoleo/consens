"""The line on which an account's open pages hear of each other
(services/account_changes.py)."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from app.api.routers.bookmarks import _bookmark_meta
from app.core.rate_limit import (
    RATE_LIMITED_CODE, ApiUidRateLimitExceeded, api_uid_limiter, limiter, rate_limit_message,
)
from app.core.security import AuthenticationUnavailable, auth_unavailable_error, verify_user_token
from app.services import persistence_guard, push
from app.services.account_changes import CHAT, changes
from app.services.llm.streaming import SSE_HEADERS, SSE_PADDING, sse_pack

router = APIRouter()

# A sign-in is good for an hour, and each new line asks whether the account
# still stands (one read, core/security.py).
LINE_SECONDS = 50 * 60
# Under the minute after which company proxies give up on a silent answer.
WAIT_SECONDS = 50


def _account(request: Request, scope: str = "account_changes", most: int = 300) -> str:
    scheme, _, token = request.headers.get("authorization", "").strip().partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise HTTPException(status_code=401, detail="Authentication required")
    try:
        uid = verify_user_token(token.strip())
    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except Exception:
        raise HTTPException(status_code=401, detail="Authentication failed") from None
    try:
        api_uid_limiter.check(uid, scope, most, window_seconds=600)
    except ApiUidRateLimitExceeded as exc:
        raise HTTPException(status_code=429, detail={"error": rate_limit_message(exc.retry_after), "code": RATE_LIMITED_CODE},
                            headers=exc.headers) from None
    return uid


def _told(found: dict) -> dict:
    """What the browser gets: a chat's entry as the list endpoint names it."""
    told = []
    for change in found["changes"]:
        if change["kind"] == CHAT and "entry" in change:
            entry = change.pop("entry")
            change["bookmark"] = _bookmark_meta(change["id"], entry, entry.get(persistence_guard.BOOKMARK_LIST_SUMMARY_FIELD))
        told.append(change)
    return {**found, "changes": told}


@router.get("/api/my/changes")
@limiter.limit("60/minute")
async def follow_account(request: Request, after: str = Query("", max_length=40, pattern=r"^[0-9a-f.]*$"),
                         wait: bool = False):
    """What changed in the account's chats after ``after``, as it happens.

    An event stream, or with ``wait`` one JSON answer that comes with the first
    change: for networks that hold a stream back until it ends."""
    uid = await run_in_threadpool(_account, request)
    if wait:
        return JSONResponse(await _first(uid, after), headers={"Cache-Control": "private, no-store"})

    async def frames():
        yield SSE_PADDING
        async for found in changes.follow(uid, after, seconds=LINE_SECONDS):
            yield sse_pack("changes", _told(found)) if found else ": keepalive\n\n"

    return StreamingResponse(frames(), media_type="text/event-stream", headers=SSE_HEADERS)


class Seen(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    chat: str = Field(pattern=push.CHAT_RE.pattern)


@router.post("/api/my/changes/seen", status_code=204)
@limiter.limit("120/minute")
def seen(request: Request, payload: Seen):
    """Somebody has this chat in front of them: no device needs to say it."""
    push.over(_account(request, "account_seen", 300), payload.chat)
    return Response(status_code=204)


async def _first(uid: str, after: str) -> dict:
    """The first change after ``after``, or where the page stands once the
    wait is over. A page without a position hears ``all`` at once."""
    found = None
    line = changes.follow(uid, after, seconds=WAIT_SECONDS, keepalive=WAIT_SECONDS)
    try:
        async for said in line:
            if said is None:
                continue
            found = {**(found or {}), **said}
            if said["changes"] or said["all"]:
                break
    finally:
        await line.aclose()
    return _told(found)

