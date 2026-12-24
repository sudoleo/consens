"""The memory changes a computer asks for (services/connect_memory.py).

Beside the line, as the pictures: the computer shows its token as on its line,
and only one whose line is open is heard, for that line was checked against the
account. Whose memory it is follows from the token and from nothing it says.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field
from starlette.responses import JSONResponse

from app.api.routers import connect
from app.core.rate_limit import limiter
from app.services.connect_memory import connect_memory
from app.services.connect_relay import HEADERS

router = APIRouter()


class MemoryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    # The same one when it is asked for again.
    id: str = Field(pattern=r"^[0-9a-f]{32}$")
    # The message it belongs to (client_request_id).
    run: str = Field(min_length=1, max_length=200)
    # As the model wrote them: what is wrong with them is said to the model.
    changes: Any = None


@router.post("/connect/memory")
@limiter.limit("120/minute")
def change_memory(request: Request, body: MemoryRequest):
    uid, device_id = connect.open_computer(request, "connect_memory", 60)
    return JSONResponse(connect_memory.update(uid, device_id, body.id, body.run, body.changes,
                                              repository=connect.memory_repository), headers=HEADERS)
