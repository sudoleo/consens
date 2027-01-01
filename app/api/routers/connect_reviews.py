"""The check of a plan's answer by consens' models (docs/connect.md
"Durch die Modelle von consens"). The browser sends the chat only for a requested
check. Neither storage nor logs get any of its content, including on failure."""

from __future__ import annotations

import logging
import re

from anyio.to_thread import run_sync
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from app.api.routers import chat
from app.api.routers.agent import require_model_access
from app.api.routers.connect import _account, _allowed, _refused, _throttle
from app.core.rate_limit import limiter
from app.core.security import TierStatusUnavailable, get_user_tier, require_ai_consent
from app.services import connect_access
from app.services.agent_background import AgentRunStopped, AgentShuttingDown
from app.services.agent_runtime import AgentCapacityExceeded
from app.services.connect_relay import HEADERS
from app.services.connect_review import (
    ReviewedAnswer, ReviewLost, connect_reviews, review_models, reviewer_ids, reviewers_busy,
)
from app.services.llm.credentials import openrouter_api_key, resolve_developer_api_keys
from app.services.llm.mock_llm import mock_llm_enabled
from app.services.user_settings import MAX_REVIEWER_INSTRUCTIONS_CHARS, reviewer_instructions

router = APIRouter()

REVIEW_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
REFUSALS = {
    "invalid_request": (422, "This answer cannot be checked."),
    "model_unavailable": (422, "Choose another reviewer for this answer."),
    "review_disabled": (403, "Checking by consens is off."),
    "review_unavailable": (503, "No reviewer is available right now. Try again later."),
    "provider_busy": (429, "The reviewers are busy. Try again later."),
    "interrupted": (404, "This check was interrupted. Start it again."),
    "cancelled": (409, "This check was stopped."),
    "busy": (429, "Too many checks are running right now. Try again in a moment."),
}


def _no(code: str) -> HTTPException:
    if code in {"review_unavailable", "model_unavailable", "provider_busy", "busy"}:
        logging.warning("Connect review refused code=%s", code)
    status, error = REFUSALS[code]
    # Open tabs recognise only the original codes. The specific reason is
    # additive so a staggered release never turns an outage into an unknown error.
    legacy = {"review_disabled": "disabled", "review_unavailable": "model_unavailable"}.get(code)
    detail = {"error": error, "code": legacy or code}
    if legacy:
        detail["review_code"] = code
    return HTTPException(status_code=status, detail=detail,
                         headers={"Retry-After": "5"} if code == "busy" else None)


class ReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    review_id: str = Field(pattern=f"^{REVIEW_ID.pattern}$")
    written_by: str = Field(pattern=f"^{connect_access.ONE_OF_THEM}$")
    request: ReviewedAnswer
    comparison_models: dict[str, str] | None = Field(default=None, max_length=9)
    reviewer_instructions: str | None = Field(default=None, max_length=MAX_REVIEWER_INSTRUCTIONS_CHARS)
    timezone: str | None = Field(default=None, max_length=64)
    # Nobody clicked: the person chose consens as the reviewer of their plan.
    automatic: bool = False

    @field_validator("reviewer_instructions")
    @classmethod
    def own_words(cls, value):
        return reviewer_instructions(value)

    @field_validator("timezone")
    @classmethod
    def known_timezone(cls, value):
        from zoneinfo import ZoneInfo
        try:
            return value if value and ZoneInfo(value) else None
        except Exception:
            return None


def _known_id(review_id: str) -> str:
    if not REVIEW_ID.fullmatch(review_id):
        raise _no("interrupted")
    return review_id


@router.post("/agent/connect/reviews", status_code=202)
@limiter.limit("30/minute")
async def start_review(request: Request, response: Response):
    body = await request.body()
    response.headers.update(HEADERS)
    return {"review": await run_sync(_start, request, body)}


def _start(request: Request, body: bytes) -> dict:
    uid, providers = _allowed(request)
    _throttle(uid, "connect_review", 20)
    try:
        # Read here and not by the framework, whose error would quote the input.
        payload = ReviewRequest.model_validate_json(body)
    except ValidationError:
        raise _no("invalid_request") from None
    if payload.written_by not in providers or (
            payload.automatic and "consens" not in connect_access.automatic_checks(providers)[payload.written_by]):
        logging.warning("Connect review refused code=disabled automatic=%s", payload.automatic)
        raise _refused("disabled")
    require_ai_consent(uid)
    try:
        tier = get_user_tier(uid)
    except TierStatusUnavailable:
        raise HTTPException(status_code=503, detail="Our database isn’t responding right now. Try again in a moment.") from None
    ids = reviewer_ids(payload.written_by, payload.comparison_models)
    try:
        require_model_access(uid, ids.values())
    except HTTPException as exc:
        if exc.status_code != 403:
            raise
        logging.warning("Connect review refused code=model_unavailable reason=premium")
        raise HTTPException(403, detail={"code": "model_unavailable", "error": exc.detail}) from None
    key = openrouter_api_key(resolve_developer_api_keys())
    mock = mock_llm_enabled()
    if not key and not mock:
        logging.error("Connect review has no provider key")
        raise _no("review_disabled")
    models = review_models(ids)
    if not models:
        raise _no("review_unavailable" if payload.comparison_models is None else "model_unavailable")
    if not mock and reviewers_busy(models, key):
        raise _no("provider_busy")
    usage_key = f"connect-review:{payload.review_id}"

    def reserve() -> bool:
        # Without the question: the receipt keeps a hash of what it is given.
        try:
            _, result, _ = chat.reserve_usage_run(uid, {"usage_run_key": usage_key}, tier=tier, deep_think=False,
                                                  purpose="connect_review", mode="compare", planned_operations=len(models))
        except HTTPException as exc:
            if exc.status_code == 409:
                raise ReviewLost() from None
            raise
        return not result.idempotent

    try:
        return connect_reviews.start(
            uid, payload.review_id, payload.request, models, api_key=key, repository=chat.run_usage_repository,
            usage_key=usage_key, reserve=reserve, device_timezone=payload.timezone, own=payload.reviewer_instructions)
    except ReviewLost:
        raise _no("interrupted") from None
    except AgentRunStopped:
        raise _no("cancelled") from None
    except (AgentCapacityExceeded, AgentShuttingDown):
        raise _no("busy") from None


# These three also work once the plans are closed: what was paid for can still
# be fetched, stopped and cleared.


@router.get("/agent/connect/reviews/{review_id}")
@limiter.limit("600/minute")
def read_review(request: Request, response: Response, review_id: str):
    review = connect_reviews.get(_account(request), _known_id(review_id))
    if review is None:
        raise _no("interrupted")
    response.headers.update(HEADERS)
    return {"review": review}


@router.post("/agent/connect/reviews/{review_id}/stop")
@limiter.limit("60/minute")
def stop_review(request: Request, review_id: str):
    connect_reviews.stop(_account(request), _known_id(review_id))
    return {"status": "success"}


@router.delete("/agent/connect/reviews/{review_id}", status_code=204)
@limiter.limit("60/minute")
def forget_review(request: Request, review_id: str):
    connect_reviews.forget(_account(request), _known_id(review_id))
