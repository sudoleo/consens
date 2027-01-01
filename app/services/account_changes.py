"""What changes in an account's chats, told to its other open pages.

Every change of a chat's sidebar entry passes ``persistence_guard`` and every
Agent run ``routers/agent.py``, both in this one process. They leave a word
here; an open page hears it over one line (``routers/account_changes.py``) and
asks the server only for what it shows. Nothing here reads or writes the
database, and nothing is persisted.

The newest state per chat is kept, not a log: a page that comes back names the
position it heard last and gets each chat that changed since, once. A position
this process cannot answer for (a restart, too many changes, a day) gets ``all``: the
page compares its list with the server's once.
"""
from __future__ import annotations

import asyncio
import json
import logging
import secrets
import sys
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field

from fastapi.encoders import jsonable_encoder
from google.cloud.firestore_v1.transforms import Sentinel

from app.core.observability import safe_exception
from app.services import chat_projects, persistence_guard

MAX_ACCOUNTS = 2000
MAX_CHANGES_PER_ACCOUNT = 80
MAX_BYTES_PER_ACCOUNT = 256 * 1024
MAX_TOTAL_BYTES = 12 * 1024 * 1024
# Open pages of one account: the oldest line makes room for a new one.
MAX_LINES_PER_ACCOUNT = 16
KEEPALIVE_SECONDS = 15.0
CHAT, RUN, PROJECTS, PLACE, NEWS, COMPUTER, WATCHES = "chat", "run", "projects", "place", "news", "computer", "watches"
MAX_NEWS_PER_ACCOUNT = 40
# The privacy policy says a day at most (templates/privacy.html): looked
# through every SWEEP_SECONDS, nothing gets older than both together.
SWEEP_SECONDS = 1800
KEPT_SECONDS = 86400 - SWEEP_SECONDS
# What a sidebar row is made of (routers/bookmarks.py _bookmark_meta).
LIST_FIELDS = (
    "query", "title", "title_source", "mode", "consensus_model", "timestamp", "pinned", "pinned_at", chat_projects.FIELD,
    persistence_guard.ARCHIVED_FIELD, persistence_guard.ARCHIVED_AT_FIELD, persistence_guard.BOOKMARK_LIST_SUMMARY_FIELD,
    persistence_guard.SNOOZE_FIELD, persistence_guard.SNOOZE_VERSION,
    persistence_guard.NEWS_FIELD, persistence_guard.NEWS_KEY_FIELD, persistence_guard.NEWS_GIST_FIELD, persistence_guard.NEWS_SPENT_FIELD,
    persistence_guard.SEEN_AT_FIELD, persistence_guard.QUESTIONS_FIELD,
)
# How much of a question to the user the other pages show in their list.
ASKS_CHARS = 200
# A write in hand still carries Firestore's "now" (SERVER_TIMESTAMP).
_ENCODERS = {Sentinel: lambda _: persistence_guard.utcnow().isoformat()}


class Sweep:
    """Calls ``work`` every SWEEP_SECONDS while it says that something is left.
    Also where nothing happens any more, which a look at the next use misses."""

    def __init__(self, work):
        self.work, self._armed, self._lock = work, False, threading.Lock()

    def arm(self) -> None:
        with self._lock:
            if self._armed:
                return
            self._armed = True
        timer = threading.Timer(SWEEP_SECONDS, self.run)
        timer.daemon = True
        timer.start()

    def run(self) -> None:
        # First: what is added from here on arms the next one itself.
        with self._lock:
            self._armed = False
        if self.work():
            self.arm()


@dataclass(eq=False)
class Line:
    loop: asyncio.AbstractEventLoop
    wake: asyncio.Event = field(default_factory=asyncio.Event)
    closed: bool = False

    def call(self) -> None:
        try:
            self.loop.call_soon_threadsafe(self.wake.set)
        except RuntimeError:
            self.closed = True  # Its loop ended with its reader.


@dataclass
class Account:
    # (kind, name) -> (position, JSON, when), the newest change last. JSON as
    # UTF-8: in a string, one emoji makes every letter take four bytes.
    changes: OrderedDict = field(default_factory=OrderedDict)
    bytes: int = 0
    # The newest position that left ``changes``: whoever stands before it
    # cannot be told what they missed.
    forgotten: int = 0
    lines: list = field(default_factory=list)


class AccountChanges:
    def __init__(self, *, max_accounts=MAX_ACCOUNTS, max_changes=MAX_CHANGES_PER_ACCOUNT,
                 max_bytes=MAX_BYTES_PER_ACCOUNT, max_total_bytes=MAX_TOTAL_BYTES, max_lines=MAX_LINES_PER_ACCOUNT):
        self.max_accounts, self.max_changes = max_accounts, max_changes
        self.max_bytes, self.max_total_bytes, self.max_lines = max_bytes, max_total_bytes, max_lines
        self.epoch = secrets.token_hex(6)
        self._lock = threading.Lock()
        self._accounts: OrderedDict[str, Account] = OrderedDict()
        self._position = 0
        self._bytes = 0
        # The same as Account.forgotten, for accounts dropped as a whole.
        self._forgotten = 0
        # uid -> {bookmark id: what a page needs to follow the run}
        self._runs: dict[str, dict] = {}
        # uid -> {bookmark id: (what its devices are being told (push.py), when)}
        self._news: OrderedDict[str, OrderedDict] = OrderedDict()
        self._closing = False
        self._sweep = Sweep(self.forget_old)

    def forget_old(self) -> bool:
        """Drops what is KEPT_SECONDS old; whether anything is left."""
        before = time.monotonic() - KEPT_SECONDS
        with self._lock:
            for uid, account in list(self._accounts.items()):
                while account.changes and next(iter(account.changes.values()))[2] <= before:
                    self._drop_oldest(account)
                self._drop_empty(uid, account)
            for uid, news in list(self._news.items()):
                while news and next(iter(news.values()))[1] <= before:
                    news.popitem(last=False)
                if not news:
                    del self._news[uid]
            return bool(self._news) or any(account.changes for account in self._accounts.values())

    def _drop_oldest(self, account) -> None:
        _, (position, dropped, _) = account.changes.popitem(last=False)
        account.forgotten = position
        self._count(account, -sys.getsizeof(dropped))

    def _drop_empty(self, uid, account) -> None:
        if not account.lines and not account.changes:
            self._forgotten = max(self._forgotten, account.forgotten)
            self._accounts.pop(uid, None)

    # --- Telling -------------------------------------------------------------

    def tell(self, uid: str, kind: str, name: str, data: dict) -> None:
        text = json.dumps({"kind": kind, "id": name, **jsonable_encoder(data, custom_encoder=_ENCODERS)}, ensure_ascii=False).encode("utf-8", "replace")
        with self._lock:
            self._position += 1
            account = self._accounts.setdefault(str(uid), Account(forgotten=self._forgotten))
            self._accounts.move_to_end(str(uid))
            old = account.changes.pop((kind, name), None)
            if old:
                self._count(account, -sys.getsizeof(old[1]))
            account.changes[(kind, name)] = (self._position, text, time.monotonic())
            self._count(account, sys.getsizeof(text))
            while len(account.changes) > self.max_changes or account.bytes > self.max_bytes:
                self._drop_oldest(account)
            while len(self._accounts) > 1 and (len(self._accounts) > self.max_accounts or self._bytes > self.max_total_bytes):
                if not self._forget_oldest():
                    break
            # Only accounts with an open page are left: their oldest changes go too,
            # from the one longest quiet on. A page that heard them misses
            # nothing, one that comes back compares once.
            quiet = iter(self._accounts.values())
            while self._bytes > self.max_total_bytes and (other := next(quiet)) is not account:
                while other.changes and self._bytes > self.max_total_bytes:
                    self._drop_oldest(other)
            lines = list(account.lines)
        self._sweep.arm()
        for line in lines:
            line.call()

    def _count(self, account, size):
        account.bytes += size
        self._bytes += size

    def _forget_oldest(self) -> bool:
        """The account nobody listens for and nothing happened in the longest."""
        for uid, account in self._accounts.items():
            if account.lines:
                continue
            if account.changes:
                self._forgotten = max(self._forgotten, next(reversed(account.changes.values()))[0])
            self._bytes -= account.bytes
            del self._accounts[uid]
            return True
        return False

    def chat_changed(self, uid: str, bookmark_id: str, data: dict) -> None:
        """A sidebar entry as it is stored now. Only what the list shows is
        kept, never the answer."""
        kept = {name: data[name] for name in LIST_FIELDS if name in data}
        kept[persistence_guard.BOOKMARK_LIST_SUMMARY_FIELD] = persistence_guard.bookmark_list_summary(data)
        self.tell(uid, CHAT, bookmark_id, {"entry": kept, "turn": str(data.get("turn_id") or "")})

    def chat_gone(self, uid: str, bookmark_id: str) -> None:
        self.tell(uid, CHAT, bookmark_id, {"gone": True})

    def projects_changed(self, uid: str, projects: list) -> None:
        self.tell(uid, PROJECTS, PROJECTS, {"projects": projects})

    def place_changed(self, uid: str, chat: str, project_id: str | None) -> None:
        """The project a chat of the user's computers stands in
        (chat_projects.PLAN_FIELD). It has no entry here that would say so."""
        self.tell(uid, PLACE, chat, {"project_id": project_id})

    def computer_changed(self, uid: str, device: str) -> None:
        """One of the user's own computers can be reached again, or a plan on it
        can be asked now or no longer: an open page looks at once (connect.js) and
        says what it has to tell it (plan-later.js), so none keeps asking."""
        self.tell(uid, COMPUTER, device, {})

    def watches_changed(self, uid: str) -> None:
        """A Watch began to look or is through. Its run itself stays silent
        (RunSigns); an open page reads the list of the Watches again for the
        sign at Scheduled (scheduled-sign.js)."""
        try:
            self.tell(uid, WATCHES, WATCHES, {})
        except Exception as exc:  # noqa: BLE001 - a run never fails over what other pages hear of it
            logging.warning("Open pages not told of a Watch category=%s", safe_exception(exc))

    def run_changed(self, uid: str, bookmark_id: str, run: dict) -> None:
        # Kept as JSON holds it: a page that joins gets it as it stands here, its turn's times included.
        run = jsonable_encoder(run, custom_encoder=_ENCODERS)
        with self._lock:
            runs = self._runs.setdefault(str(uid), {})
            if run["state"] == "over":
                # A newer run of the chat keeps its place.
                if runs.get(bookmark_id, {}).get("request") == run["request"]:
                    del runs[bookmark_id]
            else:
                runs[bookmark_id] = run
            if not runs:
                self._runs.pop(str(uid), None)
        self.tell(uid, RUN, bookmark_id, run)

    def runs(self, uid: str) -> list[dict]:
        with self._lock:
            return [{"kind": RUN, "id": name, **run} for name, run in self._runs.get(str(uid), {}).items()]

    def news_changed(self, uid: str, bookmark_id: str, kind: str) -> None:
        """What the account's devices are told of this chat; "" once somebody
        has seen it. The page that shows it says so (push.over)."""
        with self._lock:
            news = self._news.pop(str(uid), OrderedDict())
            before = news.pop(bookmark_id, "")
            if kind:
                news[bookmark_id] = (kind, time.monotonic())
                while len(news) > MAX_NEWS_PER_ACCOUNT:
                    news.popitem(last=False)
            if news:
                self._news[str(uid)] = news
                while len(self._news) > self.max_accounts:
                    self._news.popitem(last=False)
        if kind or before:
            self.tell(uid, NEWS, bookmark_id, {"news": kind})

    def news(self, uid: str) -> dict[str, str]:
        with self._lock:
            return {name: kind for name, (kind, _) in self._news.get(str(uid), {}).items()}

    def drop_news(self, uid: str, bookmark_id: str) -> None:
        """The account has no device: nothing to take back from one."""
        with self._lock:
            news = self._news.get(str(uid), {})
            news.pop(bookmark_id, None)
            if not news:
                self._news.pop(str(uid), None)

    def listening(self, uid: str) -> bool:
        """Whether one of the account's pages is open, or was a minute ago."""
        with self._lock:
            account = self._accounts.get(str(uid))
            return bool(account and account.lines)

    # --- Listening -----------------------------------------------------------

    def cursor(self) -> str:
        with self._lock:
            return self._cursor(self._position)

    def _cursor(self, position: int) -> str:
        return f"{self.epoch}.{position}"

    def since(self, uid: str, cursor: str) -> dict:
        """``{"cursor", "changes", "all"}``; ``all`` when this process cannot
        say what happened since ``cursor``."""
        epoch, _, position = str(cursor or "").partition(".")
        after = int(position) if epoch == self.epoch and position.isascii() and position.isdigit() else -1
        with self._lock:
            now = self._position
            account = self._accounts.get(str(uid))
            forgotten = account.forgotten if account else self._forgotten
            if after < forgotten or after > now:
                return {"cursor": self._cursor(now), "changes": [], "all": True}
            texts = []
            for at, text, _ in reversed(account.changes.values() if account else ()):
                if at <= after:
                    break
                texts.append(text)
        return {"cursor": self._cursor(now), "changes": [json.loads(text) for text in reversed(texts)], "all": False}

    def _join(self, uid) -> Line:
        line = Line(asyncio.get_running_loop())
        with self._lock:
            account = self._accounts.setdefault(str(uid), Account(forgotten=self._forgotten))
            account.lines.append(line)
            line.closed = self._closing
            late = account.lines[:-self.max_lines]
            for old in late:
                old.closed = True
        for old in late:
            old.call()
        return line

    def _leave(self, uid, line) -> None:
        with self._lock:
            account = self._accounts.get(str(uid))
            if not account:
                return
            if line in account.lines:
                account.lines.remove(line)
            self._drop_empty(str(uid), account)

    async def follow(self, uid: str, cursor: str, *, seconds: float, keepalive: float = KEEPALIVE_SECONDS):
        """Yields what ``since`` returns, first where the page stands and then
        with every change, and None as a sign of life. It ends after
        ``seconds``; the page then comes again with a fresh sign-in."""
        line = self._join(uid)
        ends = time.monotonic() + seconds
        try:
            found = self.since(uid, cursor)
            yield {**found, "runs": self.runs(uid), "news": self.news(uid)}
            while not line.closed and time.monotonic() < ends:
                line.wake.clear()
                position = found["cursor"]
                found = self.since(uid, position)
                if found["changes"] or found["all"]:
                    yield found
                    continue
                try:
                    await asyncio.wait_for(line.wake.wait(), max(0.0, min(keepalive, ends - time.monotonic())))
                except asyncio.TimeoutError:
                    yield None
        finally:
            self._leave(uid, line)

    def close(self, uid: str) -> None:
        """The account's lines end: it is being deleted."""
        with self._lock:
            account = self._accounts.get(str(uid))
            lines = list(account.lines) if account else []
            for line in lines:
                line.closed = True
            while account and account.changes:
                self._drop_oldest(account)
            self._news.pop(str(uid), None)
        for line in lines:
            line.call()

    def begin_shutdown(self) -> None:
        """Lines never end by themselves in time, and the server waits for
        them before it stops."""
        with self._lock:
            self._closing = True
            lines = [line for account in self._accounts.values() for line in account.lines]
            for line in lines:
                line.closed = True
        for line in lines:
            line.call()


changes = AccountChanges()


class RunSigns:
    """What the other pages hear of one Agent run, from its own frames
    (routers/agent.py): it began, it waits for the person, it goes on, its
    answer stands. ``silent``: a chat without an entry (a temporary one), and a
    Watch's run, which may find nothing worth showing: its answer comes with
    its entry."""

    def __init__(self, uid: str, bookmark_id: str, run: dict, *, silent: bool = False):
        self.uid, self.bookmark_id, self.run = uid, bookmark_id, run
        self.state = "over" if silent else ""
        self.asks = ""

    def frame(self, kind: str, data) -> None:
        if kind == "hold":
            hold = data.get("hold") if isinstance(data, dict) else None
            waits = isinstance(hold, dict)
            # The user's own answer may follow in the same chat: never kept past the wait.
            self.asks = " ".join(str(hold.get("request") or hold.get("reason") or "").split())[:ASKS_CHARS] if waits else ""
            self._say("waiting" if waits else "running")
        elif kind in ("handover", "final", "error"):
            self.close()
        elif not self.state:
            self._say("running")

    def _say(self, state) -> None:
        if self.state in ("over", state):
            return
        self.state = state
        try:
            changes.run_changed(self.uid, self.bookmark_id, {**self.run, "state": state,
                                                               **({"asks": self.asks} if self.asks and state == "waiting" else {})})
        except Exception as exc:  # noqa: BLE001 - a run never fails over what other pages hear of it
            logging.warning("Open pages not told of a run category=%s", safe_exception(exc))

    def close(self) -> None:
        """The run's answer stands, or its thread is done."""
        if self.state:
            self._say("over")
        self.state = "over"
