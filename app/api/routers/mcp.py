"""The remote MCP endpoint: other AI tools read the user's memory with a token.

Authentication is a connection token from Settings
(services/memory_connections.py) as ``Authorization: Bearer``, on every
request, before the body is read; the protocol itself lives in
services/memory_mcp.py. No OAuth: a 401 names no authorization server, so a
client with a configured header reports the failure instead of starting a
sign-in flow.
"""

from __future__ import annotations

import asyncio
import logging
import os
from urllib.parse import urlsplit

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response

import app.core.config as cfg
from app.core.observability import safe_exception
from app.core.rate_limit import ApiUidRateLimitExceeded, api_uid_limiter, limiter
from app.core.security import TierStatusUnavailable, db_firestore, get_user_tier
from app.core.site import SITE_URL
from app.services import memory_mcp
from app.services.agent_memory import FirestoreAgentMemoryRepository
from app.services.api_account_cleanup import (
    ApiAccountInactive,
    ApiAccountStatusUnavailable,
    FirestoreApiAccountCleanup,
)
from app.services.memory_connections import FirestoreMemoryConnections, InvalidToken


router = APIRouter()
connections = FirestoreMemoryConnections(db_firestore)
account_status = FirestoreApiAccountCleanup(db_firestore)
memory_repository = FirestoreAgentMemoryRepository(db_firestore)

MCP_PATH = "/mcp"
TOKEN_REQUESTS_PER_MINUTE = 60
ACCOUNT_REQUESTS_PER_MINUTE = 120
ACCOUNT_READS_PER_MINUTE = 30
ACCOUNT_READS_PER_HOUR = 300
UNAVAILABLE_RETRY_AFTER = 5
REALM = "consens.io"


def enabled() -> bool:
    """MEMORY_MCP=off, the emergency off: every request gets 503 and no
    token is even looked up. Settings keeps creating and revoking tokens."""
    return os.getenv("MEMORY_MCP", "").strip().lower() != "off"


def _allowed_origins() -> frozenset[str]:
    """The site itself, with and without www: no other page may call this."""
    parts = urlsplit(SITE_URL)
    host = parts.netloc
    twin = host[4:] if host.startswith("www.") else "www." + host
    return frozenset({f"{parts.scheme}://{host}", f"{parts.scheme}://{twin}"})


class _Refused(Exception):
    def __init__(self, status: int, message: str, headers: dict | None = None):
        super().__init__(message)
        self.reply = memory_mcp.error_reply(status, None, status, message)
        self.headers = headers or {}


def _bearer(value: str | None) -> str | None:
    scheme, _, token = str(value or "").strip().partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        return None
    return token.strip()


def _authenticate(authorization: str | None):
    token = _bearer(authorization)
    if token is None:
        raise _Refused(401, "Authentication required: send Authorization: Bearer with a consens.io connection token.",
                       {"WWW-Authenticate": f'Bearer realm="{REALM}"'})
    invalid = _Refused(401, "The connection token is invalid or was removed.",
                       {"WWW-Authenticate": f'Bearer realm="{REALM}", error="invalid_token", '
                                            'error_description="The connection token is invalid or was removed"'})
    unavailable = _Refused(503, "consens.io cannot check the token right now. Try again in a moment.",
                           {"Retry-After": str(UNAVAILABLE_RETRY_AFTER)})
    try:
        identity = connections.authenticate(token)
    except InvalidToken:
        raise invalid from None
    except Exception as exc:
        logging.error("memory mcp token check failed category=%s", safe_exception(exc))
        raise unavailable from None
    try:
        # Deleted, blocked, disabled or unverified accounts: as the Consensus API.
        account_status.ensure_active(identity.uid)
    except ApiAccountInactive:
        raise invalid from None
    except ApiAccountStatusUnavailable as exc:
        logging.error("memory mcp account status failed category=%s", safe_exception(exc))
        raise unavailable from None
    return identity


def _throttle(key: str, operation: str, limit: int, *, window_seconds: int = 60) -> None:
    try:
        api_uid_limiter.check(key, operation, limit, window_seconds=window_seconds)
    except ApiUidRateLimitExceeded as exc:
        raise _Refused(429, "Too many requests to the consens.io memory server. Try again shortly.",
                       exc.headers) from None


def _read_memory(uid: str) -> memory_mcp.MemoryView:
    _throttle(uid, "mcp_read", ACCOUNT_READS_PER_MINUTE)
    _throttle(uid, "mcp_read_hour", ACCOUNT_READS_PER_HOUR, window_seconds=3600)
    try:
        tier = get_user_tier(uid)
    except TierStatusUnavailable:
        tier = None
    snapshot = memory_repository.snapshot(uid, max_notes_chars=cfg.get_memory_char_limit(tier))
    return memory_mcp.memory_view(snapshot)


def _serve(authorization: str | None, headers: dict, body: bytes) -> tuple[memory_mcp.Reply, dict]:
    try:
        identity = _authenticate(authorization)
        _throttle("connection:" + identity.connection_id, "mcp", TOKEN_REQUESTS_PER_MINUTE)
        _throttle(identity.uid, "mcp", ACCOUNT_REQUESTS_PER_MINUTE)
        return memory_mcp.handle(body, headers, lambda: _read_memory(identity.uid)), {}
    except _Refused as refused:
        return refused.reply, refused.headers


def _respond(reply: memory_mcp.Reply, headers: dict | None = None) -> Response:
    if reply.body is None:
        return Response(status_code=reply.status, headers=headers or None)
    return JSONResponse(status_code=reply.status, content=reply.body, headers=headers or None)


@router.post(MCP_PATH)
@limiter.limit("120/minute")
async def mcp_message(request: Request):
    if not enabled():
        refused = _Refused(503, "The consens.io memory server is switched off for now.",
                           {"Retry-After": "300"})
        return _respond(refused.reply, refused.headers)
    origin = request.headers.get("origin")
    if origin is not None and origin.rstrip("/") not in _allowed_origins():
        # The spec's guard against pages that call the server from a browser.
        return _respond(memory_mcp.error_reply(403, None, 403, "Forbidden origin."))
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "application/json":
        return _respond(memory_mcp.error_reply(
            415, None, memory_mcp.INVALID_REQUEST, "Unsupported media type: send application/json."))
    body = await request.body()
    headers = {name.lower(): value for name, value in request.headers.items()}
    reply, extra = await asyncio.to_thread(_serve, request.headers.get("authorization"), headers, body)
    return _respond(reply, extra)


@router.api_route(MCP_PATH, methods=["GET", "DELETE"])
def mcp_no_stream_or_session():
    """No standalone event stream and no session to end: both 405, as the
    spec lets a stateless server answer."""
    return _respond(memory_mcp.error_reply(405, None, 405, "Method not allowed: send JSON-RPC messages with POST."),
                    {"Allow": "POST"})
