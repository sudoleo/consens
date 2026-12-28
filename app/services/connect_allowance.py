"""Which answers on the users' computers may do something at consens beside
their line, for what a message allows and no more than that (connect_memory.py,
connect_chats.py). Process memory only: after a restart nothing is allowed
until the next message.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import threading
import time

# An answer on the user's computer can work for hours.
ALLOWED_SECONDS = 6 * 60 * 60
# Per account; those of answers that are over go first, then the oldest.
MOST_ALLOWANCES = 60


@dataclass
class Allowance:
    until: float
    over: bool = False
    # The ids of the calls that count already, and how much each did.
    counted: dict = field(default_factory=dict)


class Allowances:
    """The computer's token alone allows nothing: ``allow`` notes that the
    browser of the account sent a message there that may."""

    def __init__(self, *, clock=time.monotonic):
        self._clock = clock
        self._lock = threading.Lock()
        self._allowed: dict[tuple[str, str, str], Allowance] = {}

    def allow(self, uid, device_id, run) -> bool:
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
            self._allowed[key] = Allowance(now + ALLOWED_SECONDS)
        return True

    def withdraw(self, uid, device_id, run, *, over=False) -> None:
        """The message did not begin an answer and may come again, or its
        answer is ``over``: then nothing is done under it any more."""
        with self._lock:
            if not over:
                self._allowed.pop((uid, device_id, run), None)
            elif allowance := self._allowed.get((uid, device_id, run)):
                allowance.over = True

    def drop(self, uid, device_id="") -> None:
        """A computer that is no longer connected, or all of an account."""
        with self._lock:
            for key in [key for key in self._allowed if key[0] == uid and device_id in ("", key[1])]:
                del self._allowed[key]

    def _open(self, key) -> Allowance | None:
        with self._lock:
            allowance = self._allowed.get(key)
            return allowance if allowance and not allowance.over and allowance.until > self._clock() else None
