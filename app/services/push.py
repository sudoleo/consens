"""Telling an account's devices that a chat is done or waits for its user.

A message says the kind (``KINDS``) and the chat's id, as in its
address ``/app#chat=<id>``, and of one that is done whether changes wait for
the person's click (``LEFT``). Helper questions also carry an opaque key.
No title and no text leave the server; the device
puts in the title it keeps itself (static/js/push-worker.js, docs/ios-app.md).

``tell`` never holds up a run: a few threads of their own read the account's
devices and send, and what they cannot keep up with is dropped. Nothing is
stored and nothing is sent later: a message is news now or not at all. What
the devices were told stays in memory for a day at most, to take it back. A
device that somebody looks at stays silent by itself.

Said once also means once for all devices. While one of the account's pages is
open, a message waits a moment for the word that somebody reads this very chat
there, and is then not sent (``over``). A question answered or an answer read
takes away what other devices still show.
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
from app.services import account_changes, account_language, apns, live_activity, live_board, web_push
from app.services.push_devices import APNS, WEB, FirestorePushDevices

DONE, WAITING, FAILED = "done", "waiting", "failed"
KINDS = frozenset({DONE, WAITING, FAILED})
# Done, and what came of it is only in a copy of the project so far (connect/coordinate.mjs `leaves`).
# Everywhere but in the words on the device it is the same as done.
LEFT = "left"
# Nothing left to say of the chat: what stands there goes. Only for devices that
# said they know it (push-worker.js); others would show it as news.
OVER = "over"
# What a planned task has to tell without a chat to open: it turned itself off
# (planned_news.py), it did not run at its time (also agent_watches._tell_unrun),
# or one of its helpers waits for the person to confirm an account.
TASK_KINDS = frozenset({"off", "model_unavailable", "signed_out", "missed", "undecided", "goes_on", "helper"})
CHAT_RE = re.compile(r"^[\w-]{1,200}$", re.ASCII)
# Whoever sent it is still there: an answer within this time is no news.
SHORT_RUN_SECONDS = 10
# How long a push service keeps it for a device that is off. A question
# (at most 40 minutes open) is over by then.
TTL_SECONDS = {DONE: 86400, LEFT: 86400, FAILED: 86400, WAITING: 1800, OVER: 86400, **dict.fromkeys(TASK_KINDS, 86400)}
TASK_WORDS = {
    "model_unavailable": "A planned task could not run because its model was unavailable. Choose another model under Scheduled.",
    "signed_out": "A planned task could not run. Sign in to Claude on your computer.",
    "off": "A planned task was switched off.", "missed": "A planned task did not run.",
    "undecided": "A planned task did not run. First choose one of the answers in its chat.",
    "goes_on": "A planned task did not run. An answer in its chat is still to continue after a limit.",
    "helper": "A helper of a planned task did not start. First confirm the account it would use.",
}
RETRY_SECONDS = 2
MAX_WAITING = 200
# How long a page has to say that its reader sees it.
SEEN_SECONDS = 2.5

devices = FirestorePushDevices(db_firestore)
_pool = ThreadPoolExecutor(max_workers=3, thread_name_prefix="push")
_room = threading.BoundedSemaphore(MAX_WAITING)
# Accounts without a device, which is most of them: not one read per answer.
_none = TTLCache(maxsize=4096, ttl=600)
_none_lock = threading.Lock()
# Pending notifications are independent per question. Reading a chat clears them all.
_held: dict = {}
_told = TTLCache(maxsize=20000, ttl=account_changes.KEPT_SECONDS)
_said_lock = threading.Lock()


def _forget_old() -> bool:
    with _said_lock:
        _told.expire()
        return bool(_told)


_sweep = account_changes.Sweep(_forget_old)


def enabled() -> bool:
    return bool(web_push.public_key()) or apns.configured()


def known(uid: str) -> None:
    """The account's devices changed: whatever was remembered is over."""
    with _none_lock:
        _none.pop(uid, None)
    live_board.known(uid)


def startable(uid: str) -> dict:
    """The account's iPhones on which a display can begin while the app is
    closed, with the address for that (live_board.py)."""
    if not apns.configured():
        return {}
    with _none_lock:
        if uid in _none:
            return {}
    found = devices.list(uid)
    if not found:
        with _none_lock:
            _none[uid] = True
    return {key: {"token": device["start_token"], "environment": device.get("environment")}
            for key, device in found.items() if device.get("transport") == APNS and device.get("start_token")}


def forget(uid: str) -> None:
    """The account is being deleted."""
    known(uid)
    live_board.forget(uid)
    with _said_lock:
        waiting = [_held.pop(key)[0] for key in list(_held) if key[0] == uid]
        for key in [key for key in _told if key[0] == uid]:
            _told.pop(key, None)
    for timer in waiting:
        timer.cancel()


def tell(uid: str, chat: str, kind: str, question: str = "") -> bool:
    """Send this news in the background; whether anything was begun."""
    if not enabled() or not (kind in TASK_KINDS if not chat else kind in {*KINDS, LEFT} and CHAT_RE.fullmatch(str(chat))):
        return False
    with _none_lock:
        if uid in _none:
            return False
    if not chat:
        # No page shows it by itself, so none can say that somebody reads it.
        return _begin(uid, chat, kind)
    key = (uid, chat, question)
    if question:
        if kind != WAITING or not re.fullmatch("[0-9a-f]{32}", question):
            return False
        with _said_lock:
            if key in _held or question in _told.get((uid, chat), ()):
                return False
    account_changes.changes.news_changed(uid, chat, DONE if kind == LEFT else kind)
    if not account_changes.changes.listening(uid):
        return _begin(uid, chat, kind, question)
    timer = threading.Timer(SEEN_SECONDS, _unseen, key)
    timer.daemon = True
    with _said_lock:
        if len(_held) >= MAX_WAITING and key not in _held:
            logging.warning("Push dropped: too many waiting")
            return False
        before = _held.pop(key, None)
        _held[key] = (timer, kind)
    if before:
        before[0].cancel()
    timer.start()
    return True


def _unseen(uid: str, chat: str, question: str) -> None:
    key = (uid, chat, question)
    with _said_lock:
        held = _held.get(key)
        if not held or held[0] is not threading.current_thread():
            return
        del _held[key]
    _begin(uid, chat, held[1], question)


def over(uid: str, chat: str, question: str = "", *, last: bool = False) -> None:
    """Somebody reads the chat on one of the account's pages, or the question
    in it is answered."""
    if not CHAT_RE.fullmatch(str(chat or "")):
        return
    if not question:
        live_board.seen(uid, chat)
    # The parent's own message has no key. Reading the chat clears every key.
    target = "" if question == "main" else question
    with _said_lock:
        held = [_held.pop(key)[0] for key in list(_held)
                if key[:2] == (uid, chat) and (not question or key[2] == target)]
        told = _told.get((uid, chat), set())
        if question:
            retract = target in told
            told.discard(target)
        else:
            retract = bool(told)
            _told.pop((uid, chat), None)
    for timer in held:
        timer.cancel()
    if not question or last:
        account_changes.changes.news_changed(uid, chat, "")
    if retract:
        _begin(uid, chat, OVER, question)


def _begin(uid: str, chat: str, kind: str, question: str = "") -> bool:
    if not _room.acquire(blocking=False):
        logging.warning("Push dropped: too many waiting")
        return False
    if kind != OVER:
        with _said_lock:
            told = _told.get((uid, chat), set())
            if question and (question in told or len(told) >= MAX_WAITING):
                _room.release()
                return False
            _told[(uid, chat)] = told | {question}
        _sweep.arm()
    try:
        if question:
            _pool.submit(_deliver, uid, chat, kind, question)
        else:
            _pool.submit(_deliver, uid, chat, kind)
    except RuntimeError:
        # The process ends.
        _room.release()
        return False
    return True


def _deliver(uid: str, chat: str, kind: str, question: str = "") -> None:
    try:
        found = devices.list(uid)
        if not found:
            with _none_lock:
                _none[uid] = True
            with _said_lock:
                _told.pop((uid, chat), None)
            account_changes.changes.drop_news(uid, chat)
            return
        for key, device in found.items():
            if _wants(device, kind):
                _one(uid, key, device, chat, kind, question)
    except Exception as exc:  # noqa: BLE001 - news is never worth more than a line
        logging.warning("Push failed category=%s", safe_exception(exc))
    finally:
        _room.release()


def _wants(device: dict, kind: str) -> bool:
    # The iPhone's Live Activity already shows successful answers. Keep
    # the shared completion event for browsers and the other open pages.
    if kind in (DONE, LEFT) and device.get("transport") == APNS:
        return False
    # Scheduled task warnings have no chat. Reading and answering still
    # retract a question even when this device skips the end of the run.
    if kind != OVER:
        return kind not in (DONE, LEFT, FAILED) or not device.get("questions_only")
    # Safari shows a banner for every message, also for one that takes another
    # away: there it goes when the app is next in front.
    return device.get("over") is True and not web_push.shows_every_message(device)


def _withdrawn(uid: str, chat: str, kind: str, question: str) -> bool:
    # A chat can be read during backoff or before we reach the next device.
    if kind not in {*KINDS, LEFT}:
        return False
    with _said_lock:
        return question not in _told.get((uid, chat), ())


def _one(uid: str, key: str, device: dict, chat: str, kind: str, question: str = "") -> None:
    transport = device.get("transport")
    outcome = web_push.REFUSED
    try:
        if _withdrawn(uid, chat, kind, question):
            return
        outcome = _send(transport, key, device, chat, kind, uid, question)
        if outcome == web_push.RETRY:
            time.sleep(RETRY_SECONDS)
            device = devices.list(uid).get(key)
            if not device or not _wants(device, kind) or _withdrawn(uid, chat, kind, question):
                return
            outcome = _send(transport, key, device, chat, kind, uid, question)
        if outcome == web_push.GONE:
            devices.remove(uid, key, expected=device)
    except Exception as exc:  # noqa: BLE001 - the account's other devices still get theirs
        logging.warning("Push to one device failed category=%s", safe_exception(exc))
    logging.info("Push transport=%s kind=%s outcome=%s", transport if transport in (WEB, APNS) else "unknown", kind, outcome)


def _send(transport, key: str, device: dict, chat: str, kind: str, uid: str = "", question: str = "") -> str:
    # One waiting message per question and device. Hashed with the device, so the
    # service cannot tell that two of them hear of the same chat.
    # Devices without withdrawals rely on the next message replacing the last.
    separate = question and question != "main" and transport == WEB and _wants(device, OVER)
    target = f"{key}:{chat}" + (f":{question}" if separate else "")
    topic = base64.urlsafe_b64encode(hashlib.sha256(target.encode()).digest())[:32].decode("ascii")
    # Older workers and the iPhone app can open Scheduled for a missed run.
    wire_kind = "missed" if kind in ("model_unavailable", "signed_out") else DONE if kind == LEFT else kind
    if transport == WEB:
        # A worker that does not know `task` yet says that something was not finished.
        said = {"kind": FAILED, "chat": "", "task": wire_kind} if kind in TASK_KINDS else {"kind": wire_kind, "chat": chat}
        if kind == LEFT:
            said["left"] = True
        elif wire_kind != kind:
            said["reason"] = kind
        if question:
            said["question"] = question
        message = json.dumps(said, separators=(",", ":")).encode()
        return web_push.send(device, message, topic=topic, ttl=TTL_SECONDS[kind])
    if transport == APNS:
        # The app has no words of its own for these: they come along in the account's language.
        words = {"words": i18n.t(TASK_WORDS[kind], account_language.of(uid, db=db_firestore))} if kind in TASK_KINDS else {}
        return apns.send(device, kind=wire_kind, chat=chat, topic=topic, ttl=TTL_SECONDS[kind], **words)
    return web_push.REFUSED


class RunNews:
    """What one Agent run has to tell, from its own frames (routers/agent.py).

    Each question once, the end once. Silent for a chat without an address
    (a temporary one) and for a Watch's run, which has its own messages
    (agent_watches.turn_ended)."""

    def __init__(self, uid: str, chat: str, *, silent: bool = False, name: str = ""):
        self.uid, self.chat, self.silent, self.name = uid, chat, silent, name
        self.began = time.monotonic()
        self.over = False
        self._asked: set = set()
        self.waits = False
        # What a phone's Lock Screen shows of it, from the first frame on: a
        # repeated request makes a RunNews as well, but never a run.
        self.live = None

    def frame(self, kind: str, data) -> None:
        if self.silent or self.over or not isinstance(data, dict):
            return
        self.live = self.live or live_activity.Run(self.uid, self.chat, self.name)
        if kind == "hold":
            hold = data.get("hold")
            self.live.say(live_activity.WAITING if isinstance(hold, dict) else live_activity.WORKING)
            if isinstance(hold, dict) and hold.get("id") not in self._asked:
                self._asked.add(hold.get("id"))
                self.waits = True
                tell(self.uid, self.chat, WAITING)
            elif not isinstance(hold, dict):
                self._answered()
        elif kind in ("handover", "final"):
            until = (data.get("bookmark_meta") or {}).get("snooze_until") or 0
            turn = data.get("turn") if isinstance(data.get("turn"), dict) else {}
            # It ended with questions: the user is needed (agent_questions.py).
            news = WAITING if (turn.get("open_questions") or {}).get("ids") else DONE
            self._ended(None if until > time.time() * 1000 else news)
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
        if time.monotonic() - self.began < SHORT_RUN_SECONDS:
            news = None
        self.live.end(DONE if news == WAITING else news or "")
        if news:
            tell(self.uid, self.chat, news)
        else:
            self._answered()

    def _answered(self) -> None:
        if self.waits:
            self.waits = False
            over(self.uid, self.chat)
