"""The account's saved prompts (app/services/saved_prompts.py): listed whole,
made, changed and deleted one by one."""
import logging

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StrictStr

from app.api.routers.chat_history import _chat_uid
from app.core.observability import safe_exception
from app.core.rate_limit import limiter
from app.core.security import db_firestore
from app.services import persistence_guard, saved_prompts

router = APIRouter()


class PromptRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    name: StrictStr = Field(min_length=1, max_length=1_000)
    text: StrictStr = Field(min_length=1, max_length=saved_prompts.MAX_TEXT_CHARS)


def _run(operation, failure):
    try:
        return operation()
    except saved_prompts.PromptNotFound as exc:
        raise HTTPException(status_code=404, detail="This prompt no longer exists.") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="A saved prompt needs a name and a text.") from exc
    except saved_prompts.PromptLimitReached as exc:
        raise HTTPException(status_code=409, detail="Your saved prompts are full. Delete one to save another.") from exc
    except persistence_guard.AccountDeletionInProgress as exc:
        raise HTTPException(status_code=409, detail="Account deletion is in progress") from exc
    except Exception as exc:
        logging.error("Saved prompts failed category=%s", safe_exception(exc))
        raise HTTPException(status_code=500, detail=failure) from exc


@router.get("/prompts")
@limiter.limit("30/minute")
def load_prompts(request: Request):
    uid = _chat_uid(request)
    return {"status": "success", "prompts": _run(
        lambda: saved_prompts.list_prompts(db_firestore, uid), "Your saved prompts could not be loaded.")}


@router.post("/prompts", status_code=201)
@limiter.limit("30/minute")
def create_prompt(request: Request, payload: PromptRequest):
    uid = _chat_uid(request)
    return {"status": "success", "prompt": _run(
        lambda: saved_prompts.create(db_firestore, uid, payload.name, payload.text), "The prompt could not be saved.")}


@router.put("/prompts/{prompt_id}")
@limiter.limit("30/minute")
def update_prompt(request: Request, prompt_id: str, payload: PromptRequest):
    uid = _chat_uid(request)
    return {"status": "success", "prompt": _run(
        lambda: saved_prompts.update(db_firestore, uid, prompt_id, payload.name, payload.text),
        "The prompt could not be saved.")}


@router.delete("/prompts/{prompt_id}")
@limiter.limit("30/minute")
def delete_prompt(request: Request, prompt_id: str):
    uid = _chat_uid(request)
    _run(lambda: saved_prompts.delete(db_firestore, uid, prompt_id), "The prompt could not be deleted.")
    return {"status": "success"}
