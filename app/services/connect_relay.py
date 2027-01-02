"""A computer's answer on its way to the browser.

JSON is collected first, so a line that breaks gives a clean error instead of
half a document. Files and event streams pass as they come.
"""

from __future__ import annotations

import asyncio
import json
import time
import weakref

from starlette.responses import Response

from app.core import i18n
from app.services import connect_paths
from app.services.connect_hub import Exchange, LineError
from app.services.llm.streaming import SSE_HEADERS, SSE_KEEPALIVE_INTERVAL_SECONDS, SSE_PADDING, sse_pack

ANSWER_SECONDS = 60
FILE_PART_SECONDS = 60
# The final frame carries a whole turn: 400,000 characters and its activity.
FRAME_BYTES = 4 * 1024 * 1024
FRAME_END = b"\n\n"
# What all computers' answers together may keep in memory while they are put
# together and while a browser takes them. A usual one does not count and is
# never refused.
HELD_BYTES = 48 * 1024 * 1024
USUAL_BYTES = 256 * 1024
held = 0

HEADERS = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
STREAM_HEADERS = {**SSE_HEADERS, **HEADERS, "Cache-Control": "private, no-store, no-transform"}
FILE_HEADERS = {**HEADERS, "Content-Disposition": "attachment"}

# Every refusal of the server itself. The page words most of them again from
# the code, with the computer's name.
REFUSALS = {
    "sign_in_changed": {"status": 409, "error": "Reload the page and check the ChatGPT account."},
    **{f"{plan}_account_{how}": {"status": 409, "error": "Nothing was sent. Check the account, then try again."}
       for plan in ("chatgpt", "claude") for how in ("changed", "new")},
    "page_outdated": {"status": 409, "error": "consens.io was updated. Reload the page to go on."},
    "device_offline": {"status": 503, "error": "Your computer is not reachable right now."},
    "busy": {"status": 429, "error": "Your computer is busy with other requests. Try again in a moment."},
    "too_large": {"status": 413, "error": "This is too large to send to your computer."},
    "disabled": {"status": 403, "error": "Your own plans are not available for this account."},
    "not_found": {"status": 404, "error": "This computer is no longer connected."},
    "unknown_path": {"status": 404, "error": "This is not available on your computer."},
    "model_unavailable": {"status": 422, "error": "Choose a model of one of your plans."},
    "helper_unavailable": {"status": 422, "error": "A model you named with @ is not available right now. Your message was not sent."},
    "image_unavailable": {"status": 422, "error": "Pictures cannot be made right now. Your message was not sent."},
    "cloud_unavailable": {"status": 422, "error": "Your cloud computer is not available right now. Your message was not sent."},
    "provider_error": {"status": 502, "error": "Your computer could not answer this request."},
    "disk_full": {"status": 507, "error": "There is no space left on your computer."},
    "copy_large": {"status": 409, "error": "This project is too large for a copy of its own"},
    "base_unfit": {"status": 409, "error": "No worktree can begin with this branch"},
    "base_gone": {"status": 409, "error": "The branch you chose is no longer there"},
    "setup_failed": {"status": 409, "error": "The setup command of this project failed"},
    "copy_incomplete": {"status": 409, "error": "The project copy wasn’t finished"},
    "folder_gone": {"status": 409, "error": "This folder cannot be used any more."},
    "expired_code": {"status": 404, "error": "This code has expired. Get a new line on consens.io."},
    "used_code": {"status": 404, "error": "This code has already been used. Get a new line on consens.io."},
    "replaced_code": {"status": 404, "error": "A newer code replaced this one. Use the latest line on consens.io."},
    "invalid_code": {"status": 404, "error": "This code is not valid any more. Create a new one in consens.io."},
    "invalid_name": {"status": 422, "error": "Give the computer a name of up to 60 characters."},
    "too_many_computers": {"status": 409, "error": "You can connect up to 5 computers. Remove one first."},
    "revoked": {"status": 401, "error": "This computer is no longer connected."},
}


OUTDATED = "**consens.io was updated.** Your message wasn’t sent. Copy it, reload this page, then send it again."


def failure(code: str) -> dict:
    return {"error": REFUSALS.get(code, REFUSALS["provider_error"])["error"], "code": code}


def refusal_headers(code: str) -> dict:
    return {"Retry-After": "2"} if code in {"device_offline", "busy"} else {}


def refusal(code: str) -> Response:
    return Response(json.dumps(failure(code)), status_code=REFUSALS.get(code, REFUSALS["provider_error"])["status"],
                    media_type=connect_paths.JSON_TYPE, headers={**HEADERS, **refusal_headers(code)})


def outdated(language: str) -> Response:
    """To a message of a page that does not name the accounts it shows. Such a page words a refusal from codes of
    its own and knows none for this, so it gets the hint as the text of an answer that ends right away. It names no
    answer as begun: after a reload the page asks for it, finds none and brings the message back."""
    hint = i18n.t(OUTDATED, language)
    return Response(sse_pack("delta", {"text": hint}) + sse_pack("error", {"code": "cancelled"}),
                    media_type=connect_paths.EVENT_STREAM, headers=STREAM_HEADERS)


class Held:
    """One answer's part of HELD_BYTES."""

    def __init__(self):
        self.size = 0

    def keep(self, size: int) -> None:
        global held
        size = size if size > USUAL_BYTES else 0
        held += size - self.size
        self.size = size
        if size and held > HELD_BYTES:
            self.free()
            raise LineError("busy")

    def free(self) -> None:
        global held
        held -= self.size
        self.size = 0


async def collected(exchange: Exchange, status: int, limit: int = FRAME_BYTES) -> Response:
    """The whole JSON answer, which ends the exchange. LineError when it does not come whole."""
    body, room, until = bytearray(), Held(), time.monotonic() + ANSWER_SECONDS
    try:
        while True:
            part = await exchange.read(max(0.0, until - time.monotonic()))
            if part is None:
                break
            body += part
            if len(body) > limit:
                raise LineError("too_large")
            room.keep(len(body))
        # In here: whoever leaves now gives the room back, too.
        await exchange.close()
    except BaseException:
        room.free()
        raise
    if status == 204:
        room.free()
        return Response(status_code=204, headers=HEADERS)
    response = Response(bytes(body), status_code=status, media_type=connect_paths.JSON_TYPE, headers=HEADERS)
    # A slow browser keeps it here for long.
    weakref.finalize(response, room.free)
    return response


class RelayResponse(Response):
    """An event stream or a file, part by part. A browser that leaves ends it
    at once, not with the next part."""

    def __init__(self, exchange: Exchange, status: int, media_type: str, *, on_end=None):
        self.exchange, self.stream = exchange, media_type == connect_paths.EVENT_STREAM
        self.on_end = on_end
        super().__init__(None, status_code=status, headers=STREAM_HEADERS if self.stream else FILE_HEADERS,
                         media_type=media_type)
        # Its length is known only at its end.
        self.raw_headers = [(name, value) for name, value in self.raw_headers if name != b"content-length"]

    async def __call__(self, scope, receive, send):
        gone = asyncio.ensure_future(until_gone(receive))
        passing = asyncio.ensure_future(self._stream(send) if self.stream else self._file(send))
        try:
            await asyncio.wait({gone, passing}, return_when=asyncio.FIRST_COMPLETED)
            if passing.done():
                try:
                    passing.result()
                except OSError:
                    # The browser left while a part was written.
                    pass
        finally:
            for task in (gone, passing):
                task.cancel()
            await asyncio.gather(gone, passing, return_exceptions=True)
            await self.exchange.close()
            if self.on_end is not None:
                self.on_end()

    async def _start(self, send):
        await send({"type": "http.response.start", "status": self.status_code, "headers": self.raw_headers})

    async def _file(self, send):
        await self._start(send)
        size = 0
        while True:
            try:
                part = await self.exchange.read(FILE_PART_SECONDS)
            except (LineError, asyncio.TimeoutError):
                # Without its last part the transfer counts as broken off, so
                # no browser keeps half a file as a whole one.
                return
            size += len(part or b"")
            if size > connect_paths.FILE_BYTES:
                return
            await send({"type": "http.response.body", "body": part or b"", "more_body": part is not None})
            if part is None:
                return

    async def _stream(self, send):
        async def write(data, more=True):
            await send({"type": "http.response.body", "body": data, "more_body": more})

        await self._start(send)
        await write(SSE_PADDING.encode())
        room = Held()
        try:
            await self._frames(write, room)
        finally:
            room.free()

    async def _frames(self, write, room):
        # Only whole frames pass on: a keepalive or our own error in the
        # middle of one would make the browser read two broken ones.
        rest = bytearray()
        while True:
            try:
                part = await self.exchange.read(SSE_KEEPALIVE_INTERVAL_SECONDS)
            except asyncio.TimeoutError:
                await write(b": keepalive\n\n")
                continue
            except LineError as exc:
                return await write(self._error(exc.code), more=False)
            if part is None:
                return await write(bytes(rest), more=False)
            # Only the new part is searched: a final frame has many of them.
            searched = max(0, len(rest) - len(FRAME_END) + 1)
            rest += part
            end = rest.rfind(FRAME_END, searched)
            if end >= 0:
                end += len(FRAME_END)
                await write(bytes(rest[:end]))
                del rest[:end]
            if len(rest) > FRAME_BYTES:
                return await write(self._error("too_large"), more=False)
            try:
                room.keep(len(rest))
            except LineError as exc:
                return await write(self._error(exc.code), more=False)

    @staticmethod
    def _error(code: str) -> bytes:
        # The run goes on without the line: the page asks /live for the rest.
        fields = {"recoverable": True, "recovery_state": "running"} if code == "device_offline" else {}
        return f"event: error\ndata: {json.dumps({**failure(code), **fields})}\n\n".encode()


async def until_gone(receive):
    while (await receive()).get("type") != "http.disconnect":
        pass
