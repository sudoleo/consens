"""Mails and Telegram messages about tasks at set times on the user's own
computer (docs/connect.md "Über das eigene Abo planen").

The program there runs them and tells what its notifications tell: the chat's
id and one word (routers/connect.py ``_news``). With it comes ``task``: which
run it was, so that a word said twice is one message, and whether the user
wants a mail or a Telegram message for this task. Neither its name nor its
answer comes here, so the message says that it ran and where to read it.
"""
from __future__ import annotations

import logging
import re
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

from app.core.observability import safe_exception
from app.core.rate_limit import ApiUidRateLimitExceeded, api_uid_limiter
from app.core.security import db_firestore
from app.services import notification_outbox as outbox

# A question is over after 40 minutes (connect/holds.mjs).
WITHIN = {"waiting": timedelta(minutes=35)}
USUAL = timedelta(hours=12)
PER_DAY = 100
MAX_WAITING = 200
_RUN = re.compile(r"[0-9a-f]{32}")
_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="planned-news")
_room = threading.BoundedSemaphore(MAX_WAITING)


def task_of(message: dict) -> dict | None:
    """``task`` of a word from a computer, or None for an ordinary answer."""
    task = message.get("task")
    if not isinstance(task, dict) or not isinstance(task.get("run"), str) or not _RUN.fullmatch(task["run"]):
        return None
    channels = [channel for channel, key in ((outbox.CHANNEL_EMAIL, "mail"), (outbox.CHANNEL_TELEGRAM, "telegram"))
                if task.get(key) is True]
    return {"run": task["run"], "channels": channels}


def write(uid: str, device_id: str, chat: str, said: str, task: dict) -> bool:
    """Put the messages in the outbox, in the background; whether any was begun."""
    if not task["channels"]:
        return False
    try:
        api_uid_limiter.check(uid, "planned_mail", PER_DAY, window_seconds=86400)
    except ApiUidRateLimitExceeded:
        return False
    if not _room.acquire(blocking=False):
        logging.warning("Planned news dropped: too many waiting")
        return False
    try:
        _pool.submit(_stage, uid, device_id, chat, said, task)
    except RuntimeError:
        # The process ends.
        _room.release()
        return False
    return True


def _stage(uid: str, device_id: str, chat: str, said: str, task: dict) -> None:
    from app.services import watch_scheduler
    try:
        for channel in task["channels"]:
            outbox.stage_once(db_firestore, outbox.planned_item(
                uid=uid, device_id=device_id, chat=chat, said=said, run_id=task["run"], channel=channel,
                now=outbox.utcnow(), deliver_within=WITHIN.get(said, USUAL)))
        watch_scheduler.wake_watch_scheduler()
    except Exception as exc:  # noqa: BLE001 - the answer stands, only its message is missing
        logging.warning("Planned news failed category=%s", safe_exception(exc))
    finally:
        _room.release()
