"""The computers follow the public address to the next process."""
import asyncio

import httpx
import pytest

from app.services import connect_handover
from app.services.connect_handover import HEADER, Handover


@pytest.mark.parametrize("answers, handed", [
    (["me", "next", "next"], 1),
    # Being checked before the host switches: the old one still answers.
    (["old", "old", "old", "me"], 0),
    (["me", "next", "me", "next", "me"], 0),
    (["me", "next", None, "next"], 1),
    (["me", None, None, None], 0),
    # Done once; only after it was public again is there something to hand over.
    (["me", "next", "next", "next", "next"], 1),
    (["me", "next", "next", "me", "next", "next"], 2),
])
def test_only_a_process_that_was_public_hands_over_and_only_when_sure(answers, handed):
    calls = []
    handover = Handover(lambda: calls.append(1), mine="me")
    for answer in answers:
        handover.saw(answer)
    assert len(calls) == handed


class Lines:
    def __init__(self, count=1):
        self.connected, self.ended = count, []

    def count(self):
        return self.connected

    def end_all(self, *reason):
        self.ended.append(reason)


def watch(hub, views, answer, rounds):
    """Runs the loop for so many looks and returns its pauses."""
    pauses = []

    async def sleep(seconds):
        pauses.append(seconds)
        if len(pauses) == rounds:
            raise asyncio.CancelledError

    client = httpx.AsyncClient(transport=httpx.MockTransport(answer))
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(connect_handover.watch_loop(hub, views, client=client, sleep=sleep))
    return pauses


def test_the_loop_ends_both_kinds_of_lines_when_another_process_answers():
    hub, views, asked = Lines(), Lines(), []

    def answer(request):
        asked.append(str(request.url))
        return httpx.Response(200, headers={HEADER: connect_handover.INSTANCE if len(asked) == 1 else "next"})

    watch(hub, views, answer, 5)
    assert hub.ended == [("shutdown",)] and views.ended == [()]
    assert set(asked) == {f"{connect_handover.SITE_URL}/api/build"}


def test_nothing_is_asked_while_no_computer_is_connected():
    def answer(request):
        raise AssertionError("asked")

    assert watch(Lines(0), Lines(0), answer, 3) == [connect_handover.LOOK_SECONDS] * 3


def test_an_address_that_does_not_answer_is_asked_less_often_and_ends_no_line():
    def answer(request):
        raise httpx.ConnectError("down")

    hub = Lines()
    pauses = watch(hub, Lines(), answer, 6)
    assert pauses == sorted(pauses) and pauses[-1] == connect_handover.LONGEST_PAUSE
    assert hub.ended == []
