"""Pictures for a chat on the user's own computer, made by the image model of
consens (docs/connect.md "Bilder"; image_generation.py).

The user allows it by naming @Image in one message, and only for the answer to
that: ``allow`` notes it when the browser's message passes, and without that
note nothing the computer asks for starts. So neither the agent there nor
another program with the computer's token can spend the day's allowance.

Description, templates and picture stay in this process's memory, until the
computer has the picture, its answer is over or KEEP_SECONDS have passed.
Database and logs get the booking, never a word or a pixel of the content.

The process has 512 MB: MOST_HELD pictures are here at a time, and their
templates take at most TEMPLATE_BYTES together.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import logging
import re
import threading
import time
from typing import Callable

from fastapi import HTTPException

from app.core.observability import safe_exception
from app.services import image_generation
from app.services.agent_background import AgentShuttingDown, agent_background
from app.services.agent_budget_config import micro_eur
from app.services.agent_costs import service_usage
from app.services.agent_images import CALLS_PER_MESSAGE, IMAGES_PER_MESSAGE
from app.services.connect_review import book
from app.services.image_generation import ImageError, Picture
from app.services.llm.provider_runtime import ProviderCancellation, ProviderCancelled

PICTURE_ID = re.compile(r"[0-9a-f]{32}")
ALLOWED_SECONDS = 60 * 60
KEEP_SECONDS = 10 * 60
# Between two templates of one picture.
GIVE_SECONDS = 2 * 60
MOST_HELD = 8
MOST_OF_ONE = 4
TEMPLATE_BYTES = 24_000_000
# Per account; those of answers that are over go first, then the oldest.
MOST_ALLOWANCES = 20
PLACE = "connect-image"


@dataclass
class Allowance:
    until: float
    # Puts one picture on the day's allowance: False when its id was used before.
    reserve: Callable[[str], bool]
    # What is left of the day, in micro-euros.
    remaining: Callable[[], int]
    api_key: str
    repository: object
    over: bool = False
    asked: set = field(default_factory=set)
    made: int = 0


class Making:
    """One picture. ``state``: waiting (for templates), working, made or failed (``code``)."""

    def __init__(self, uid, device_id, picture_id, run, prompt, shape, templates):
        self.uid, self.device_id, self.id, self.run = uid, device_id, picture_id, run
        self.prompt, self.shape, self.templates = prompt, shape, [None] * templates
        self.cancellation = ProviderCancellation()
        self.state, self.code, self.why = "waiting", "", "cancelled"
        # Its price is held on the day's allowance (Allowance.reserve).
        self.reserved = False
        self.picture: Picture | None = None
        self.timer: threading.Timer | None = None

    @property
    def key(self):
        return self.uid, self.device_id, self.id

    @property
    def over(self):
        return self.state in {"made", "failed"}

    @property
    def held(self):
        return sum(len(raw) for raw in self.templates if raw)

    def interrupt(self, _error=None):
        self.why = "interrupted"
        self.cancellation.cancel()

    def shown(self) -> dict:
        shape = self.shape if self.shape or self.state == "waiting" else "1:1"
        size = image_generation.SHAPES.get(shape)
        return {"state": self.state, **({"code": self.code} if self.code else {}),
                **({"width": size[0], "height": size[1]} if size else {})}


class ConnectImages:
    def __init__(self, *, background=agent_background, clock=time.monotonic):
        self._background, self._clock = background, clock
        self._lock = threading.Lock()
        self._allowed: dict[tuple[str, str, str], Allowance] = {}
        self._pictures: dict[tuple[str, str, str], Making] = {}

    # --- What the user allowed -----------------------------------------------

    def allow(self, uid, device_id, run, *, reserve, remaining, api_key, repository) -> bool:
        """False when this message was here before, its answer over or not:
        sending it again allows nothing more."""
        now, key = self._clock(), (uid, device_id, run)
        with self._lock:
            for old in [old for old, one in self._allowed.items() if one.until <= now]:
                del self._allowed[old]
            if key in self._allowed:
                return False
            own = [known for known in self._allowed if known[0] == uid]
            if len(own) >= MOST_ALLOWANCES:
                del self._allowed[next((known for known in own if self._allowed[known].over), own[0])]
            self._allowed[key] = Allowance(now + ALLOWED_SECONDS, reserve, remaining, api_key, repository)
        return True

    def withdraw(self, uid, device_id, run, *, over=False) -> None:
        """The message did not begin an answer and may come again, or its
        answer is ``over``: then nothing starts under it any more."""
        with self._lock:
            if not over:
                self._allowed.pop((uid, device_id, run), None)
            elif allowance := self._allowed.get((uid, device_id, run)):
                allowance.over = True
            some = [one for one in self._pictures.values() if (one.uid, one.device_id, one.run) == (uid, device_id, run)]
        for making in some:
            self.forget(making)

    def drop(self, uid, device_id="") -> None:
        """A computer that is no longer connected, or all of an account."""
        def gone(key):
            return key[0] == uid and device_id in ("", key[1])

        with self._lock:
            for key in [key for key in self._allowed if gone(key)]:
                del self._allowed[key]
            dropped = [one for key, one in self._pictures.items() if gone(key)]
        for making in dropped:
            self.forget(making)

    # --- What the computer asks for ---------------------------------------------

    def find(self, uid, device_id, picture_id) -> Making | None:
        with self._lock:
            return self._pictures.get((uid, device_id, picture_id))

    def begin(self, uid, device_id, picture_id, *, run, prompt, shape, templates) -> Making | str:
        """The picture, or the code of why there is none. Asked for again it is
        the same one."""
        key, now = (uid, device_id, picture_id), self._clock()
        with self._lock:
            known = self._pictures.get(key)
            if known is not None:
                return known
            allowance = self._allowed.get((uid, device_id, run))
            if allowance is None or allowance.over or allowance.until <= now:
                return "not_allowed"
            if picture_id in allowance.asked:
                return "interrupted"
            of_run = [one for one in self._pictures.values() if one.run == run and one.key[:2] == key[:2]]
            open_now = [one for one in self._pictures.values() if one.uid == uid and not one.over]
            if allowance.made + sum(not one.over for one in of_run) >= IMAGES_PER_MESSAGE:
                return "limit"
            if len(allowance.asked) >= CALLS_PER_MESSAGE:
                return "calls"
            if len(self._pictures) >= MOST_HELD or len(open_now) >= MOST_OF_ONE:
                return "busy"
            allowance.asked.add(picture_id)
            making = self._pictures[key] = Making(uid, device_id, picture_id, run, prompt, shape, templates)
            ahead = sum(not one.reserved for one in open_now) + 1
        self._keep(making, GIVE_SECONDS)
        code = self._short(allowance, ahead)
        if code:
            self.fail(making, code)
        elif not templates:
            self._start(making, allowance)
        return making

    def give(self, making, index, raw) -> None:
        """One template. With the last one the work begins. ImageError where it
        is no picture or there is no room for it."""
        small = image_generation.template(raw)
        with self._lock:
            if making.state != "waiting" or making.templates[index] is not None:
                return
            if sum(one.held for one in self._pictures.values()) + len(small) > TEMPLATE_BYTES:
                raise ImageError("busy")
            making.templates[index] = small
            if index == 0 and not making.shape:
                making.shape = image_generation.shape_of(None, [small])
            whole = None not in making.templates
            allowance = self._allowed.get((making.uid, making.device_id, making.run))
        if not whole:
            self._keep(making, GIVE_SECONDS)
        elif allowance is None or allowance.over:
            self.fail(making, "not_allowed")
        else:
            self._start(making, allowance)

    def forget(self, making) -> None:
        """The computer has it, or nobody wants it any more: ends the work and
        clears the content."""
        with self._lock:
            if self._pictures.get(making.key) is making:
                del self._pictures[making.key]
        if making.timer:
            making.timer.cancel()
        making.cancellation.cancel()
        if making.over:
            making.picture, making.templates, making.prompt = None, [], ""

    def _keep(self, making, seconds):
        if making.timer:
            making.timer.cancel()
        making.timer = threading.Timer(seconds, self.forget, (making,))
        # The process never waits for it: the memory it clears ends with it.
        making.timer.daemon, making.timer.name = True, "connect-image-keep"
        making.timer.start()

    @staticmethod
    def _short(allowance, ahead) -> str:
        """Whether the day has no room for ``ahead`` more: this one and those
        that hold no place on it yet."""
        try:
            left = allowance.remaining()
        except Exception as exc:
            logging.warning("Connect image allowance unavailable category=%s", safe_exception(exc))
            return "unavailable"
        return "allowance_reached" if left < ahead * micro_eur(image_generation.NEEDED_NANOS) else ""

    # --- The work ----------------------------------------------------------------

    def _start(self, making, allowance):
        with self._lock:
            if making.state != "waiting":
                return
            making.state = "working"
        # The provider's own limit ends it long before.
        self._keep(making, KEEP_SECONDS)
        try:
            self._background.start(
                uid=making.uid, chat_id=PLACE, request_id=f"{making.device_id}:{making.id}", turn_id=making.id,
                target=lambda: self._run(making, allowance), cancel=making.cancellation.cancel, interrupt=making.interrupt)
        except Exception as exc:
            if not isinstance(exc, AgentShuttingDown):
                logging.warning("Connect image not started category=%s", safe_exception(exc))
            self.fail(making, "interrupted" if isinstance(exc, AgentShuttingDown) else "busy")

    def fail(self, making, code):
        with self._lock:
            making.templates, making.prompt = [], ""
            making.code, making.state = code, "failed"
        self._ended(making)

    def _ended(self, making):
        with self._lock:
            wanted = self._pictures.get(making.key) is making
        if wanted:
            self._keep(making, KEEP_SECONDS)
        else:
            self.forget(making)

    def _run(self, making, allowance):
        code = "failed"
        try:
            made = self._make(making, allowance)
            if isinstance(made, Picture):
                with self._lock:
                    allowance.made += 1
                    making.templates, making.prompt = [], ""
                    making.picture, making.state, code = made, "made", ""
                self._ended(making)
            else:
                code = made
        finally:
            if code:
                self.fail(making, code)

    def _make(self, making, allowance) -> Picture | str:
        repository, usage_key = allowance.repository, f"connect-image:{making.device_id}:{making.id}"
        try:
            if not allowance.reserve(usage_key):
                return "interrupted"
            making.reserved = True
        except HTTPException as exc:
            return {403: "allowance_reached", 409: "interrupted"}.get(exc.status_code, "busy")
        except Exception as exc:
            logging.warning("Connect image reservation failed category=%s", safe_exception(exc))
            return "busy"
        try:
            repository.consume(making.uid, usage_key)
        except Exception as exc:
            logging.warning("Connect image start failed category=%s", safe_exception(exc))
            try:
                repository.release(making.uid, usage_key)
            except Exception as failed:
                logging.warning("Connect image release failed category=%s", safe_exception(failed))
            return "busy"
        made, cost = "failed", 0
        try:
            making.cancellation.raise_if_cancelled()
            made = image_generation.create(making.prompt, shape=making.shape or "1:1", templates=making.templates,
                                           api_key=allowance.api_key, cancellation=making.cancellation)
            cost = made.cost_nanos
        except ImageError as exc:
            made = exc.code
        except ProviderCancelled:
            made = making.why
        except Exception as exc:
            logging.warning("Connect image failed category=%s", safe_exception(exc))
        # First the account, then the computer: who sees the picture sees what it cost.
        book(repository, making.uid, usage_key, "image", 0, service_usage(cost), what="image")
        return made


connect_images = ConnectImages()
