"""create_image: a picture the agent has made or changed (image_generation.py).

The picture is a file of the chat like one shown from the web (agent_files.py,
kind ``made_image``) and goes with it. It stands at the head of its answer, not
where the text would name it: its place is there from the call on, in its own
shape (the running trace event's ``width`` and ``height``), and the text is
written below it, so nothing moves (agent-workspace.js fillMade).

Each picture is booked at what the provider billed (DelegationLoop.book_service).
Before the request the day and the account's file store must have room for one
more, and a message makes at most IMAGES_PER_MESSAGE of them.
"""
from __future__ import annotations

import itertools
import logging
import re
import threading
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.core.observability import safe_exception
from app.services import agent_quota, image_generation
from app.services.agent_budget_config import micro_eur
from app.services.agent_files import ID_PATTERN, FileUnavailable
from app.services.agent_tools import ReadOnlyTool

IMAGES_PER_MESSAGE = 4
# Picture files a refusal names where an id was wrong.
OTHERS_NAMED = 10
# Requests that brought none count here: a refused description tried again and again ends as well.
CALLS_PER_MESSAGE = 8
# Closer to the answer's deadline than this no picture is begun.
MIN_SECONDS = 45

REASONS = {
    "refused": "The image provider declined to make this picture under its rules for content.",
    "template": "One of the files in pictures cannot be used: it has to be a JPEG, PNG, WebP or GIF picture.",
    "busy": "The image provider has no room at the moment.",
    "timeout": "The image provider did not finish in time.",
    "unavailable": "Pictures cannot be made at the moment.",
    "failed": "The image provider made no picture.",
    "allowance_reached": "What is left of the user's daily allowance is not enough for a picture. It is full again "
                         "at 00:00 UTC.",
    "limit": f"No more than {IMAGES_PER_MESSAGE} pictures per message.",
    "calls": "No further attempt at a picture is possible in this message.",
    "time": "There is no time left for a picture before the answer.",
    "storage": "The picture could not be kept in this chat.",
}
NOTHING = "Nothing was charged, and the user sees no picture."
DESCRIPTION = (
    "Make a picture from a description, or change pictures of this chat, with an image model. It takes about 10 to 30 "
    f"seconds and a share of the user's daily allowance; up to {IMAGES_PER_MESSAGE} pictures per message, one per call. "
    "The app shows the picture above the text of your answer, marked as made with AI, and keeps it as a file of this "
    "chat. The image model reads only the description and the given pictures, nothing of the conversation.")
SHOWN = "The user sees it above the text of your answer. You have not seen it."


def file_name(prompt) -> str:
    """The first words of the description: a download is found again by them."""
    words = re.sub(r"[^\w\s-]", "", prompt).split()
    name = ""
    for word in words[:7]:
        if len(name) + len(word) > 48:
            break
        name = f"{name} {word}".strip()
    return f"{name or 'Picture'}.jpg"


class CreateImageArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    description: str = Field(min_length=1, max_length=image_generation.PROMPT_CHARS, description=(
        "What the picture shows, or what changes in the given ones."))
    pictures: list[Annotated[str, Field(pattern=ID_PATTERN)]] = Field(
        default_factory=list, max_length=image_generation.TEMPLATES, description=(
            "Ids of picture files of this chat to change or to go by. Empty: a new picture."))
    shape: Literal[tuple(image_generation.SHAPES)] | None = Field(default=None, description=(
        "Width to height. Left out: that of the first given picture, else 1:1."))


class ImageMaker:
    """create_image for one message."""

    def __init__(self, loop):
        self.loop = loop
        self.lock = threading.Lock()
        # ``made`` are paid for, ``kept`` are files of the chat.
        self.calls = self.made = self.kept = self.open = 0
        self.tool = ReadOnlyTool("create_image", DESCRIPTION, CreateImageArgs, self.create,
                                 argument_limit=4 * image_generation.PROMPT_CHARS, activity=self.activity, reports=True)

    def _files(self):
        if self.loop.file_context is not None:
            return self.loop.file_context.files
        from app.services.agent_files import AgentFiles
        return AgentFiles(self.loop.store.db)

    def _refusal(self):
        loop = self.loop
        if self.made + self.open >= IMAGES_PER_MESSAGE:
            return "limit"
        if self.calls >= CALLS_PER_MESSAGE:
            return "calls"
        left = loop.answer_time_left()
        if left is not None and left < MIN_SECONDS:
            return "time"
        try:
            remaining = agent_quota.remaining_allowance(loop.store.db, loop.uid)
        except Exception as exc:
            logging.warning("Agent image allowance unavailable category=%s", safe_exception(exc))
            return "unavailable"
        # The ones still being made are not on the account yet.
        needed = micro_eur(image_generation.NEEDED_NANOS) * (self.open + 1)
        return "allowance_reached" if remaining < needed else None

    def _templates(self, ids):
        """The files of this chat named by ``ids`` as they go out, one after the
        other: of an original only one is in memory at a time.
        ``files.download`` looks nowhere but in this user's chat."""
        files = self._files()
        for file_id in dict.fromkeys(ids):
            try:
                data = files.get(self.loop.uid, self.loop.chat_id, file_id)
                if data.get("mime") not in image_generation.TEMPLATE_MIMES:
                    raise image_generation.ImageError("template")
                yield image_generation.template(files.download(self.loop.uid, self.loop.chat_id, file_id, data)[1])
            except FileUnavailable:
                others = [file["id"] for file in files.list(self.loop.uid, self.loop.chat_id)
                          if file.get("mime") in image_generation.TEMPLATE_MIMES and file["id"] != file_id]
                raise ValueError(f"pictures: no readable file {file_id} in this chat. "
                                 + (f"Its other picture files, the newest last: {', '.join(others[-OTHERS_NAMED:])}."
                                    if others else "It has no other picture file.")) from None

    def create(self, args, *, cancellation, report):
        # Taken before anything else, so that no two calls share a place.
        with self.lock:
            refusal = self._refusal()
            if not refusal:
                self.calls += 1
                self.open += 1
            ref = f"i{self.calls}"
        if refusal:
            return self._failed(refusal)
        try:
            return self._create(args, ref, cancellation, report)
        finally:
            with self.lock:
                self.open -= 1

    def _create(self, args, ref, cancellation, report):
        loop = self.loop
        prompt = args.description.strip()
        if not prompt:
            raise ValueError("description: say what the picture shows.")
        try:
            self._files().require_room(loop.uid, image_generation.STORED_BYTES)
        except FileUnavailable as exc:
            return {**self._failed("storage"), "reason": f"{REASONS['storage']} {exc}"}
        try:
            given, templates = self._templates(args.pictures), []
            templates.extend(itertools.islice(given, 1))
            shape = image_generation.shape_of(args.shape, templates)
            width, height = image_generation.SHAPES[shape]
            report({"picture": ref, "width": width, "height": height})
            templates.extend(given)
            picture = image_generation.create(prompt, shape=shape, templates=templates, api_key=loop.api_key,
                                              cancellation=cancellation)
        except image_generation.ImageError as exc:
            return self._failed(exc.code, ref)
        from app.services.agent_delegation import _through_outage
        # Paid for from here on, whatever becomes of it.
        loop.book_service("image", picture.cost_nanos, service="image")
        with self.lock:
            self.made += 1
        cancellation.raise_if_cancelled()
        try:
            meta = _through_outage(lambda: self._files().save(
                loop.uid, loop.chat_id, raw=picture.data, name=file_name(prompt), mime=picture.mime,
                extraction={"status": "ready", "parts": [], "warnings": []}, cancellation=cancellation,
                extra={"kind": "made_image", "turn_id": loop.turn_id,
                       "origin": {"source": "made", "ref": ref, "caption": prompt[:300]}}), "picture write")
        except FileUnavailable as exc:
            # The store's own words: it is full, or there is none here.
            return {**self._failed("storage", ref), "reason": f"{REASONS['storage']} {exc}", "note": "The user sees no picture."}
        with self.lock:
            self.kept += 1
        loop.outgoing.put_nowait({"type": "resources", "files": [meta]})
        return {"status": "created", "file": meta["id"], "picture": ref, "width": picture.width, "height": picture.height,
                "note": SHOWN}

    @staticmethod
    def _failed(code, ref=None):
        return {"status": "failed", "code": code, "reason": REASONS[code], "note": NOTHING,
                **({"picture": ref} if ref else {})}

    @staticmethod
    def activity(_args, result):
        if not isinstance(result, dict):
            return {}
        fields = {key: result[key] for key in ("picture", "width", "height") if key in result}
        if result.get("status") == "failed":
            fields.update(outcome="failed", code=result["code"])
        elif "error" in result:
            fields["outcome"] = "failed"
        return fields
