"""Chats that leave the list of the sidebar and come back, frame by frame
(sidebar-glide.js): one motion, no jump where it begins or ends."""
import pytest
from playwright.sync_api import expect
from test_connect_frontend import DARK, DESKTOP, PHONE, _iso, chat_row, open_app, phase4_server, suffix  # noqa: F401 - pytest finds the server here
from test_connect_tasks_frontend import TASKS
from test_plan_chat_projects_frontend import Shelf

BELOW = "Darunter"

# Where the row below stands, frame by frame, until `window.__seen` is read.
WATCH = """title => {
  const seen = window.__seen = [], frames = window.__rowFrames = [];
  const row = [...document.querySelectorAll('#bookmarksContainer .bookmark')].find(node => node.textContent.includes(title));
  const look = () => { if (window.__seen !== seen) return; frames.push(document.timeline.currentTime);
    seen.push(row.getBoundingClientRect().top); requestAnimationFrame(look); };
  look();
}"""
# Four chats go out of the list, or come back to it.
TURN = """() => App.sidebarGlide.run(() => document.querySelectorAll('#bookmarksContainer .bookmark').forEach(row => {
  if (row.textContent.includes('Darüber')) row.classList.toggle('is-undo-pending'); }), { rows: true })"""


def opened(browser, server, view):
    shelf = Shelf(chats=[*(chat_row(number, f"Darüber {number}", provider="claude", timestamp=_iso(seconds=-number)) for number in range(1, 5)),
                         chat_row(8, BELOW, provider="claude", timestamp=_iso(seconds=-30))])
    context, page = open_app(browser, server, shelf, view, before=TASKS)
    if view[0] < 700:
        page.locator("#toggleSidebarButton").click()
    expect(page.locator("#bookmarksContainer .bookmark", has_text=BELOW)).to_be_visible()
    page.wait_for_timeout(600)
    return context, page


def steps(page, turn):
    """How far the row below went in each frame, from before the change until it rests."""
    page.evaluate(WATCH, BELOW)
    page.wait_for_timeout(60)
    turn()
    page.wait_for_timeout(800)
    tops = page.evaluate("() => { const seen = window.__seen; window.__seen = null; return seen; }")
    return [round(after - before, 1) for before, after in zip(tops, tops[1:], strict=False)]


def nothing_left(page):
    assert page.locator("#bookmarksContainer").locator(".is-ghost, [inert]").count() == 0


@pytest.mark.parametrize("view", [DARK, PHONE], ids=suffix)
def test_the_rows_below_glide_in_one_piece(browser, phase4_server, view):
    context, page = opened(browser, phase4_server, view)
    try:
        for leaves in (True, False):
            moved = steps(page, lambda: page.evaluate(TURN))
            way = sum(moved)
            assert (way < 0) == leaves and abs(way) > 140, moved
            on_the_way = [step for step in moved if step]
            assert all((step < 0) == leaves for step in on_the_way), ("never back", moved)
            assert max(map(abs, on_the_way)) < abs(way) * .3, ("no jump", moved)
            assert abs(on_the_way[-1]) <= 2, ("it comes to rest", moved)
            assert len(on_the_way) >= 8, moved
            nothing_left(page)
    finally:
        context.close()


def test_a_quick_undo_turns_the_motion_around_where_it_stands(browser, phase4_server):
    context, page = opened(browser, phase4_server, DESKTOP)
    try:
        below = page.locator("#bookmarksContainer .bookmark", has_text=BELOW)
        rest = below.bounding_box()["y"]

        def quickly():
            for pause in (110, 80, 120, 0):
                page.evaluate(TURN)
                page.wait_for_timeout(pause)
        moved = steps(page, quickly)
        assert max(map(abs, moved)) < 70, moved
        assert below.bounding_box()["y"] == rest
        nothing_left(page)
    finally:
        context.close()


def test_reduced_motion_shows_the_result_at_once(browser, phase4_server):
    context, page = opened(browser, phase4_server, DESKTOP)
    try:
        page.emulate_media(reduced_motion="reduce")
        moved = [step for step in steps(page, lambda: page.evaluate(TURN)) if step]
        assert len(moved) == 1, moved
        nothing_left(page)
    finally:
        context.close()
