"""Telling an account's devices that a chat is done or waits for its user.

A message says two things: the kind (``KINDS``) and the chat's id, as in its
address ``/app#chat=<id>``. No title and no text leave the server; the device
puts in the title it keeps itself (static/js/push-worker.js, docs/ios-app.md).

``tell`` never holds up a run: a few threads of their own read the account's
devices and send, and what they cannot keep up with is dropped. Nothing is
stored and nothing is sent later: a message is news now or not at all. A
device that somebody looks at stays silent by itself.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from cachetools import TTLCache

from app.core import i18n
from app.core.observability import safe_exception
from app.core.security import db_firestore
from app.services import account_language, apns, live_activity, web_push
from app.services.push_devices import APNS, WEB, FirestorePushDevices

DONE, WAITING, FAILED = "done", "waiting", "failed"
KINDS = frozenset({DONE, WAITING, FAILED})
# What a task on the user's computer has to tell without a chat to open
# (planned_news.py): it turned itself off, or its one time passed.
TASK_KINDS = frozenset({"off", "missed"})
CHAT_RE = re.compile(r"^[\w-]{1,200}$", re.ASCII)
# Whoever sent it is still there: an answer within this time is no news.
SHORT_RUN_SECONDS = 10
# How long a push service keeps it for a device that is off. A question
# (at most 40 minutes open) is over by then.
TTL_SECONDS = {DONE: 86400, FAILED: 86400, WAITING: 1800, "off": 86400, "missed": 86400}
TASK_WORDS = {"off": "A planned task was switched off.", "missed": "A planned task did not run."}
RETRY_SECONDS = 2
MAX_WAITING = 200

devices = FirestorePushDevices(db_firestore)
_pool = ThreadPoolExecutor(max_workers=3, thread_name_prefix="push")
_room = threading.BoundedSemaphore(MAX_WAITING)
# Accounts without a device, which is most of them: not one read per answer.
_none = TTLCache(maxsize=4096, ttl=600)
_none_lock = threading.Lock()


def enabled() -> bool:
    return bool(web_push.public_key()) or apns.configured()


def known(uid: str) -> None:
    """The account's devices changed: whatever was remembered is over."""
    with _none_lock:
        _none.pop(uid, None)


def tell(uid: str, chat: str, kind: str) -> bool:
    """Send this news in the background; whether anything was begun."""
    if not enabled() or not (kind in TASK_KINDS if not chat else kind in KINDS and CHAT_RE.fullmatch(str(chat))):
        return False
    with _none_lock:
        if uid in _none:
            return False
    if not _room.acquire(blocking=False):
        logging.warning("Push dropped: too many waiting")
        return False
    try:
        _pool.submit(_deliver, uid, chat, kind)
    except RuntimeError:
        # The process ends.
        _room.release()
        return False
    return True


def _deliver(uid: str, chat: str, kind: str) -> None:
    try:
        found = devices.list(uid)
        if not found:
            with _none_lock:
                _none[uid] = True
            return
        for key, device in found.items():
            _one(uid, key, device, chat, kind)
    except Exception as exc:  # noqa: BLE001 - news is never worth more than a line
        logging.warning("Push failed category=%s", safe_exception(exc))
    finally:
        _room.release()


def _one(uid: str, key: str, device: dict, chat: str, kind: str) -> None:
    transport = device.get("transport")
    outcome = web_push.REFUSED
    try:
        outcome = _send(transport, key, device, chat, kind, uid)
        if outcome == web_push.RETRY:
            time.sleep(RETRY_SECONDS)
            if key not in devices.list(uid):
                # Signed off, or on for another account, in the meantime.
                return
            outcome = _send(transport, key, device, chat, kind, uid)
        if outcome == web_push.GONE:
            devices.remove(uid, key)
    except Exception as exc:  # noqa: BLE001 - the account's other devices still get theirs
        logging.warning("Push to one device failed category=%s", safe_exception(exc))
    logging.info("Push transport=%s kind=%s outcome=%s", transport if transport in (WEB, APNS) else "unknown", kind, outcome)


def _send(transport, key: str, device: dict, chat: str, kind: str, uid: str = "") -> str:
    # One waiting message per chat and device. Hashed with the device, so the
    # service cannot tell that two of them hear of the same chat.
    topic = base64.urlsafe_b64encode(hashlib.sha256(f"{key}:{chat}".encode()).digest())[:32].decode("ascii")
    if transport == WEB:
        # A worker that does not know `task` yet says that something was not finished.
        said = {"kind": FAILED, "chat": "", "task": kind} if kind in TASK_KINDS else {"kind": kind, "chat": chat}
        message = json.dumps(said, separators=(",", ":")).encode()
        return web_push.send(device, message, topic=topic, ttl=TTL_SECONDS[kind])
    if transport == APNS:
        # The app has no words of its own for these: they come along in the account's language.
        words = {"words": i18n.t(TASK_WORDS[kind], account_language.of(uid, db=db_firestore))} if kind in TASK_KINDS else {}
        return apns.send(device, kind=kind, chat=chat, topic=topic, ttl=TTL_SECONDS[kind], **words)
    return web_push.REFUSED


class RunNews:
    """What one Agent run has to tell, from its own frames (routers/agent.py).

    Each question once, the end once. Silent for a chat without an address
    (a temporary one) and for a Watch's run, which has its own messages
    (agent_watches.turn_ended)."""

    def __init__(self, uid: str, chat: str, *, silent: bool = False):
        self.uid, self.chat, self.silent = uid, chat, silent
        self.began = time.monotonic()
        self.over = False
        self._asked: set = set()
        # What a phone's Lock Screen shows of it, from the first frame on: a
        # repeated request makes a RunNews as well, but never a run.
        self.live = None

    def frame(self, kind: str, data) -> None:
        if self.silent or self.over or not isinstance(data, dict):
            return
        self.live = self.live or live_activity.Run(self.uid, self.chat)
        if kind == "hold":
            hold = data.get("hold")
            self.live.say(live_activity.WAITING if isinstance(hold, dict) else live_activity.WORKING)
            if isinstance(hold, dict) and hold.get("id") not in self._asked:
                self._asked.add(hold.get("id"))
                tell(self.uid, self.chat, WAITING)
        elif kind in ("handover", "final"):
            self._ended(DONE)
        elif kind == "error":
            # A Stop is no news to whoever pressed it.
            self._ended(None if data.get("code") == "cancelled" else FAILED)
        else:
            self.live.say()

    def close(self) -> None:
        """The run's thread is done, with or without a last frame."""
        if self.live:
            self.live.end()

    def _ended(self, news) -> None:
        self.over = True
        self.live.end()
        if news and time.monotonic() - self.began >= SHORT_RUN_SECONDS:
            tell(self.uid, self.chat, news)
