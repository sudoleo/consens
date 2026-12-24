"""The pictures a computer asks consens for (services/connect_images.py).

Beside the line and not on it: a picture is larger than what the line takes in
one piece, and would hold up the words behind it. The computer shows its token
as on its line, and only one whose line is open is heard: that line was checked
against the account.
"""
from __future__ import annotations

import asyncio
import time
from typing import Literal

from anyio.to_thread import run_sync
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from starlette.requests import ClientDisconnect
from starlette.responses import JSONResponse, Response

from app.api.routers import connect
from app.core.rate_limit import limiter
from app.services import image_generation
from app.services.connect_devices import InvalidToken, hash_token
from app.services.connect_images import PICTURE_ID, connect_images
from app.services.connect_relay import HEADERS
from app.services.image_generation import ImageError

router = APIRouter()

TEMPLATE_BYTES = 5 * 1024 * 1024
# Below what a proxy on the way was seen to wait for a first byte.
WAIT_SECONDS = 20
LOOK_SECONDS = 0.2


class PictureRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: str = Field(pattern=r"^[0-9a-f]{32}$")
    # The message it is for (client_request_id).
    run: str = Field(min_length=1, max_length=200)
    prompt: str = Field(min_length=1, max_length=image_generation.PROMPT_CHARS)
    shape: Literal[tuple(image_generation.SHAPES)] | None = None
    # How many pictures follow, each in a request of its own.
    templates: int = Field(default=0, ge=0, le=image_generation.TEMPLATES)


def _computer(request: Request):
    try:
        line = connect.hub.of_token(hash_token(connect._bearer(request.headers.get("authorization"))))
    except InvalidToken:
        raise connect._refused("revoked") from None
    if line is None:
        # Also for a moment while a line that broke is opened anew.
        raise connect._refused("device_offline")
    connect._throttle(line.device.uid, "connect_images", 240)
    return line.device.uid, line.device.device_id


def _found(request: Request, picture_id: str):
    uid, device_id = _computer(request)
    making = connect_images.find(uid, device_id, picture_id) if PICTURE_ID.fullmatch(picture_id) else None
    if making is None:
        raise HTTPException(404, {"code": "interrupted"})
    return making


def _said(making) -> JSONResponse:
    return JSONResponse(making.shown(), headers=HEADERS)


@router.post("/connect/images")
@limiter.limit("240/minute")
def begin_picture(request: Request, body: PictureRequest):
    uid, device_id = _computer(request)
    prompt = body.prompt.strip()
    if not prompt:
        raise HTTPException(422, {"code": "failed"})
    making = connect_images.begin(uid, device_id, body.id, run=body.run, prompt=prompt, shape=body.shape,
                                  templates=body.templates)
    return JSONResponse({"state": "failed", "code": making}, headers=HEADERS) if isinstance(making, str) else _said(making)


@router.put("/connect/images/{picture_id}/templates/{index}")
@limiter.limit("240/minute")
async def give_template(request: Request, picture_id: str, index: int):
    making = _found(request, picture_id)
    if not 0 <= index < len(making.templates) and making.state == "waiting":
        raise HTTPException(404, {"code": "failed"})
    try:
        raw = await request.body()
    except ClientDisconnect:
        return Response(status_code=400)
    if len(raw) > TEMPLATE_BYTES:
        raise connect._refused("too_large")
    if making.state == "waiting":
        try:
            await run_sync(connect_images.give, making, index, raw)
        except ImageError as exc:
            connect_images.fail(making, exc.code)
    return _said(making)


@router.get("/connect/images/{picture_id}")
@limiter.limit("240/minute")
async def look_at_picture(request: Request, picture_id: str):
    """The picture itself once it is made. Until then, for at most
    WAIT_SECONDS, the answer is held back."""
    making = _found(request, picture_id)
    until = time.monotonic() + WAIT_SECONDS
    while making.state == "working" and time.monotonic() < until and not await request.is_disconnected():
        await asyncio.sleep(LOOK_SECONDS)
    picture = making.picture
    if making.state != "made" or picture is None:
        return _said(making)
    return Response(picture.data, media_type=picture.mime, headers={**HEADERS, "X-Image-Size": f"{picture.width}x{picture.height}"})


@router.delete("/connect/images/{picture_id}")
@limiter.limit("240/minute")
def forget_picture(request: Request, picture_id: str):
    """The computer has it, or its answer was stopped."""
    uid, device_id = _computer(request)
    making = connect_images.find(uid, device_id, picture_id)
    if making is not None:
        connect_images.forget(making)
    return Response(status_code=204)
