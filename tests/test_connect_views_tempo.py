"""How a computer that sends without a pause shares the server's time (connect_views.serve)."""
import time

import pytest

from app.services import connect_views
from app.services.connect_views import HEAD

pytestmark = pytest.mark.tempo


def test_a_computer_that_never_pauses_leaves_the_server_to_others():
    """The WebSocket hands over what has arrived without giving way itself."""
    import asyncio

    class Socket:
        taken = 0

        async def receive(self):
            self.taken += 1
            return {"type": "websocket.receive", "bytes": HEAD.pack(connect_views.PING, 0)} if self.taken <= 30_000 else {"type": "websocket.disconnect"}

        async def send_bytes(self, data):
            pass

        async def send_text(self, text):
            pass

        async def close(self, code):
            pass

    async def run():
        websocket, turns = Socket(), []
        line = asyncio.ensure_future(connect_views.serve(websocket, "somebody", "0" * 16, lambda: True))
        until_ = time.monotonic() + 1
        while time.monotonic() < until_ and not line.done():
            turns.append(websocket.taken)
            await asyncio.sleep(0.001)
        line.cancel()
        await asyncio.gather(line, return_exceptions=True)
        return websocket.taken, turns

    taken, turns = asyncio.run(run())
    assert len(turns) > 10
    # What it may send at once and in one second, and no more.
    assert taken < 2 * connect_views.FRAMES_PER_SECOND + connect_views.FRAME_BURST
