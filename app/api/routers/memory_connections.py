"""Settings: the tokens through which the user's other AI tools read memory.

The tokens themselves and their rules live in services/memory_connections.py,
the endpoint the tools call in routers/mcp.py.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.core.observability import safe_exception
from app.core.rate_limit import (
    RATE_LIMITED_CODE,
    ApiUidRateLimitExceeded,
    api_uid_limiter,
    limiter,
    rate_limit_message,
)
from app.core.security import (
    AuthenticationUnavailable,
    auth_unavailable_error,
    db_firestore,
    extract_id_token,
    verify_user_token,
)
from app.services import persistence_guard
from app.services.memory_connections import (
    MAX_CONNECTIONS,
    FirestoreMemoryConnections,
    MemoryConnectionError,
)


router = APIRouter()
connections = FirestoreMemoryConnections(db_firestore)

CONNECTIONS_PATH = "/api/my/memory/connections"
CREATES_PER_HOUR = 20


class ConnectionCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    # The service trims and caps the name (MAX_NAME_CHARS); this only keeps
    # a hostile body small.
    name: str = Field(max_length=200)


def _account_uid(request: Request) -> str:
    token = extract_id_token(request, {})
    if not token:
        raise HTTPException(status_code=401, detail="Authentication required")
    try:
        return verify_user_token(token)
    except AuthenticationUnavailable:
        raise auth_unavailable_error() from None
    except Exception:
        raise HTTPException(status_code=401, detail="Authentication failed") from None


def _raise_connection_error(exc: MemoryConnectionError):
    if exc.code == "invalid_name":
        raise HTTPException(status_code=422, detail={
            "error_code": "invalid_name", "message": "Give the connection a name of up to 60 characters."}) from None
    if exc.code == "limit_reached":
        raise HTTPException(status_code=409, detail={
            "error_code": "limit_reached", "message": "You can have up to 10 connections. Remove one first."}) from None
    raise HTTPException(status_code=404, detail={
        "error_code": "not_found", "message": "This connection no longer exists."}) from None


@router.get(CONNECTIONS_PATH)
@limiter.limit("30/minute")
def list_memory_connections(request: Request):
    uid = _account_uid(request)
    try:
        rows = connections.list(uid)
    except Exception as exc:
        logging.error("memory connections read failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="Connections are temporarily unavailable.") from None
    return {"connections": rows, "limit": MAX_CONNECTIONS}


@router.post(CONNECTIONS_PATH, status_code=201)
@limiter.limit("10/minute")
def create_memory_connection(request: Request, payload: ConnectionCreateRequest):
    """A new token. Its plaintext is in this answer and nowhere else, ever."""
    uid = _account_uid(request)
    try:
        api_uid_limiter.check(uid, "memory_connection_create", CREATES_PER_HOUR, window_seconds=3600)
    except ApiUidRateLimitExceeded as exc:
        raise HTTPException(status_code=429, detail={"error_code": RATE_LIMITED_CODE,
                                                     "message": rate_limit_message(exc.retry_after)},
                            headers=exc.headers) from None
    try:
        connection, token = connections.create(uid, payload.name)
    except MemoryConnectionError as exc:
        _raise_connection_error(exc)
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except Exception as exc:
        logging.error("memory connection create failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="The connection could not be created.") from None
    return {"connection": connection, "token": token}


@router.delete(CONNECTIONS_PATH + "/{connection_id}")
@limiter.limit("20/minute")
def revoke_memory_connection(request: Request, connection_id: str):
    """Revoked at once: the next request with the token gets 401."""
    uid = _account_uid(request)
    try:
        connections.revoke(uid, connection_id)
    except MemoryConnectionError as exc:
        _raise_connection_error(exc)
    except Exception as exc:
        logging.error("memory connection revoke failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="The connection could not be removed.") from None
    return {"status": "success"}
