"""Signing a browser or an iPhone on and off for messages (services/push.py)."""

from __future__ import annotations

import logging
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field

from app.core import web_app
from app.core.observability import safe_exception
from app.core.rate_limit import (
    RATE_LIMITED_CODE, ApiUidRateLimitExceeded, api_uid_limiter, limiter, rate_limit_message,
)
from app.core.security import AuthenticationUnavailable, auth_unavailable_error, verify_user_token
from app.services import apns, live_activity, live_board, persistence_guard, push, web_push
from app.services.push_devices import APNS, DEVICE_ID_RE, WEB

router = APIRouter()


class BrowserKeys(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    p256dh: str = Field(max_length=200)
    auth: str = Field(max_length=100)


class Browser(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    transport: Literal["web"]
    endpoint: str = Field(max_length=web_push.MAX_ENDPOINT_CHARS)
    keys: BrowserKeys
    # Its worker takes a notification away again (push.OVER).
    over: bool = False
    questions_only: bool = False


class Phone(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    transport: Literal["apns"]
    questions_only: bool = False
    # As the app gets it from iOS, in hex.
    token: str = Field(pattern=r"^[0-9a-fA-F]{64,200}$")
    environment: Literal["production", "development"] = "production"
    # Where a display of all runs can be started while the app is closed (live_board.py).
    start_token: str | None = Field(default=None, pattern=r"^[0-9a-fA-F]{64,400}$")


class Address(BaseModel):
    """Of one display on the Lock Screen: iOS makes one for each."""

    model_config = ConfigDict(extra="forbid", strict=True)

    token: str = Field(pattern=r"^[0-9a-fA-F]{64,400}$")
    environment: Literal["production", "development"] = "production"


class Display(Address):
    chat: str = Field(pattern=push.CHAT_RE.pattern)


class KnownDisplay(Address):
    """The one of all runs. Whoever began it made the key: the server, in the push, or the app."""

    key: str = Field(pattern=f"^{live_board.KEY_RE.pattern}$")


class SharedDisplay(KnownDisplay):
    # The phone that signed on with this id.
    device: str = Field(pattern=DEVICE_ID_RE.pattern)


def _account(request: Request, scope: str = "push_device", most: int = 30) -> str:
    # Only the header: with the cookie another site could sign its own
    # address on to this account.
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


def _unavailable(exc: Exception) -> HTTPException:
    logging.error("Push device not saved category=%s", safe_exception(exc))
    return HTTPException(status_code=503, detail="Notifications are temporarily unavailable. Please retry.",
                         headers={"Retry-After": "5"})


@router.put("/api/my/push/devices")
@limiter.limit("30/minute")
def sign_on(request: Request, payload: Browser | Phone):
    """The device this comes from wants to hear from this account."""
    uid = _account(request)
    if not (web_push.public_key() if payload.transport == WEB else apns.configured()):
        raise HTTPException(status_code=404, detail="Notifications are not available.")
    if payload.transport == WEB:
        try:
            address = web_push.clean_endpoint(payload.endpoint)
            p256dh, auth = web_push.clean_keys(payload.keys.p256dh, payload.keys.auth)
        except web_push.InvalidSubscription:
            raise HTTPException(status_code=422, detail="This browser’s notification service isn’t supported.") from None
        device = {"transport": WEB, "endpoint": address, "p256dh": p256dh, "auth": auth,
                  **({"over": True} if payload.over else {})}
    else:
        address = payload.token.lower()
        device = {"transport": APNS, "token": address, "environment": payload.environment,
                  **({"start_token": payload.start_token.lower()} if payload.start_token else {})}
    if payload.questions_only:
        device["questions_only"] = True
    try:
        key = push.devices.put(uid, address, device)
    except persistence_guard.AccountDeletionInProgress:
        raise HTTPException(status_code=403, detail="This account is being deleted.") from None
    except Exception as exc:
        raise _unavailable(exc) from None
    push.known(uid)
    live_board.phone_left(key, but=uid)
    return {"id": key}


@router.delete("/api/my/push/devices/{device_id}", status_code=204)
@limiter.limit("30/minute")
def sign_off(request: Request, device_id: str):
    """Also while messages are switched off, and also for a device that is
    not (or no longer) this account's: the caller wants it gone, and it is."""
    uid = _account(request)
    if DEVICE_ID_RE.fullmatch(device_id):
        try:
            push.devices.remove(uid, device_id)
        except Exception as exc:
            raise _unavailable(exc) from None
        push.known(uid)
        live_board.phone_left(device_id, of=uid)
    return Response(status_code=204)


@router.put("/api/my/push/live", status_code=204)
@limiter.limit("60/minute")
def follow_run(request: Request, payload: Display | SharedDisplay):
    """The iPhone shows this chat's running answer on its Lock Screen, or all of the account's."""
    uid = _account(request, "push_live", 100)
    if not apns.configured():
        raise HTTPException(status_code=404, detail="Notifications are not available.")
    token = payload.token.lower()
    if isinstance(payload, SharedDisplay):
        followed = live_board.follow(uid, payload.device, payload.key, token, payload.environment)
    else:
        followed = live_activity.follow(uid, payload.chat, {"token": token, "environment": payload.environment})
    if not followed:
        raise HTTPException(status_code=409, detail="This answer isn’t running.")
    return Response(status_code=204)


@router.post("/api/push/live", status_code=204)
@limiter.limit("30/minute")
def standing_display(request: Request, payload: KnownDisplay):
    """The app says where a display stands: iOS woke it for one, or it opened
    and found one. It has no sign-in then: the key stands for the account."""
    if not live_board.answer(payload.key, payload.token.lower(), payload.environment):
        raise HTTPException(status_code=404, detail="This answer isn’t running.")
    return Response(status_code=204)


@router.get(web_app.PUSH_WORKER_PATH, include_in_schema=False)
def push_worker():
    """The service worker. At the root, because its folder bounds what it may
    be registered for; the page asks for /app alone (static/js/push.js)."""
    return Response(content=web_app.push_worker(), media_type="text/javascript",
                    headers={"Cache-Control": "no-cache", "Cross-Origin-Resource-Policy": "same-origin"})
