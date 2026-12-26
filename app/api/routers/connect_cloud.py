"""The files an order brought back from the user's cloud computer
(services/connect_cloud.py), for the computer whose chat gave the order.
Beside the line and with its token, as the pictures (routers/connect_images.py)."""
from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException, Request
from starlette.responses import Response

from app.api.routers import connect
from app.core.observability import safe_exception
from app.core.rate_limit import limiter
from app.services.agent_files import FileUnavailable
from app.services.connect_cloud import connect_cloud
from app.services.connect_paths import BINARY_TYPE
from app.services.connect_relay import HEADERS

router = APIRouter()


@router.get("/connect/cloud/{order_id}/files/{file_id}")
@limiter.limit("240/minute")
def take_file(request: Request, order_id: str, file_id: str):
    uid, device_id = connect.open_computer(request, "connect_cloud", 240)
    try:
        raw = connect_cloud.file(uid, device_id, order_id, file_id)
    except FileUnavailable:
        raw = None
    except Exception as exc:
        logging.warning("Connect cloud file unavailable category=%s", safe_exception(exc))
        raise HTTPException(503, {"code": "failed"}, headers={"Retry-After": "2"}) from None
    if raw is None:
        raise HTTPException(404, {"code": "interrupted"})
    return Response(raw, media_type=BINARY_TYPE, headers=HEADERS)
