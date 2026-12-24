"""Hands the users' computers over to the process that took this one's place.

A host that deploys without a gap sends the public address to the new process
first and ends the old one minutes later. A computer keeps the line it has, so
for those minutes it hangs on the old process while every page asks the new
one, which knows no computer and says "offline".

So this process looks who answers at the public address. Once that was itself
and now is another one, it closes its lines as at a shutdown; the programs
connect anew at once and reach the new one. It closes them and nothing more:
if the address leads back here, they are welcome again.
"""
from __future__ import annotations

import asyncio
import logging
import secrets

import httpx

from app.core.observability import safe_exception
from app.core.site import SITE_URL

INSTANCE = secrets.token_hex(8)
HEADER = "X-Consens-Instance"
LOOK_SECONDS = 5
# After failures in a row: the address may be down for longer.
LONGEST_PAUSE = 60
# One stray answer while the host switches is no handover.
SURE = 2


class Handover:
    def __init__(self, hand_over, *, mine=INSTANCE):
        self._hand_over, self._mine = hand_over, mine
        self._public = False
        self._others = 0

    def saw(self, instance: str | None) -> None:
        """Who answered at the public address; None when nobody who says it."""
        if not instance:
            return
        if instance == self._mine:
            self._public, self._others = True, 0
            return
        # A process that was never public is the new one, still being checked.
        if not self._public:
            return
        self._others += 1
        if self._others >= SURE:
            self._public, self._others = False, 0
            logging.info("Connect lines handed over to the next process")
            self._hand_over()


async def watch_loop(hub, views, *, client=None, sleep=asyncio.sleep) -> None:
    """Asks only while computers are connected here."""
    def hand_over():
        hub.end_all("shutdown")
        views.end_all()

    handover, failures = Handover(hand_over), 0
    async with client or httpx.AsyncClient(timeout=5, headers={"User-Agent": "consens-handover"}) as http:
        while True:
            if hub.count():
                try:
                    handover.saw((await http.get(f"{SITE_URL}/api/build")).headers.get(HEADER))
                    failures = 0
                except httpx.HTTPError as exc:
                    failures += 1
                    logging.debug("Connect handover look failed category=%s", safe_exception(exc))
            await sleep(min(LOOK_SECONDS * 2 ** failures, LONGEST_PAUSE))
