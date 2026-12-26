"""The browser of a chat's AI beside the chat (docs/connect.md "Der Browser der
KI", connect/screen.mjs, static/js/browser-view.js).

The page of consens.io keeps one WebSocket to this server for it, and what goes
over it runs through the computer's line for views (connect_views.py) as one
connection. Pictures come this way and clicks and keys go the other, passwords
among them: this module knows neither. It carries bytes and says who may have
them carried. Nothing is parsed, kept or logged.

The view is a random name which the computer gave an approved device after its
signature. An account alone opens nothing.
"""
from __future__ import annotations

import asyncio
import logging

from app.core.observability import safe_exception
from app.services import connect_views
from app.services.agent_app_tunnel import Refused

# How the page learns why the line ended (static/js/browser-view.js CLOSED).
FORBIDDEN, OVER, OFFLINE, BUSY = 4401, 4404, 4409, 4429
_CODES = {"over": OVER, "offline": OFFLINE, "busy": BUSY, "much": BUSY}
# A pasted text is the largest thing a page sends.
MOST_MESSAGE = 1024 * 1024 + 4
# A sharp picture is about 400 KB and should not wait halfway for leave to go on.
AHEAD_BYTES = 512 * 1024
SEND_SECONDS = 20
WATCH_SECONDS = 15


async def serve(websocket, uid: str, device_id: str, view: str, online) -> None:
    """Carries both ways until one of them ends."""
    code = OVER
    stream = None
    line = connect_views.lines
    try:
        if not connect_views.valid(device_id, view, "0" * 16):
            return
        if not online():
            code = OFFLINE
            return
        named = connect_views.View(uid, device_id, view, "")
        stream = await line.open(named, online, lasting=True, screen=True)
        await stream.grant(AHEAD_BYTES)
        logging.info("Connect screen open device=%s", device_id)
        code = await _carry(websocket, stream, line.get(uid, device_id), online)
    except Refused as exc:
        code = _CODES.get(str(exc), OVER)
    except Exception as exc:
        logging.debug("Connect screen ended category=%s", safe_exception(exc))
        code = OFFLINE
    finally:
        if stream is not None:
            await asyncio.shield(stream.close())
        await end(websocket, code)


async def end(websocket, code: int) -> None:
    try:
        # The proxies in front of the server swallow the code of a close.
        await asyncio.wait_for(websocket.send_json({"end": code}), SEND_SECONDS)
        await asyncio.wait_for(websocket.close(code=code), SEND_SECONDS)
    except Exception as exc:
        logging.debug("Connect screen close failed category=%s", safe_exception(exc))


async def _carry(websocket, stream, line, online) -> int:
    async def to_page() -> int:
        while data := await stream.read():
            await asyncio.wait_for(websocket.send_bytes(data), SEND_SECONDS)
        return OVER

    async def to_computer() -> int:
        while True:
            message = await websocket.receive()
            data = message.get("bytes")
            if message["type"] != "websocket.receive" or data is None or len(data) > MOST_MESSAGE:
                return OVER
            await stream.write(data)

    async def watch() -> int:
        while True:
            await asyncio.sleep(WATCH_SECONDS)
            # What it carried counts for the hour of the account while it is open, not only with the next one.
            if line is None or connect_views.lines.spent(line):
                return BUSY

    tasks = [asyncio.ensure_future(task) for task in (to_page(), to_computer(), watch())]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        try:
            return next(iter(done)).result()
        except (ConnectionError, asyncio.TimeoutError):
            return OVER if online() else OFFLINE
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
