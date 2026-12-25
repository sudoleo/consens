"""A project that runs on the user's own computer, in a view of consens.io
(docs/connect.md "Ein laufendes Projekt ansehen", connect/view.mjs).

The computer opens a line of its own for it, beside the one that carries the
chats (connect_hub.py), and only while somebody looks. Each request of the
browser is one connection on that line. A view is a random name the computer
gave an approved device for one project; whether it still holds, and which port
it leads to, the computer decides anew for every connection. This server only
finds the line. Nothing that passes is stored, parsed for its content or logged.

The browser gets there through the service's second host (agent_apps.py): the
page of a project must never run as consens.io. In the frame of the page that
host is a third party to the browser, so its cookie is one of the kind that
belongs to both sites together (``Partitioned``).

The browser of a chat's AI comes over the same line (connect_screens.py). Its
connection says ``screen`` instead of a port.

A message of the line is one frame: its kind (1 byte), the connection it
belongs to (4 bytes), what it carries. Each side sends only as much on a
connection as the other allowed. A computer that says ``packed`` when it opens a
connection sends what the project says as one deflate stream.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import struct
import time
import zlib
from collections import deque

from cryptography.fernet import InvalidToken

from app.core.observability import safe_exception
from app.services import agent_apps
from app.services.agent_app_tunnel import Refused
from app.services.connect_devices import DEVICE_ID_RE
from app.services.connect_hub import Pace

OPEN, DATA, END, CLOSE, ALLOW, PING = 1, 2, 3, 4, 5, 6
OPENED, REFUSED, PONG = 16, 17, 20
HEAD = struct.Struct(">BI")
SIZE = struct.Struct(">I")
CHUNK_BYTES = 32 * 1024
# As much of a packed stream is unpacked at once; the rest waits as it came.
UNPACK_BYTES = 256 * 1024
# How far the computer may run ahead of a browser that reads slowly.
WINDOW_BYTES = 128 * 1024
# One page asks for a hundred files at once: so many go out side by side, the
# others wait for a place. WebSockets keep theirs for as long as a page is open.
MOST_REQUESTS, MOST_LASTING = 48, 16
# Of the whole process. Together with the window this bounds its memory.
MOST_STREAMS = 320
MOST_LINES = 60
PLACE_SECONDS = 30
OPEN_SECONDS = 15
SEND_SECONDS = 20
# The line comes back by itself after a cut; a request that hits the gap waits.
LINE_SECONDS = 4
DEAD_SECONDS = 60
# Far more than a page with a thousand files needs; faster ones are read slower.
FRAMES_PER_SECOND = FRAME_BURST = 4000
WATCH_SECONDS = 5
# A page that loads the same large files again and again must not use up what
# the service can carry for everybody.
HOUR_BYTES = 3 * 1024 * 1024 * 1024
REASONS = frozenset({"over", "ended", "starting", "refused", "busy"})

_NAME, _KEY = re.compile(r"[0-9a-f]{64}"), re.compile(r"[0-9a-f]{16}")
_SITE = re.compile(r"https?://[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:\d{1,5})?")
SESSION_SECONDS = 12 * 60 * 60


class View:
    """Whose computer, which view there, and the page of consens.io that shows
    it (``site``), "" for a tab of its own. ``language`` is that page's: the
    browser alone would give its own. ``port`` and ``limited`` are what the
    computer said of the connection at hand."""

    __slots__ = ("uid", "device_id", "name", "key", "site", "language", "port", "limited")

    def __init__(self, uid: str, device_id: str, name: str, key: str, site: str = "", language: str = ""):
        self.uid, self.device_id, self.name, self.key, self.site = uid, device_id, name, key, site
        self.language, self.port, self.limited = language, 0, False

    @property
    def store(self) -> tuple:
        """What stays the same as long as the browser may keep what the project stored."""
        return self.uid, self.device_id, self.key


def valid(device_id: str, name: str, key: str) -> bool:
    return bool(DEVICE_ID_RE.fullmatch(device_id) and _NAME.fullmatch(name) and _KEY.fullmatch(key))


def site_of(origin: str, host: str) -> str:
    """The page's own origin, "" for one that is not where the request went."""
    origin = origin.strip().lower()
    return origin if _SITE.fullmatch(origin) and origin.split("://", 1)[1] == host.strip().lower() else ""


def _issue(purpose: bytes, view: View, now: float | None, *more: str) -> str:
    payload = json.dumps([view.uid, view.device_id, view.name, view.key, view.site, view.language, *more], separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return agent_apps.cipher(purpose).encrypt_at_time(payload, int(time.time() if now is None else now)).decode("ascii")


def _read(purpose: bytes, token: str, seconds: int, now: float | None) -> list:
    if not agent_apps.is_token(token):
        raise InvalidToken
    payload = agent_apps.cipher(purpose).decrypt_at_time(token.encode("ascii"), seconds, int(time.time() if now is None else now))
    # Only this server writes under this key, so the form is its own.
    return json.loads(payload)


def issue_open(view: View, path: str = "/", *, now: float | None = None) -> str:
    return _issue(b"connect-view-open", view, now, agent_apps.start_path(path))


def read_open(token: str, *, now: float | None = None) -> tuple[View, str]:
    *view, path = _read(b"connect-view-open", token, agent_apps.OPEN_SECONDS, now)
    return View(*view), path


def issue_session(view: View, *, now: float | None = None) -> str:
    return _issue(b"connect-view-session", view, now)


def read_session(token: str, *, now: float | None = None) -> View:
    return View(*_read(b"connect-view-session", token, SESSION_SECONDS, now))


class Stream:
    """One connection to the project, as agent_app_tunnel.Stream: ``write``,
    ``end``, ``read`` (b"" once the project sent everything) and ``close``."""

    def __init__(self, line: "ViewLine", number: int):
        self.line, self.number = line, number
        self.opened: asyncio.Future = asyncio.get_running_loop().create_future()
        self._incoming: deque = deque()
        self._arrived, self._allowed = asyncio.Event(), asyncio.Event()
        self._room = 0          # what the computer lets us send
        self._granted = 0       # what we let it send and it has not sent yet
        self._used = 0          # what the browser took since the last grant
        self._over: Exception | bool = False
        self._unpack = None
        self.closed = False

    async def write(self, data: bytes) -> None:
        view = memoryview(bytes(data))
        while view:
            while self._room <= 0:
                if self._over and self._over is not True:
                    raise self._over
                self._allowed.clear()
                await self._allowed.wait()
            size = min(len(view), self._room, CHUNK_BYTES)
            self._room -= size
            await self.line.send(DATA, self.number, bytes(view[:size]))
            view = view[size:]

    async def end(self) -> None:
        await self.line.send(END, self.number)

    async def read(self) -> bytes:
        while True:
            data = await self._next()
            if not data or self._unpack is None:
                return data
            try:
                text = self._unpack.decompress(data, UNPACK_BYTES)
                if self._unpack.unused_data:
                    # Something after the end of the stream would pile up here.
                    raise zlib.error
            except zlib.error:
                raise ConnectionError("The computer sent something unreadable.") from None
            if self._unpack.unconsumed_tail:
                self._incoming.appendleft(self._unpack.unconsumed_tail)
                self._used -= len(self._unpack.unconsumed_tail)
            # What goes on to the browser counts, however small it came.
            self.line.carried += len(text)
            if text:
                return text

    async def _next(self) -> bytes:
        while not self._incoming:
            if self._over is True:
                return b""
            if self._over:
                raise self._over
            self._arrived.clear()
            await self._arrived.wait()
        data = self._incoming.popleft()
        self._used += len(data)
        # In larger steps: a grant for every part would double the messages.
        if self._used >= WINDOW_BYTES // 2 and not self._over:
            size, self._used = self._used, 0
            await self.grant(size)
        return data

    async def grant(self, size: int) -> None:
        self._granted += size
        await self.line.send(ALLOW, self.number, SIZE.pack(size))

    # --- from the computer (ViewLine.receive) -------------------------------

    def arrived(self, data: bytes) -> bool:
        self._granted -= len(data)
        if self._granted < 0:
            # Without the limit, a program that ignores it fills this process.
            return False
        if data and not self._over:
            self._incoming.append(data)
            self._arrived.set()
        return True

    def begin(self, said: dict) -> None:
        if said.pop("packed"):
            self._unpack = zlib.decompressobj(-zlib.MAX_WBITS)
        if not self.opened.done():
            self.opened.set_result(said)

    def allow(self, size: int) -> None:
        self._room = min(self._room + size, 16 * 1024 * 1024)
        self._allowed.set()

    def finish(self, over: Exception | bool) -> None:
        if not self.opened.done():
            self.opened.set_exception(over if isinstance(over, Exception) else Refused("refused"))
            # Nobody may be waiting any more; asyncio would log it as lost.
            self.opened.exception()
        self._over = self._over or over
        self._arrived.set()
        self._allowed.set()

    async def close(self) -> None:
        if self.closed:
            return
        self.closed = True
        self._incoming.clear()
        if self.line.streams.pop(self.number, None) is not None:
            try:
                await self.line.send(CLOSE, self.number)
            except ConnectionError:
                pass
        self.free()

    def free(self) -> None:
        """Gives its place back; the line sets it."""


class ViewLine:
    """The computer's second WebSocket."""

    def __init__(self, websocket, uid: str, device_id: str):
        self.websocket, self.uid, self.device_id = websocket, uid, device_id
        self.streams: dict[int, Stream] = {}
        self.requests, self.lasting = asyncio.Semaphore(MOST_REQUESTS), asyncio.Semaphore(MOST_LASTING)
        self.loop = asyncio.get_running_loop()
        self.closed = asyncio.Event()
        self.heard = time.monotonic()
        self.carried = 0
        self._number = 0
        self._sending = asyncio.Lock()

    async def send(self, kind: int, number: int, body: bytes = b"") -> None:
        async with self._sending:
            if self.closed.is_set():
                raise ConnectionError("The line is closed.")
            self.carried += len(body)
            try:
                await asyncio.wait_for(self.websocket.send_bytes(HEAD.pack(kind, number) + body), SEND_SECONDS)
            except asyncio.CancelledError:
                raise
            except Exception:
                self.lost()
                raise ConnectionError("The line is closed.") from None

    async def open(self, name: str) -> tuple[Stream, dict]:
        self._number = self._number % 0xFFFFFFFF + 1
        stream = self.streams[self._number] = Stream(self, self._number)
        try:
            await self.send(OPEN, stream.number, name.encode("ascii"))
            await stream.grant(WINDOW_BYTES)
            said = await asyncio.wait_for(asyncio.shield(stream.opened), OPEN_SECONDS)
        except Refused:
            self.streams.pop(stream.number, None)
            raise
        except (asyncio.TimeoutError, ConnectionError):
            await stream.close()
            raise Refused("offline") from None
        except BaseException:
            await asyncio.shield(stream.close())
            raise
        return stream, said

    async def receive(self, frame: bytes) -> bool:
        """One frame of the computer; False when it breaks the protocol."""
        if len(frame) < HEAD.size or len(frame) > HEAD.size + CHUNK_BYTES:
            return False
        kind, number = HEAD.unpack_from(frame)
        body = frame[HEAD.size:]
        if kind == PING:
            await self.send(PONG, 0)
            return True
        stream = self.streams.get(number)
        if stream is None:
            # Of a request the browser left: still on its way when we said so.
            return kind in {DATA, END, CLOSE, ALLOW, OPENED, REFUSED}
        if kind == DATA:
            self.carried += len(body)
            return stream.arrived(body)
        if kind == ALLOW:
            if len(body) != SIZE.size:
                return False
            stream.allow(SIZE.unpack(body)[0])
        elif kind == OPENED:
            said = _opened(body)
            if said is None:
                return False
            stream.begin(said)
        elif kind == REFUSED:
            reason = body.decode("ascii", "replace")
            stream.finish(Refused(reason if reason in REASONS else "refused"))
        elif kind == END:
            stream.finish(True)
        elif kind == CLOSE:
            stream.finish(ConnectionError("The project closed the connection."))
        else:
            return False
        return True

    def lost(self) -> None:
        self.closed.set()
        for stream in list(self.streams.values()):
            stream.finish(ConnectionError("The line is closed."))


def _opened(body: bytes) -> dict | None:
    try:
        said = json.loads(body)
        screen = said.get("screen") is True
        port, limited = 0 if screen else said["port"], said["limited"]
    except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
        return None
    if not screen and not (type(port) is int and 0 < port < 65536):
        return None
    return {"port": port, "limited": limited is True, "packed": said.get("packed") is True}


class ViewLines:
    """All of them, on the one event loop of the process."""

    def __init__(self):
        self._lines: dict[tuple[str, str], ViewLine] = {}
        self._carried: dict[str, tuple[float, int]] = {}
        self._streams = 0
        self.closing = False

    def register(self, line: ViewLine) -> bool:
        key = (line.uid, line.device_id)
        if self.closing or (key not in self._lines and len(self._lines) >= MOST_LINES):
            return False
        before, self._lines[key] = self._lines.get(key), line
        if before is not None:
            before.lost()
        return True

    def unregister(self, line: ViewLine) -> None:
        self.note(line)
        if self._lines.get((line.uid, line.device_id)) is line:
            del self._lines[line.uid, line.device_id]

    def get(self, uid: str, device_id: str) -> ViewLine | None:
        line = self._lines.get((uid, device_id))
        return line if line is not None and not line.closed.is_set() else None

    def close_all(self) -> None:
        """The process goes away: the computers connect to the next one."""
        self.closing = True
        self.end_all()

    def end_all(self) -> None:
        for line in list(self._lines.values()):
            line.lost()

    def note(self, line: ViewLine) -> None:
        """Adds what the line carried to its account's hour."""
        now, carried = time.monotonic(), line.carried
        line.carried = 0
        if len(self._carried) > 1000:
            self._carried = {uid: item for uid, item in self._carried.items() if now - item[0] < 3600}
        since, before = self._carried.get(line.uid, (now, 0))
        self._carried[line.uid] = (since, before + carried) if now - since < 3600 else (now, carried)

    def spent(self, line: ViewLine) -> bool:
        self.note(line)
        return self._carried[line.uid][1] > HOUR_BYTES

    async def open(self, view: View, online, *, lasting: bool = False, screen: bool = False) -> Stream:
        """A connection to the project behind this view, with ``screen`` to the
        browser of a chat, or Refused: "offline",
        "over", "ended", "starting", "refused", "busy" or "much". ``online()``
        says whether the computer is there at all."""
        line, until = self.get(view.uid, view.device_id), time.monotonic() + LINE_SECONDS
        while line is None:
            if self.closing or not online() or time.monotonic() > until:
                raise Refused("offline" if not online() else "over")
            await asyncio.sleep(0.1)
            line = self.get(view.uid, view.device_id)
        if self.spent(line):
            raise Refused("much")
        places = line.lasting if lasting else line.requests
        try:
            await asyncio.wait_for(places.acquire(), 0.5 if lasting else PLACE_SECONDS)
        except asyncio.TimeoutError:
            raise Refused("busy") from None
        if self._streams >= MOST_STREAMS:
            places.release()
            raise Refused("busy")
        self._streams += 1

        def free():
            self._streams -= 1
            places.release()

        try:
            stream, said = await line.open(view.name)
        except BaseException:
            free()
            raise
        stream.free = free
        if screen is not (said["port"] == 0):
            # Requests to a project mean nothing to the browser of a chat, nor the other way round.
            await stream.close()
            raise Refused("over")
        view.port, view.limited = said["port"], said["limited"]
        return stream


lines = ViewLines()


async def serve(websocket, uid: str, device_id: str, online) -> None:
    """The computer's line until either side ends it. Without the line that
    carries its chats the computer is removed, switched off or gone."""
    line = ViewLine(websocket, uid, device_id)
    if not lines.register(line):
        await websocket.close(code=1013)
        return
    logging.info("Connect view open device=%s", device_id)

    async def listen():
        pace = Pace(FRAMES_PER_SECOND, FRAME_BURST)
        while not line.closed.is_set():
            message = await websocket.receive()
            if message["type"] != "websocket.receive" or message.get("bytes") is None:
                return
            line.heard = time.monotonic()
            if not await line.receive(message["bytes"]):
                logging.info("Connect view protocol device=%s", device_id)
                return
            await pace.wait()

    async def watch():
        missed = 0
        while not line.closed.is_set():
            await asyncio.sleep(WATCH_SECONDS)
            # A short cut of the other line does not end what is on the screen.
            missed = 0 if online() else missed + 1
            if missed > 3 or time.monotonic() - line.heard > DEAD_SECONDS:
                return

    tasks = []
    try:
        await websocket.send_text("ready")
        tasks = [asyncio.ensure_future(task) for task in (listen(), watch(), line.closed.wait())]
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    except Exception as exc:
        logging.debug("Connect view line ended category=%s", safe_exception(exc))
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        line.lost()
        lines.unregister(line)
        try:
            await asyncio.wait_for(websocket.close(code=1000), SEND_SECONDS)
        except Exception as exc:
            logging.debug("Connect view close category=%s", safe_exception(exc))
        logging.info("Connect view closed device=%s", device_id)


def drop(uid: str, device_id: str) -> None:
    """A computer was removed, or ("") all of an account's. From any thread."""
    for (owner, device), line in list(lines._lines.items()):
        if owner == uid and (not device_id or device == device_id):
            line.loop.call_soon_threadsafe(line.lost)
