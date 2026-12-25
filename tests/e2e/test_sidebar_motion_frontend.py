"""Opening and closing a folder or a project in the sidebar, frame by frame
(sidebar-glide.js): one motion, no jump where it begins or ends."""
import pytest
from playwright.sync_api import expect
from test_connect_frontend import DARK, DESKTOP, PHONE, _iso, chat_row, open_app, phase4_server, suffix  # noqa: F401 - pytest finds the server here
from test_connect_tasks_frontend import TASKS
from test_plan_chat_projects_frontend import MOVE, Shelf

FOLDER = {"project": {"id": "aaaaaaaaaaa1", "name": "website", "access": "folder"}}
BELOW = "Darunter"

# Where the row below stands, frame by frame, until `window.__seen` is read.
WATCH = """title => {
  const seen = window.__seen = [];
  const row = [...document.querySelectorAll('#bookmarksContainer .bookmark')].find(node => node.textContent.includes(title));
  const look = () => { if (window.__seen !== seen) return; seen.push(row.getBoundingClientRect().top); requestAnimationFrame(look); };
  look();
}"""


class Home(Shelf):
    """Four chats in a folder on the computer, three in a project and one alone, below both."""

    def __init__(self):
        super().__init__(filed={f"{number:032x}": MOVE for number in (5, 6, 7)}, chats=[
            *(chat_row(number, f"Im Ordner {number}", provider="claude", timestamp=_iso(minutes=-number), **FOLDER) for number in range(1, 5)),
            *(chat_row(number, f"Im Projekt {number}", provider="claude", timestamp=_iso(minutes=-number)) for number in range(5, 8)),
            chat_row(8, BELOW, provider="claude", timestamp=_iso(minutes=-30))])


HEADS = {"ordner": ".connect-folder", "projekt": f'.chat-project[data-project-id="{MOVE}"]'}


def opened(browser, server, view):
    context, page = open_app(browser, server, Home(), view, before=TASKS + f"localStorage.setItem('projects_open', JSON.stringify(['{MOVE}']));")
    if view[0] < 700:
        page.locator("#toggleSidebarButton").click()
    expect(page.locator("#bookmarksContainer .bookmark", has_text=BELOW)).to_be_visible()
    page.wait_for_timeout(600)
    return context, page


def head(page, kind):
    return page.locator("#bookmarksContainer " + HEADS[kind]).first.locator(".chat-project-toggle")


def steps(page, click):
    """How far the row below went in each frame, from before the click until it rests."""
    page.evaluate(WATCH, BELOW)
    page.wait_for_timeout(60)
    click()
    page.wait_for_timeout(700)
    tops = page.evaluate("() => { const seen = window.__seen; window.__seen = null; return seen; }")
    return [round(after - before, 1) for before, after in zip(tops, tops[1:], strict=False)]


def nothing_left(page):
    assert page.locator("#bookmarksContainer").locator(".is-folding, .is-gliding, [inert]").count() == 0


@pytest.mark.parametrize("kind", list(HEADS))
@pytest.mark.parametrize("view", [DARK, PHONE], ids=suffix)
def test_the_rows_below_glide_in_one_piece(browser, phase4_server, view, kind):
    context, page = opened(browser, phase4_server, view)
    try:
        for closes in (True, False):
            moved = steps(page, head(page, kind).click)
            expect(head(page, kind)).to_have_attribute("aria-expanded", str(not closes).lower())
            way = sum(moved)
            assert (way < 0) == closes and abs(way) > 90, moved
            on_the_way = [step for step in moved if step]
            assert all((step < 0) == closes for step in on_the_way), ("never back", moved)
            assert max(map(abs, on_the_way)) < abs(way) * .3, ("no jump", moved)
            assert abs(on_the_way[-1]) <= 2, ("it comes to rest", moved)
            assert len(on_the_way) >= 8, moved
            nothing_left(page)
    finally:
        context.close()


def test_quick_clicks_turn_the_motion_around_where_it_stands(browser, phase4_server):
    context, page = opened(browser, phase4_server, DESKTOP)
    try:
        toggle = head(page, "ordner")
        rest = page.locator("#bookmarksContainer .bookmark", has_text=BELOW).bounding_box()["y"]

        def quickly():
            for pause in (110, 80, 120, 0):
                toggle.evaluate("button => button.click()")
                page.wait_for_timeout(pause)
        moved = steps(page, quickly)
        assert max(map(abs, moved)) < 45, moved
        assert page.locator("#bookmarksContainer .bookmark", has_text=BELOW).bounding_box()["y"] == rest
        expect(toggle).to_have_attribute("aria-expanded", "true")
        nothing_left(page)
    finally:
        context.close()


def test_reduced_motion_shows_the_result_at_once(browser, phase4_server):
    context, page = opened(browser, phase4_server, DESKTOP)
    try:
        page.emulate_media(reduced_motion="reduce")
        moved = [step for step in steps(page, head(page, "ordner").click) if step]
        assert len(moved) == 1, moved
        nothing_left(page)
    finally:
        context.close()
