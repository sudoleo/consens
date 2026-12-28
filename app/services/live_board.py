"""All running answers of an account in one display on the iPhone's Lock Screen
and in its Dynamic Island: the chats by name, and whether each works, waits for
the user or is done (docs/ios-app.md, "Live-Anzeige").

Two sides tell of runs: this process of its own (live_activity.Run) and the
user's computers of theirs (routers/connect.py, ``live``), each time with all
they have. What stands here is the ids of chats, the beginning of their names
and addresses at Apple, and nothing that is said in a chat. It lives in memory
beside the runs and nowhere else, and no name goes into a log.

The app may be closed, so the display is started by a push as well. iOS then
wakes the app, which hands in the display's own address. A display must never
go on claiming what nobody knows any more: each message says until when it
holds, a computer that is gone takes its runs with it, and the end of the last
run ends the display.

Every display has a key, made by whoever began it. The app names it whenever
it opens or iOS gives the display another address (``answer``), so one that
missed its messages goes on, and one nobody knows is taken away.

One thread does all of it, so nothing overtakes what was said before, and
nothing waits in it: what Apple did not take is due again later.
"""

from __future__ import annotations

import hashlib
import logging
import re
import secrets
import threading
import time
import unicodedata
from dataclasses import dataclass, field, replace

from cachetools import TTLCache

from app.core.observability import safe_exception
from app.services import apns
from app.services.web_push import GONE, RETRY, SENT

WORKING, WAITING, DONE, FAILED = "working", "waiting", "done", "failed"
ACTIVE = (WORKING, WAITING)
OF_COMPUTERS = re.compile(r"[0-9a-f]{32}")
KEY_RE = re.compile(r"[A-Za-z0-9_-]{43}")

# Whoever sent it is still there: a push starts no display for a short run.
START_AFTER = 10
# Several changes at once are one message, and only what the user has to see
# goes out right after. Apple budgets urgent messages.
GATHER, CALM = 2, 15
STALE_SECONDS = 15 * 60
REPEAT_SECONDS = 10 * 60
# What a started display claims before the app has handed in its address.
UNANSWERED_STALE = 3 * 60
# All is over: this long the display stays for the next run, which then needs no
# new one, and so long after the last end it still stands on the Lock Screen.
STAYS_SECONDS = 5 * 60
KEPT_SECONDS = 30 * 60
# A computer that lost its line usually is back within seconds.
AWAY_SECONDS = 90
# iOS ends a display after eight hours.
LIFE_SECONDS = 8 * 3600 - 15 * 60
# Nobody answered a start. The phone was out of reach until Apple gave up, so it
# gets one more. Or the person closed the app for good and iOS does not wake it:
# then a display stands there without an address, and a third would only pile up.
LOST_SECONDS = 20 * 60
MOST_LOST = 2
# A run nobody ended, and one that is done and was never looked at.
LONGEST_RUN, LONGEST_DONE = 24 * 3600, 4 * 3600
# Apple was out of reach: again after this, then twice as long each time.
RETRY_SECONDS, LONGEST_RETRY = 5, 5 * 60
MOST_ENDS = 8
MAX_RUNS = 200
# As many as fit on a Lock Screen, and one more for a phone with room. The rest
# is a number. With these two a message stays far below Apple's 4 KB.
MAX_CHATS = 5
NAME_CHARS = 40
# What the user has to know first.
ORDER = (WAITING, FAILED, WORKING, DONE)
# Two of these signs make a flag.
FLAGS = "".join(map(chr, range(0x1F1E6, 0x1F200)))
MAX_DISPLAYS = 10
# A run being prepared read its chat before it was named, and says the old name after.
NAMED_SECONDS = 2 * 60


def _now() -> float:
    return time.monotonic()


@dataclass
class Shown:
    """One run. ``source``: the computer it runs on, "" for this process."""

    state: str
    since: float
    source: str = ""
    # It began by itself, so it starts no display before it needs the user.
    quiet: bool = False
    name: str = ""
    began: float = field(default_factory=_now)
    # Since when it is in this state.
    at: float = field(default_factory=_now)

    def turned(self, state: str) -> "Shown":
        return replace(self, state=state, at=_now())


class Again:
    """How long to wait after another try Apple did not take."""

    tries: int = 0
    next_at: float = 0.0

    def failed(self) -> None:
        self.next_at = _now() + min(RETRY_SECONDS * 2 ** self.tries, LONGEST_RETRY)
        self.tries += 1


@dataclass
class Display(Again):
    key: str  # hashed, as in ``_started``
    token: str
    environment: str
    since: float = field(default_factory=_now)
    said: dict | None = None
    said_at: float = 0.0


@dataclass
class Ending(Again):
    """The last message of a display, until Apple has it."""

    display: Display
    said: dict
    # Until when it stays on the Lock Screen.
    until: float


@dataclass
class Started(Again):
    """A display and whose it is, from the start to the end of its board."""

    uid: str
    phone: str
    at: float = field(default_factory=_now)
    answered: bool = False
    # What the push carries, until Apple has it: the same again makes no second display.
    unsent: str = ""


@dataclass
class Board:
    runs: dict[str, Shown] = field(default_factory=dict)
    # By the phone's id (push_devices.device_id).
    displays: dict[str, Display] = field(default_factory=dict)
    # The phones that can be started: {id: {"token", "environment"}}, None before they were read.
    phones: dict | None = None
    # Phones that had their display: swiped away, it does not come back by itself.
    # Until the app hands in an address, ``_started`` knows of it.
    had: set = field(default_factory=set)
    # Computers without a line, since when.
    away: dict[str, float] = field(default_factory=dict)
    over_at: float | None = None
    due: float = 0.0


_lock = threading.Lock()
_wake = threading.Condition(_lock)
_boards: dict[str, Board] = {}
# By the SHA-256 of the display's key.
_started: dict[str, Started] = {}
_endings: list[Ending] = []
_named = TTLCache(maxsize=4096, ttl=NAMED_SECONDS, timer=_now)
_working = _busy = _closing = False


def _push():
    from app.services import push  # it tells this module of what was read
    return push


# --- What is told ----------------------------------------------------------------


def _touch(board: Board, after: float = GATHER) -> None:
    board.due = min(board.due, _now() + after)
    _start_thread()
    _wake.notify_all()


def _board(uid: str) -> Board:
    board = _boards.get(uid)
    if board is None:
        board = _boards[uid] = Board(due=_now() + GATHER)
    return board


def _joins(text: str, at: int) -> bool:
    """Whether a cut here would go through one sign: an accent, a flag, an emoji of several."""
    after, before = text[at], text[at - 1]
    if unicodedata.category(after)[0] == "M" or "\u200d" in (after, before) or "\U0001f3fb" <= after <= "\U0001f3ff":
        return True
    flags = len(text[:at]) - len(text[:at].rstrip(FLAGS))
    return after in FLAGS and flags % 2 == 1


def short_name(value: object) -> str:
    """The beginning of a chat's name, for one line. "" without one, and the app has a word for that."""
    # Nothing that cannot be seen, turns the writing round or is no valid text (half an emoji).
    # What comes from a computer can be of any length.
    kept = (sign for sign in str(value or "")[:NAME_CHARS * 8] if sign.isspace() or sign == "\u200d" or unicodedata.category(sign)[0] != "C")
    text = " ".join("".join(kept).split())
    if len(text) <= NAME_CHARS:
        return text
    at = NAME_CHARS - 1
    while at and _joins(text, at):
        at -= 1
    return text[:at or NAME_CHARS - 1].rstrip() + "…"


def running(uid: str, chat: str, state: str, since: float, name: str = "") -> None:
    """A run of this process works or waits."""
    if not apns.configured():
        return
    with _lock:
        board = _board(uid)
        before = board.runs.get(chat)
        if before and not before.source and before.state == state:
            return
        if before or len(board.runs) < MAX_RUNS:
            board.runs[chat] = before.turned(state) if before and before.state in ACTIVE else Shown(state, since, name=_named.get((uid, chat)) or short_name(name))
            _touch(board)


def named(uid: str, chat: str, name: str) -> None:
    """A chat kept here has another name."""
    if not apns.configured():
        return
    name = short_name(name)
    with _lock:
        _named[(uid, chat)] = name
        board = _boards.get(uid)
        run = board.runs.get(chat) if board else None
        if run and run.name != name:
            board.runs[chat] = replace(run, name=name)
            _touch(board)


def ended(uid: str, chat: str, how: str = "") -> None:
    """``how``: DONE or FAILED, "" where the user knows it already."""
    with _lock:
        board = _boards.get(uid)
        run = board.runs.get(chat) if board else None
        if run is None or run.source or run.state not in ACTIVE:
            return
        if how in (DONE, FAILED):
            board.runs[chat] = run.turned(how)
        else:
            del board.runs[chat]
        _touch(board)


def seen(uid: str, chat: str) -> None:
    """Somebody reads the chat: how it ended is no news any more."""
    with _lock:
        board = _boards.get(uid)
        run = board.runs.get(chat) if board else None
        if run and run.state not in ACTIVE:
            del board.runs[chat]
            _touch(board)


def _told_by(device: str, said: object) -> dict[str, dict]:
    """What a computer says of its runs, by the chat's address on the pages.
    Unreadable parts are left out, for programs newer than this server."""
    found = {}
    for one in said if isinstance(said, list) else ():
        if not isinstance(one, dict) or len(found) >= MAX_RUNS:
            continue
        chat, state, age = one.get("chat"), one.get("state"), one.get("age", 0)
        if (not isinstance(chat, str) or not OF_COMPUTERS.fullmatch(chat) or state not in (*ACTIVE, DONE, FAILED)
                or type(age) not in (int, float) or not 0 <= age <= LONGEST_RUN):
            continue
        name = one.get("name")
        found[f"pc_{device}_{chat}"] = {"state": state, "age": age, "quiet": one.get("quiet") is True,
                                        "name": short_name(name) if isinstance(name, str) else ""}
    return found


def computer(uid: str, device: str, said: object) -> None:
    """All a computer has to tell, in place of what it said before."""
    if not apns.configured():
        return
    found = _told_by(device, said)
    with _lock:
        board = _boards.get(uid)
        if _closing or board is None and not any(one["state"] in ACTIVE for one in found.values()):
            return
        board = board or _board(uid)
        board.away.pop(device, None)
        changed = False
        for chat in [chat for chat, run in board.runs.items() if run.source == device and chat not in found]:
            del board.runs[chat]
            changed = True
        for chat, one in found.items():
            before = board.runs.get(chat)
            if before and before.name != one["name"]:
                before = board.runs[chat] = replace(before, name=one["name"])
                changed = True
            if one["state"] not in ACTIVE:
                # An end counts where this display knew the run. What a chat has
                # had to tell for hours is the list's to show.
                if before is None or before.state == one["state"]:
                    continue
                if before.quiet and one["state"] == DONE:
                    del board.runs[chat]
                else:
                    board.runs[chat] = before.turned(one["state"])
            elif before and before.state == one["state"]:
                continue
            elif before or len(board.runs) < MAX_RUNS:
                # The same run keeps its beginning, whatever the clock there says.
                board.runs[chat] = (before.turned(one["state"]) if before and before.state in ACTIVE
                                    else Shown(one["state"], time.time() - one["age"], device, one["quiet"], one["name"]))
            changed = True
        if changed:
            _touch(board)


def computer_away(uid: str, device: str, *, now: bool = False) -> None:
    """Its line is gone. ``now``: and it does not come back."""
    with _lock:
        board = _boards.get(uid)
        sources = {run.source for run in board.runs.values() if run.source and device in ("", run.source)} if board else ()
        if not sources:
            return
        if now:
            # Its chats open nowhere any more, whatever became of them.
            board.runs = {chat: run for chat, run in board.runs.items() if run.source not in sources}
        for source in sources:
            board.away.pop(source, None) if now else board.away.setdefault(source, _now())
        _touch(board, GATHER if now else AWAY_SECONDS)


# --- The phones ------------------------------------------------------------------


def _hashed(key: str) -> str:
    return hashlib.sha256(key.encode("ascii", "replace")).hexdigest()


def _attach(board: Board, phone: str, key: str, token: str, environment: str, since: float) -> None:
    """The display of this phone from now on. Another one that stood there goes."""
    before = board.displays.get(phone)
    if before and before.key == key:
        before.token, before.environment = token, environment
        # What it missed. The address can be new, or the phone was away.
        before.said, before.tries = None, 0
    else:
        if before:
            _end(before, before.said or {}, 0)
            del board.displays[phone]
        while len(board.displays) >= MAX_DISPLAYS:
            del board.displays[next(iter(board.displays))]
        board.displays[phone] = Display(key, token, environment, since)
    board.had.add(phone)
    board.due = 0.0
    _touch(board)


def _end(display: Display, said: dict, keep: float) -> None:
    _endings.append(Ending(display, said, _now() + keep))


def follow(uid: str, phone: str, key: str, token: str, environment: str) -> bool:
    """The app began a display itself. False without a run to show, and the
    app takes it away again."""
    hashed = _hashed(key)
    with _lock:
        board = _boards.get(uid)
        followed = not _closing and board is not None and any(run.state in ACTIVE for run in board.runs.values())
        for other, start in [item for item in _started.items() if item[1].phone == phone and item[1].uid == uid]:
            # The app is awake, so nothing waits for it any more.
            if followed:
                start.answered = True
            else:
                del _started[other]
        if not followed:
            if board:
                board.displays.pop(phone, None)
                board.had.discard(phone)
            return False
        start = _started.get(hashed)
        if start is None or (start.uid, start.phone) != (uid, phone):
            start = _started[hashed] = Started(uid, phone, answered=True)
        _attach(board, phone, hashed, token, environment, start.at)
    return True


def answer(key: str, token: str, environment: str) -> bool:
    """The app says where a display is: one of ours that iOS woke it for, or any
    it finds standing. False: nobody follows it, and the app takes it away."""
    hashed = _hashed(key)
    with _lock:
        start = _started.get(hashed)
        board = _boards.get(start.uid) if start else None
        if _closing or board is None:
            # Over by now. The next run can have a new one.
            _started.pop(hashed, None)
            return False
        start.answered, start.unsent = True, ""
        _attach(board, start.phone, hashed, token, environment, start.at)
    return True


def known(uid: str) -> None:
    """The account's devices changed."""
    with _lock:
        board = _boards.get(uid)
        if board:
            board.phones = None
            _touch(board)


def phone_left(phone: str, *, of: str = "", but: str = "") -> None:
    """Signed off ``of`` this account, or on for one alone (``but``). The app has cleared its Lock Screen."""
    with _lock:
        for uid, board in _boards.items():
            if uid != but and of in ("", uid):
                board.displays.pop(phone, None)
                board.had.discard(phone)
                board.phones = None
        for key in [key for key, start in _started.items() if start.phone == phone and start.uid != but and of in ("", start.uid)]:
            del _started[key]


def forget(uid: str) -> None:
    """The account is being deleted."""
    with _lock:
        for key in [key for key in _named if key[0] == uid]:
            del _named[key]
        board = _boards.get(uid)
        if board:
            board.runs.clear()
            board.phones = {}
            _touch(board, 0)


def begin_shutdown() -> None:
    """The computers go on with the next process, which has their runs from
    here on. The runs of this one end with it."""
    global _closing
    with _lock:
        _closing = True
        for board in _boards.values():
            board.runs = {chat: run for chat, run in board.runs.items() if not run.source}
            _touch(board, 0)


def drained(seconds: float) -> bool:
    """Ends what is left and waits until the displays were told, for the end
    of the process. No run outlives it."""
    begin_shutdown()
    with _lock:
        for board in _boards.values():
            board.runs = {chat: run for chat, run in board.runs.items() if run.state not in ACTIVE}
            _touch(board, 0)
    ends = _now() + seconds
    with _wake:
        while _open() and (left := ends - _now()) > 0:
            _wake.wait(left)
        return not _open()


def _open() -> bool:
    return bool(_boards or _endings or _busy)


# --- What is shown ------------------------------------------------------------------


def _content(runs: dict[str, Shown]) -> dict:
    """``content-state`` (RunsActivity.swift): how many of each kind, the first
    chats by name, the one a tap beside them opens, and since when, where the
    clock can only mean one run."""
    count = {state: sum(run.state == state for run in runs.values()) for state in (WORKING, WAITING, DONE, FAILED)}
    # Who has waited longest comes first, of the others what is newest.
    first = sorted(runs, key=lambda chat: (ORDER.index(runs[chat].state), runs[chat].at * (1 if runs[chat].state == WAITING else -1)))
    only = first[0] if len(runs) == 1 else None
    chat = first[0] if count[WAITING] else only
    said = {state: number for state, number in count.items() if number}
    if first:
        said["chats"] = [{"id": chat, **({"name": runs[chat].name} if runs[chat].name else {}), "state": runs[chat].state}
                         for chat in first[:MAX_CHATS]]
    if chat:
        said["chat"] = chat
    if only and runs[only].state in ACTIVE:
        said["since"] = int(runs[only].since)
    return said


def _presses(before: dict | None, now: dict) -> bool:
    """Whether the user should see this change at once: only what works, or a
    name, is no reason."""
    def loud(said: dict) -> tuple:
        return ([said.get(state, 0) for state in (WAITING, DONE, FAILED)],
                {one["id"] for one in said.get("chats", ()) if one["state"] == WAITING})
    return before is None or loud(before) != loud(now)


def _expire(board: Board, now: float) -> None:
    for device, since in list(board.away.items()):
        if now - since >= AWAY_SECONDS:
            del board.away[device]
            # How an answer ended stays true. Whether one still works nobody knows.
            board.runs = {chat: run for chat, run in board.runs.items() if run.source != device or run.state not in ACTIVE}
    limits = {WORKING: LONGEST_RUN, WAITING: LONGEST_RUN, DONE: LONGEST_DONE, FAILED: LONGEST_DONE}
    board.runs = {chat: run for chat, run in board.runs.items() if now - run.at < limits[run.state]}


def _settle(uid: str, board: Board, now: float) -> tuple[list, bool]:
    """The updates to send now, and whether phones may need a start. Leaves in
    ``due`` when to look again."""
    _expire(board, now)
    said = _content(board.runs)
    active = any(run.state in ACTIVE for run in board.runs.values())
    board.over_at = None if active else board.over_at or now
    if not active and (not board.runs or not board.displays or _closing or now - board.over_at >= STAYS_SECONDS):
        # Nothing left to tell goes at once; an end nobody saw stays readable for a while.
        for display in board.displays.values():
            _end(display, said, board.over_at + KEPT_SECONDS - now if board.runs else 0)
        del _boards[uid]
        for key in [key for key, start in _started.items() if start.uid == uid and (start.answered or start.unsent)]:
            del _started[key]
        return [], False
    due = now + REPEAT_SECONDS
    updates = []
    for phone, display in list(board.displays.items()):
        if now - display.since >= LIFE_SECONDS:
            _end(display, said, 0)
            del board.displays[phone]
            board.had.discard(phone)
            _started.pop(display.key, None)
            continue
        presses = _presses(display.said, said)
        next_at = 0.0 if display.said is None else display.said_at + (REPEAT_SECONDS if display.said == said else 0 if presses else CALM)
        next_at = max(next_at, display.next_at)
        if next_at <= now:
            updates.append((phone, display, said, presses))
        else:
            due = min(due, next_at)
    if not active:
        due = min(due, board.over_at + STAYS_SECONDS)
    for since in board.away.values():
        due = min(due, since + AWAY_SECONDS)
    ripe = min((run.began + START_AFTER for run in board.runs.values()
                if run.state == WAITING or (run.state == WORKING and not run.quiet)), default=None)
    if ripe is not None and ripe > now:
        due = min(due, ripe)
    board.due = due
    return updates, ripe is not None and ripe <= now and not _closing


def _phones(uid: str, board: Board) -> dict:
    """The account's phones that have none yet. One read per display, not per run."""
    if board.phones is None:
        found = _push().startable(uid)
        with _lock:
            board.phones = found
    with _lock:
        now = _now()
        for key in [key for key, start in _started.items() if now - start.at >= LIFE_SECONDS]:
            del _started[key]
        return {phone: device for phone, device in board.phones.items()
                if phone not in board.had and phone not in board.displays and not _lost(phone, now)}


def _lost(phone: str, now: float) -> bool:
    """A start nobody answered may still stand there."""
    ages = [now - start.at for start in _started.values() if start.phone == phone and not start.answered and not start.unsent]
    return len(ages) >= MOST_LOST or any(age < LOST_SECONDS for age in ages)


def _start(uid: str, board: Board) -> None:
    for phone, device in _phones(uid, board).items():
        with _lock:
            said = _content(board.runs)
            if _closing or _boards.get(uid) is not board or not (said.get(WORKING) or said.get(WAITING)):
                return
            hashed, start = next(((key, start) for key, start in _started.items()
                                  if start.phone == phone and start.uid == uid and start.unsent), ("", None))
            if start is None:
                key = secrets.token_urlsafe(32)
                # Before it goes out: the app can be quicker than Apple's answer here.
                hashed, start = _hashed(key), Started(uid, phone, unsent=key)
                _started[hashed] = start
            elif start.next_at > _now():
                _touch(board, start.next_at - _now())
                continue
            key = start.unsent
        outcome = apns.start_live(device, key=key, content=said, stale=UNANSWERED_STALE, ttl=STALE_SECONDS)
        logging.info("Live display start outcome=%s", outcome)
        with _lock:
            if outcome == RETRY and not start.answered:
                start.failed()
                _touch(board, start.next_at - _now())
                continue
            start.unsent = ""
            if outcome not in (SENT, RETRY):
                # Not again until the phone names another address.
                _started.pop(hashed, None)
                (board.phones or {}).pop(phone, None)
        if outcome == GONE:
            _push().devices.drop_start(uid, phone, device["token"])


def _send(display: Display, event: str, said: dict, *, keep: int = 0, urgent: bool) -> str:
    device = {"token": display.token, "environment": display.environment}
    outcome = apns.send_live(device, event=event, content=said, stale=STALE_SECONDS, urgent=urgent, keep=keep)
    logging.info("Live display event=%s outcome=%s", event, outcome)
    return outcome


def _tell(board: Board, phone: str, display: Display, said: dict, urgent: bool) -> None:
    token = display.token
    outcome = _send(display, "update", said, urgent=urgent)
    with _lock:
        if outcome == RETRY:
            display.failed()
            _touch(board, display.next_at - _now())
        elif display.token != token:
            pass  # A new address meanwhile, which has heard nothing yet.
        elif outcome == GONE:
            if board.displays.get(phone) is display:
                del board.displays[phone]
        else:
            display.said, display.said_at = said, _now()
            display.tries, display.next_at = 0, 0.0


def _finish(ending: Ending) -> None:
    try:
        outcome = _send(ending.display, "end", ending.said, keep=max(0, int(ending.until - _now())), urgent=True)
    except Exception as exc:  # noqa: BLE001 - the thread goes on for the others
        logging.warning("Live display end failed category=%s", safe_exception(exc))
        outcome = ""
    with _lock:
        if outcome == RETRY and ending.tries < MOST_ENDS:
            ending.failed()
        else:
            _endings.remove(ending)


def _update(uid: str, board: Board, now: float) -> bool:
    """Whether phones may need a start."""
    with _lock:
        if _boards.get(uid) is not board:
            return False
        updates, starts = _settle(uid, board, now)
    for update in updates:
        _tell(board, *update)
    return starts


def _guarded(board: Board, now: float, work):
    try:
        return work()
    except Exception as exc:  # noqa: BLE001 - one account's display is not worth the others'
        logging.warning("Live display failed category=%s", safe_exception(exc))
        with _lock:
            board.due = max(board.due, now + REPEAT_SECONDS)
        return None


def look(now: float | None = None) -> None:
    """Everything that is due, once."""
    global _busy
    now = _now() if now is None else now
    with _lock:
        due = [(uid, board) for uid, board in _boards.items() if board.due <= now]
        _busy = True
    starting = [(uid, board) for uid, board in due if _guarded(board, now, lambda: _update(uid, board, now))]
    with _lock:
        endings = [ending for ending in _endings if ending.next_at <= now]
    for ending in endings:
        _finish(ending)
    # After the ends: what takes a display's place does not come beside it.
    for uid, board in starting:
        _guarded(board, now, lambda: _start(uid, board))
    with _wake:
        _busy = False
        _wake.notify_all()


def _start_thread() -> None:
    global _working
    if not _working:
        _working = True
        threading.Thread(target=_work, name="live-board", daemon=True).start()


def _work() -> None:
    global _working
    while True:
        with _lock:
            if not _boards and not _endings:
                _working = False
                return
            wait = min([board.due for board in _boards.values()] + [ending.next_at for ending in _endings]) - _now()
            if wait > 0:
                _wake.wait(wait)
                continue
        look()
