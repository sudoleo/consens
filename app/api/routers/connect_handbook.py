"""The handbook of consens.io for the AI of a chat on the own computer
(services/handbook.py, connect/handbook.mjs).

Beside the line, as the memory: the computer shows its token, and whose account
it is follows from that. What was asked is not written down.
"""
from __future__ import annotations

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field
from starlette.responses import JSONResponse

from app.api.routers import connect
from app.core.security import db_firestore
from app.core.rate_limit import limiter
from app.services import handbook
from app.services.connect_relay import HEADERS

router = APIRouter()


class HandbookRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    question: str = Field(default="", max_length=handbook.QUESTION_CHARS)


@router.post("/connect/handbook")
@limiter.limit("120/minute")
def read_handbook(request: Request, body: HandbookRequest):
    uid, _ = connect.open_computer(request, "connect_handbook", 60)
    reader = handbook.reader_for(uid, db=db_firestore, chat=handbook.PLAN)
    return JSONResponse(handbook.search(body.question, reader), headers=HEADERS)
