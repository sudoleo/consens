"""The lines to the users' computers and what passes through them.

Process memory only. A computer opens one WebSocket (routers/connect.py); the
browser's requests travel over it as numbered exchanges, in pieces, each side
sending only as much as the other allowed (``pull``). Nothing that passes is
stored, parsed or logged here, and no exception carries any of it: a log line
or an alert built from one would.

Everything about a line happens on the event loop that accepted it. Threads
(a removed computer, an account being deleted) use ``drop`` and ``drop_account``.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import logging
import os
import threading
import time
import zlib
from dataclasses import dataclass, field

from app.core.observability import safe_exception
from app.services.connect_paths import FILE_BYTES

PROTOCOL = 2
HEARTBEAT_SECONDS = 20
DEAD_SECONDS = 45
MESSAGE_CHARS = 1024 * 1024
CHUNK_BYTES = 64 * 1024
# How far the computer may run ahead of a browser that reads slowly.
WINDOW_BYTES = 256 * 1024
# Every page keeps one open for the tasks and one for each answer it began.
MAX_OPEN = 64
# Streams stay open for as long as an answer or a page lasts. They leave room
# for the short requests, or nobody could stop or delete anything any more.
MAX_LASTING = MAX_OPEN - 8
# Longer than any computer takes from its token check to its line.
DROP_MEMORY_SECONDS = 600
SEND_SECONDS = 20
HEAD_SECONDS = 30
# A computer that floods the line is read slower, not cut off.
MESSAGES_PER_SECOND = 500
MESSAGE_BURST = 2000
# One long message full of small parts is as much work as many short ones. A
# second of it counts as so many messages, which leaves the others most of the process.
MESSAGES_PER_WORK_SECOND = 5000
# Reading what has already arrived never gives way to anybody by itself.
TURN_SECONDS = 0.005
# How many computers one process holds at the same time (docs/connect.md
# "Obergrenze" has the measurement). CONNECT_MAX_LINES changes it.
MOST_LINES = 300

ERROR_CODES = frozenset({
    "device_offline", "signed_out", "limit_reached", "not_eligible", "model_unavailable", "claude_models_unconfirmed", "provider_busy",
    "provider_error", "sandbox_unavailable", "busy", "cancelled", "interrupted", "session_uncertain", "update_required", "too_large",
    "disk_full", "folder_gone", "copy_large", "copy_incomplete", "base_gone", "base_unfit", "setup_failed", "program_outdated", "program_error", "declined", "cut_short",
})


def most_lines() -> int:
    value = os.environ.get("CONNECT_MAX_LINES", "").strip()
    # A misspelt value must neither shut everyone out nor open the door for all.
    return int(value) if value.isdecimal() and int(value) > 0 else MOST_LINES


class LineError(Exception):
    """An exchange that ended without its answer, by its code alone."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class Exchange:
    """One request to the computer and its answer."""

    def __init__(self, line: "Line", number: int):
        self.line, self.number = line, number
        self.head: asyncio.Future = asyncio.get_running_loop().create_future()
        self._incoming: asyncio.Queue = asyncio.Queue()
        self._granted = self._received = self._consumed = 0
        # The first part goes out unasked: waiting for a ``pull`` would cost every
        # message a round trip to the computer.
        self._allowance = CHUNK_BYTES
        self._allowed = asyncio.Event()
        self._sender: asyncio.Task | None = None
        # ``ended``: nothing more comes. ``over``: the computer knows that, too.
        self.ended = self.over = self.closed = False
        self._accept_gzip = False
        self._decoder = None

    async def start(self, *, method, path, query, type, body: bytes, accept_gzip=False):
        self._accept_gzip = accept_gzip
        await self.line.send({"t": "req", "id": self.number, "method": method, "path": path, "query": query,
                              "type": type, "length": len(body), **({"gzip": True} if accept_gzip else {})})
        await self._grant(WINDOW_BYTES)
        if body:
            self._sender = asyncio.ensure_future(self._send_body(body))
        else:
            await self.line.send({"t": "end", "id": self.number})
        return await asyncio.wait_for(asyncio.shield(self.head), HEAD_SECONDS)

    async def _send_body(self, body: bytes):
        view, sent = memoryview(body), 0
        try:
            while sent < len(view):
                while self._allowance <= 0:
                    self._allowed.clear()
                    await self._allowed.wait()
                part = view[sent:sent + min(CHUNK_BYTES, self._allowance)]
                await self.line.send({"t": "chunk", "id": self.number, "b64": True,
                                      "data": base64.b64encode(part).decode("ascii")})
                self._allowance -= len(part)
                sent += len(part)
            await self.line.send({"t": "end", "id": self.number})
        except LineError as exc:
            self.fail(exc.code)

    async def _grant(self, size: int):
        self._granted += size
        await self.line.send({"t": "pull", "id": self.number, "bytes": size})

    async def read(self, seconds: float) -> bytes | None:
        """The next part of the answer, None at its end. The call says that
        the part before it is used up, which lets the computer send more.
        LineError when the answer breaks off, TimeoutError when nothing came."""
        if self._decoder is None:
            return await self._part(seconds)
        # Credit bounds the packed queue. Only unpack one piece at a time, as the
        # browser reads, so the relay's ordinary size and memory limits still apply.
        decoder = self._decoder
        async with asyncio.timeout(seconds):
            while True:
                data = decoder.unconsumed_tail or await self._part(seconds)
                if data is None:
                    if not decoder.eof:
                        raise LineError("provider_error")
                    return None
                if self._consumed > FILE_BYTES + CHUNK_BYTES:
                    raise LineError("too_large")
                try:
                    plain = await asyncio.to_thread(decoder.decompress, data, CHUNK_BYTES)
                except zlib.error:
                    raise LineError("provider_error") from None
                if decoder.unused_data:
                    raise LineError("provider_error")
                if plain:
                    return plain

    async def _part(self, seconds: float):
        if not self.ended and self._granted - self._consumed <= WINDOW_BYTES // 2:
            await self._grant(WINDOW_BYTES - (self._granted - self._consumed))
        item = await asyncio.wait_for(self._incoming.get(), seconds)
        if isinstance(item, LineError):
            raise item
        self._consumed += len(item or b"")
        return item

    # --- from the computer (Line.receive) -----------------------------------

    def answered(self, status, type_, gzip=False):
        if self.head.done() or (gzip and not self._accept_gzip):
            return self.fail("provider_error")
        if gzip:
            self._decoder = zlib.decompressobj(wbits=16 + zlib.MAX_WBITS)
        self.head.set_result((status, type_))

    def arrived(self, data: bytes):
        self._received += len(data)
        if not self.head.done() or self._received > self._granted + CHUNK_BYTES:
            # Without the limit, a program that ignores ``pull`` fills this process.
            return self.fail("provider_error")
        if data and not self.ended:
            self._incoming.put_nowait(data)

    def finished(self, error):
        self.over = True
        if error:
            return self.fail(error)
        if not self.head.done():
            return self.fail("provider_error")
        if not self.ended:
            self.ended = True
            self._incoming.put_nowait(None)

    def allow(self, size: int):
        self._allowance = min(self._allowance + size, 64 * 1024 * 1024)
        self._allowed.set()

    def fail(self, code: str):
        if self.ended:
            return
        self.ended = True
        error = LineError(code)
        if not self.head.done():
            self.head.set_exception(error)
            # Nobody may be waiting any more; asyncio would log it as lost.
            self.head.exception()
        self._incoming.put_nowait(error)

    async def close(self):
        """The browser is done with it, or gone: then the computer hears it.
        Only the request ends, never the run behind it."""
        if self.closed:
            return
        self.closed = True
        self.line.exchanges.pop(self.number, None)
        if self._sender is not None:
            self._sender.cancel()
        self.ended = True
        if not self.over:
            try:
                await self.line.send({"t": "cancel", "id": self.number})
            except LineError:
                pass


class Line:
    """One computer's open WebSocket."""

    def __init__(self, websocket, device):
        self.websocket, self.device = websocket, device
        self.loop = asyncio.get_running_loop()
        self.exchanges: dict[int, Exchange] = {}
        self.version = ""
        self.rollback: dict | None = None
        self.providers: dict = {}
        # A legacy program cannot check the browser's registration itself.
        self.placing = 0
        self.changing = False
        self.sign_in_check = False
        self.signed_anew = False
        self.instance = ""
        self.previous_login = None
        # Whether its program knows consens' models as helpers (connect_helpers.py).
        self.helpers = False
        # Whether it can have consens make pictures (connect_images.py).
        self.images = False
        # Whether its AI can give orders for the user's cloud computer (connect_cloud.py).
        self.cloud = False
        # Whether its AI can change the user's memory (connect_memory.py).
        self.memory = False
        # Whether its AI can look through the user's chats at consens (connect_chats.py).
        self.consens_chats = False
        # Whether it finds files by name for an "@" in the message field.
        self.files = False
        # Whether its running projects can be looked at (connect_views.py).
        self.projects = 0
        # Whether it takes back what an answer changed in a project.
        self.undo = 0
        # Whether a chat can work in a copy of its project there.
        self.copies = 0
        # Whether it reads the scheduled tasks of Claude and ChatGPT there.
        self.schedules = 0
        # Whether a chat that stopped at a limit goes on there once the plan is free again.
        self.later = 0
        # Whether it has a long chat summarized on a click.
        self.shorten = 0
        # Whether it reads the instructions of a project that come with a message.
        self.guides = 0
        # Whether a chat there can have others do the work on its project.
        self.coordinates = 0
        self.note_images = False
        # Whether it can put Claude Code there when somebody asks for it.
        self.installs = 0
        # Whether it can tell how a project stands in Git.
        self.git = 0
        # Whether a conversation from somewhere else can go on there.
        self.carried = 0
        # Whether the browser of a chat's AI can be seen and used from the page.
        self.browser = 0
        # Whether a chat there can be set to Full auto.
        self.auto = 0
        # Whether it has iOS simulators that can be shown there.
        self.simulator = 0
        # Whether it tells how much of the computer is free.
        self.load = 0
        # Whether it can tell what the plans used there.
        self.usage = 0
        # Whether it opens the program of a plan while a message is still being written.
        self.warm = 0
        # Whether it can balance the plans of its user.
        self.balance = 0
        self.access = 0
        self.checks = 0
        self.chats = 0
        # What the computer said and Firestore does not know yet.
        self.unsaved: dict = {}
        self.heard = self.checked = time.monotonic()
        self.used: float | None = None
        self.refreshed = 0.0
        self.closed = asyncio.Event()
        self._number = 0
        self._sending = asyncio.Lock()
        self.ending: asyncio.Task | None = None

    async def send(self, message: dict):
        """Whole messages in order. A computer that takes none for a while is gone."""
        text = json.dumps(message, ensure_ascii=False, separators=(",", ":"))
        async with self._sending:
            if self.closed.is_set():
                raise LineError("device_offline")
            try:
                await asyncio.wait_for(self.websocket.send_text(text), SEND_SECONDS)
            except asyncio.CancelledError:
                raise
            except Exception:
                self.lost()
                raise LineError("device_offline") from None

    def open(self, lasting: bool = False) -> Exchange:
        if self.closed.is_set():
            raise LineError("device_offline")
        if len(self.exchanges) >= (MAX_LASTING if lasting else MAX_OPEN):
            raise LineError("busy")
        self.used = time.monotonic()
        self._number += 1
        exchange = self.exchanges[self._number] = Exchange(self, self._number)
        return exchange

    def lost(self):
        """The line is gone: everything waiting on it ends now."""
        self.closed.set()
        for exchange in list(self.exchanges.values()):
            exchange.fail("device_offline")

    def end(self, reason: str):
        """Close with a reason (docs/connect.md ``bye``), from the line's own loop."""
        if self.ending is None:
            self.ending = asyncio.ensure_future(self._end(reason))
        return self.ending

    async def _end(self, reason: str):
        try:
            await self.send({"t": "bye", "reason": reason})
        except LineError:
            pass
        self.lost()
        try:
            await asyncio.wait_for(self.websocket.close(code=1000), SEND_SECONDS)
        except Exception as exc:
            logging.debug("Connect line close category=%s", safe_exception(exc))

    def receive(self, message: dict) -> bool:
        """An answer's part from the computer; False when it breaks the protocol."""
        kind, number = message.get("t"), message.get("id")
        if type(number) is not int:
            return False
        exchange = self.exchanges.get(number)
        if exchange is None:
            # Of a request the browser left: still on its way when we said so.
            return 0 < number <= self._number
        if kind == "res":
            status = message.get("status")
            exchange.answered(status if type(status) is int else 0, message.get("type"), message.get("gzip") is True)
        elif kind == "chunk":
            data = _decoded(message)
            if data is None:
                exchange.fail("provider_error")
                return False
            exchange.arrived(data)
        elif kind == "end":
            error = message.get("error")
            known = isinstance(error, str) and error in ERROR_CODES
            exchange.finished(None if error in (None, "") else error if known else "provider_error")
        elif kind == "pull":
            size = message.get("bytes")
            if type(size) is not int or not 0 < size <= 64 * 1024 * 1024:
                return False
            exchange.allow(size)
        return True


def _decoded(message: dict) -> bytes | None:
    data = message.get("data")
    if not isinstance(data, str):
        return None
    try:
        raw = base64.b64decode(data, validate=True) if message.get("b64") is True else data.encode("utf-8")
    except (binascii.Error, ValueError):
        # Also a lone surrogate, which is no text at all.
        return None
    return raw if len(raw) <= CHUNK_BYTES else None


def parse(text: str) -> dict | None:
    """One message of the computer, None when it is none."""
    if len(text) > MESSAGE_CHARS:
        return None
    try:
        message = json.loads(text)
    except (ValueError, RecursionError):
        return None
    return message if isinstance(message, dict) and isinstance(message.get("t"), str) else None


@dataclass
class Pace:
    """How fast a computer's messages are read."""

    rate: float = MESSAGES_PER_SECOND
    burst: float = MESSAGE_BURST
    tokens: float = field(init=False)
    at: float = field(default_factory=time.monotonic)
    rested: float = field(default_factory=time.monotonic)

    def __post_init__(self):
        self.tokens = self.burst

    async def wait(self, work: float = 0.0):
        """After each message; ``work``: the seconds of computing it took."""
        now = time.monotonic()
        self.tokens = min(self.burst, self.tokens + (now - self.at) * self.rate) - 1 - work * MESSAGES_PER_WORK_SECOND
        self.at = now
        if self.tokens < 0 or now - self.rested > TURN_SECONDS:
            await asyncio.sleep(max(0.0, -self.tokens / self.rate))
            self.rested = time.monotonic()


class Hub:
    def __init__(self, on_drop=lambda uid, device_id: None):
        # What else ends with a computer's access, "" for all of the account's.
        self.on_drop = on_drop
        self._lock = threading.Lock()
        self._lines: dict[tuple[str, str], Line] = {}
        self._dropped: dict[tuple[str, str], tuple[float, str]] = {}
        self._next_turn = 0.0
        self.closing = False

    def count(self) -> int:
        with self._lock:
            return len(self._lines)

    def has_room(self, token_hash: str) -> bool:
        """Whether a computer may knock, before anything is read for it. One
        that is still listed takes its own place. ``register`` has the last word."""
        return self.count() < most_lines() or self.of_token(token_hash) is not None

    def turn(self, spacing: float, longest: float, now: float | None = None) -> float | None:
        """How long the next computer waits at the door, None when the queue
        is too long. After a restart they all come back within half a second."""
        now = time.monotonic() if now is None else now
        with self._lock:
            wait = max(0.0, self._next_turn - now)
            # The sum of many small steps is not exact.
            if wait > longest + 1e-6:
                return None
            self._next_turn = now + wait + spacing
            return wait

    def register(self, line: Line, since: float) -> str | None:
        """The newest line of a computer counts; the one before it is told.
        Or why this one may not open: its computer was dropped after ``since``,
        when its checks began and there was no line yet to end."""
        key = (line.device.uid, line.device.device_id)
        with self._lock:
            if self.closing:
                return "shutdown"
            for dropped in (key, (key[0], "")):
                at, reason = self._dropped.get(dropped, (0.0, ""))
                if reason and at >= since:
                    return reason
            if key not in self._lines and len(self._lines) >= most_lines():
                return "busy"
            previous, self._lines[key] = self._lines.get(key), line
        if previous is not None:
            self._end(previous, "replaced")
        return None

    def unregister(self, line: Line) -> None:
        key = (line.device.uid, line.device.device_id)
        with self._lock:
            if self._lines.get(key) is line:
                del self._lines[key]

    def get(self, uid: str, device_id: str) -> Line | None:
        with self._lock:
            line = self._lines.get((uid, device_id))
        return line if line is not None and not line.closed.is_set() else None

    def of_account(self, uid: str) -> list[Line]:
        with self._lock:
            return [line for key, line in self._lines.items() if key[0] == uid and not line.closed.is_set()]

    def of_token(self, token_hash: str) -> Line | None:
        with self._lock:
            return next((line for line in self._lines.values()
                         if line.device.token_hash == token_hash and not line.closed.is_set()), None)

    def _remember(self, key: tuple[str, str], reason: str) -> None:
        now = time.monotonic()
        if len(self._dropped) >= 1000:
            self._dropped = {old: item for old, item in self._dropped.items() if now - item[0] < DROP_MEMORY_SECONDS}
        self._dropped[key] = (now, reason)

    def drop(self, uid: str, device_id: str, reason: str = "revoked") -> None:
        """End a computer's line, from any thread, also one about to open."""
        with self._lock:
            self._remember((uid, device_id), reason)
            # The profile trusts a registered line. A blocked WebSocket write
            # can delay the goodbye well past the revocation.
            line = self._lines.pop((uid, device_id), None)
        if line is not None:
            self._end(line, reason)
        self.on_drop(uid, device_id)

    def drop_account(self, uid: str, reason: str = "revoked") -> None:
        with self._lock:
            self._remember((uid, ""), reason)
            lines = [self._lines.pop(key) for key in list(self._lines) if key[0] == uid]
        for line in lines:
            self._end(line, reason)
        self.on_drop(uid, "")

    def tell(self, uid: str, device_id: str, message: dict) -> bool:
        """A short message without an answer, from any thread."""
        line = self.get(uid, device_id)
        if line is None:
            return False

        async def send():
            try:
                await line.send(message)
            except LineError:
                pass

        return self._on_loop(line, lambda: asyncio.ensure_future(send()))

    def begin_shutdown(self) -> None:
        """The process goes away: the computers connect to the next one."""
        self.closing = True
        self.end_all("shutdown")

    def end_all(self, reason: str) -> None:
        with self._lock:
            lines = list(self._lines.values())
        for line in lines:
            self._end(line, reason)

    def _end(self, line: Line, reason: str) -> None:
        self._on_loop(line, lambda: line.end(reason))

    @staticmethod
    def _on_loop(line: Line, call) -> bool:
        try:
            line.loop.call_soon_threadsafe(call)
            return True
        except RuntimeError:
            # The loop ended, and the line with it.
            return False


hub = Hub()
