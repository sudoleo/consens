"""A running answer on the iPhone's Lock Screen and in its Dynamic Island, for
apps that show each run by itself (docs/ios-app.md, "Live-Anzeige"). What the
one display for all runs says is live_board.py's; it hears of a run here.

The phone gives each of these displays an address of its own. It is kept in
memory beside the run it shows, never in the database: the run lives in this
process as well, and both are gone with it. A message says one word, whether
the Agent works or waits, and names no chat.

A display must never go on claiming what it cannot know. Each message
therefore says until when it holds, the run repeats it before that, and the
end of a run, whatever it is, takes the display away.
"""

from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from functools import partial

from app.core.observability import safe_exception
from app.services import apns, live_board
from app.services.web_push import GONE, RETRY

WORKING, WAITING = live_board.WORKING, live_board.WAITING
STALE_SECONDS = 15 * 60
REPEAT_SECONDS = 10 * 60
# How often a run that says nothing is looked at.
LOOK_SECONDS = 60
RETRY_SECONDS = 2
# Phones and iPads of one account that show the same chat.
MAX_ADDRESSES = 5

_lock = threading.Lock()
_runs: dict[tuple[str, str], "Run"] = {}
_watching = False
# One thread: an end never overtakes what was said before it.
_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="live-activity")


class Run:
    """What the displays of one running answer say."""

    def __init__(self, uid: str, chat: str, name: str = ""):
        self.key = (uid, chat)
        self.name = name
        self.state = WORKING
        self.said_at = time.monotonic()
        self.addresses: dict[str, dict] = {}
        with _lock:
            _runs[self.key] = self
        self.since = time.time()
        live_board.running(uid, chat, WORKING, self.since, name)
        _watch()

    def say(self, state: str | None = None) -> None:
        """The run goes on, in this state (the same as before without one)."""
        now = time.monotonic()
        with _lock:
            news = state is not None and state != self.state
            if not news and now - self.said_at < REPEAT_SECONDS:
                return
            self.state, self.said_at = state or self.state, now
            to, said = list(self.addresses.values()), self.state
            last = _runs.get(self.key) is self
        if news and last:
            live_board.running(*self.key, said, self.since, self.name)
        self._send(to, "update", said, urgent=news)

    def end(self, how: str = "") -> None:
        """``how`` it ended (live_board.ended)."""
        with _lock:
            # Its chat may have the next run already.
            last = _runs.get(self.key) is self
            if last:
                del _runs[self.key]
            to, said = list(self.addresses.values()), self.state
            self.addresses = {}
        if last:
            live_board.ended(*self.key, how)
        self._send(to, "end", said, urgent=True)

    def _send(self, to: list[dict], event: str, state: str, *, urgent: bool) -> None:
        for device in to:
            try:
                _pool.submit(self._one, device, event, state, urgent)
            except RuntimeError:
                return  # The process ends.

    def _one(self, device: dict, event: str, state: str, urgent: bool) -> None:
        try:
            say = partial(apns.send_live, device, event=event, content={"state": state}, stale=STALE_SECONDS, urgent=urgent)
            outcome = say()
            if outcome == RETRY:
                time.sleep(RETRY_SECONDS)
                outcome = say()
            if outcome == GONE:
                with _lock:
                    self.addresses.pop(device["token"], None)
            logging.info("Live activity event=%s outcome=%s", event, outcome)
        except Exception as exc:  # noqa: BLE001 - the answer does not wait for its display
            logging.warning("Live activity failed category=%s", safe_exception(exc))


def _repeat() -> None:
    """Runs that say nothing for long, one that waits for its user above all."""
    with _lock:
        runs = list(_runs.values())
    for run in runs:
        run.say()


def _watch() -> None:
    """One thread for all runs, as long as there are any."""
    global _watching
    with _lock:
        if _watching:
            return
        _watching = True
    threading.Thread(target=_watched, name="live-activity-repeat", daemon=True).start()


def _watched() -> None:
    global _watching
    while True:
        time.sleep(LOOK_SECONDS)
        with _lock:
            if not _runs:
                _watching = False
                return
        _repeat()


def follow(uid: str, chat: str, device: dict) -> bool:
    """Tell this display from now on. False without a run to tell of, and the
    phone takes the display away again."""
    with _lock:
        run = _runs.get((uid, chat))
        if run is None:
            return False
        if device["token"] not in run.addresses and len(run.addresses) >= MAX_ADDRESSES:
            del run.addresses[next(iter(run.addresses))]
        run.addresses[device["token"]] = device
        state = run.state
    # Also the phone's proof that messages reach it: until then its display
    # holds for a minute only.
    run._send([device], "update", state, urgent=True)
    return True
