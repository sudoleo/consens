"""Preparing a public page from a chat on the user's own computer
(services/connect_share.py). ``POST /api/share`` then publishes it, with the
same daily limit, revocation and moderation as every other share."""
from __future__ import annotations

import logging
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from starlette.responses import JSONResponse

from app.api.routers import connect
from app.api.routers.connect import _allowed, _refused, _throttle, _unavailable
from app.core.observability import safe_exception
from app.core.rate_limit import limiter
from app.services import connect_share, persistence_guard, share_snapshots
from app.services.connect_relay import HEADERS

router = APIRouter()


class SharedSource(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: str = Field(default="", max_length=10)
    title: str = Field(default="", max_length=300)
    url: str = Field(max_length=2000)


class PlanShareRequest(BaseModel):
    """What the person saw before the click, and no other field."""

    model_config = ConfigDict(extra="forbid", strict=True)

    question: str = Field(min_length=1, max_length=connect_share.MAX_QUESTION_CHARS)
    answer: str = Field(min_length=1, max_length=connect_share.MAX_ANSWER_CHARS)
    sources: list[SharedSource] = Field(default=[], max_length=connect_share.MAX_SOURCES)
    plan: Literal["claude", "chatgpt"] | None = None
    label: str = Field(default="", max_length=120)
    answered_at: str = Field(default="", max_length=40)
    pictures: int = Field(default=0, ge=0, lt=100)


@router.post("/agent/connect/share-result")
@limiter.limit("10/minute")
def prepare_plan_share(request: Request, body: PlanShareRequest):
    uid, _ = _allowed(request)
    _throttle(uid, "connect_share", 40, window_seconds=3600)
    try:
        computers = connect.devices.list(uid)
    except Exception as exc:
        raise _unavailable("share", exc) from None
    if not computers:
        raise _refused("not_found")
    payload = connect_share.build(uid, **body.model_dump())
    if payload is None:
        raise HTTPException(status_code=400, detail="There is no answer to share.")
    try:
        prepared = share_snapshots.save_pending_result(payload, db=connect.db_firestore, result_id=connect_share.result_id(payload))
    except persistence_guard.AccountDeletionInProgress as exc:
        raise HTTPException(status_code=409, detail="Account deletion is in progress") from exc
    except Exception as exc:
        logging.error("Plan share not prepared category=%s", safe_exception(exc))
        raise HTTPException(status_code=503, detail="This answer couldn’t be prepared for sharing. Try again.") from exc
    return JSONResponse({"result_id": prepared}, headers=HEADERS)
