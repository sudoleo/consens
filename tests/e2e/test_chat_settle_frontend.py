"""The check beside a chat's "…" in the sidebar (chat-settle.js): one click
settles the chat, the next one comes to stand under the same pointer."""
import json
import re
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from test_connect_frontend import DARK, DESKTOP, MAC, PHONE, _iso, _json, chat_row, open_app, phase4_server, shot, suffix  # noqa: F401 - pytest finds the server here
from test_connect_tasks_frontend import TASKS, groups, task
from test_plan_chat_projects_frontend import MOVE, Shelf
from test_sidebar_motion_frontend import WATCH

FOLDER = {"project": {"id": "aaaaaaaaaaa1", "name": "website", "access": "folder"}}
LONG = "Ein Chat mit einem Namen, der länger ist als die Leiste und am Ende verblasst"
PROJECT = [f"Projekt {number}" for number in range(1, 4)]
FILES = [LONG, *(f"Ordner {number}" for number in range(2, 5))]
PLAIN = [f"Allein {number}" for number in range(1, 7)]


class Desk(Shelf):
    """Chats in a project, in a folder of the computer and on their own, there and at consens."""

    def __init__(self):
        rows = [chat_row(number, title, provider="claude", timestamp=_iso(minutes=-number), **(FOLDER if title in FILES else {}))
                for number, title in enumerate([*PROJECT, *FILES], 1)]
        super().__init__(filed={row["id"]: MOVE for row in rows[:3]}, chats=rows)
        self.saved = [chat_row(0x40 + number, title, timestamp=_iso(minutes=-20 - number), model_label="Claude Opus 5.6") for number, title in enumerate(PLAIN)]
        self.sent = []

    def routes(self):
        return {**super().routes(), re.compile(r"^https?://[^/]+/bookmarks/(\w+/archive|bulk)$"): self.keep}

    def keep(self, route):
        path, body = urlsplit(route.request.url).path, route.request.post_data_json
        if path.endswith("/bulk"):
            self.sent.append((body["action"], len(body["ids"])))
            return _json(route, {"status": "success", "done": body["ids"], "missing": []})
        row = next(row for row in self.saved if row["id"] == path.split("/")[2])
        self.sent.append(("archive" if body["archived"] else "unarchive", 1))
        return _json(route, {"status": "success", "bookmark": {**row, "archived": body["archived"]}})

    def reach(self, route):
        match = re.search(r"/bookmarks/(\w+)/archive$", urlsplit(route.request.url).path)
        if not match:
            return super().reach(route)
        archived = route.request.post_data_json["archived"]
        self.sent.append(("archive" if archived else "unarchive", 1))
        return _json(route, {"status": "success", "bookmark": {**next(row for row in self.chats if row["id"] == match[1]), "archived": archived}})


def desk(browser, server, view=DESKTOP, tasks=()):
    computer = Desk()
    before = f"window.__firstTasks = {json.dumps(list(tasks))};" + TASKS
    context, page = open_app(browser, server, computer, view, before=before)
    if view[0] < 700:
        page.locator("#toggleSidebarButton").click()
    expect(row(page, PLAIN[-1])).to_be_attached()
    expect(row(page, FILES[1])).to_be_visible()
    page.wait_for_timeout(600)
    return context, page, computer


def row(page, title):
    return page.locator("#bookmarksContainer .bookmark[data-id]", has_text=title)


def check(page, title):
    return row(page, title).locator(".bookmark-settle-button")


def titles(page):
    return [title for group in groups(page).values() for title in group]


def point(page, title):
    """The pointer rests on the row's check from here on."""
    row(page, title).hover()
    box = check(page, title).bounding_box()
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)


def notice(page):
    return page.locator("#appToasts .toast.is-shown, #appToasts > .is-shown")


@pytest.mark.parametrize("title, below", [(PROJECT[0], PROJECT[1]), (FILES[1], FILES[2]), (PLAIN[1], PLAIN[2])], ids=["projekt", "ordner", "allein"])
def test_one_click_settles_a_chat_and_undo_brings_it_back(browser, phase4_server, title, below):
    context, page, computer = desk(browser, phase4_server)
    try:
        before, place = titles(page), row(page, title).bounding_box()
        assert check(page, title).count() == 0, "nothing there until somebody points at the row"
        point(page, title)
        button, more = check(page, title), row(page, title).locator(".bookmark-menu-button")
        expect(button).to_have_css("opacity", "1")
        expect(button).to_have_attribute("aria-label", f"„{title}“ als erledigt markieren")
        ours, theirs = button.bounding_box(), more.bounding_box()
        assert ours["x"] + ours["width"] <= theirs["x"] + 1 and abs(ours["y"] + ours["height"] / 2 - theirs["y"] - theirs["height"] / 2) <= 1
        assert row(page, title).bounding_box() == place, "the row keeps its size"
        page.mouse.down()
        page.mouse.up()
        expect(row(page, title)).to_have_count(0)
        page.wait_for_timeout(500)
        assert titles(page) == [name for name in before if name != title]
        assert abs(row(page, below).bounding_box()["y"] - place["y"]) < 1
        assert page.locator("#bookmarksContainer .is-ghost").count() == 0
        expect(notice(page)).to_contain_text("Chat erledigt")
        notice(page).get_by_role("button", name="Rückgängig").click()
        expect(row(page, title)).to_be_visible()
        page.wait_for_timeout(500)
        assert titles(page) == before
        assert computer.sent == [("archive", 1), ("unarchive", 1)]
        assert page.evaluate("() => (window.__asked || []).length") == 0 and page.locator("body.is-hero").count(), "no chat was opened"
    finally:
        context.close()


@pytest.mark.parametrize("first", [PROJECT[0], FILES[0], PLAIN[0]], ids=["projekt", "ordner", "allein"])
def test_three_in_a_row_without_moving_the_pointer(browser, phase4_server, first):
    context, page, computer = desk(browser, phase4_server)
    try:
        before = titles(page)
        at = before.index(first)
        point(page, first)
        for number in range(3):
            page.mouse.down()
            page.mouse.up()
            expect(row(page, before[at + number])).to_have_count(0)
            page.wait_for_timeout(430)
        assert titles(page) == before[:at] + before[at + 3:]
        expect(notice(page)).to_have_count(1)
        expect(notice(page)).to_contain_text("3 Chats erledigt")
        notice(page).get_by_role("button", name="Rückgängig").click()
        expect(row(page, first)).to_be_visible()
        page.wait_for_timeout(500)
        assert titles(page) == before
    finally:
        context.close()


@pytest.mark.parametrize("title", [FILES[1], FILES[-1], PROJECT[1], PLAIN[0]], ids=["ordner", "ordner-ende", "projekt", "allein"])
def test_the_list_closes_in_one_motion_and_opens_again(browser, phase4_server, title):
    context, page, _ = desk(browser, phase4_server)
    below = PLAIN[1]

    def steps(act):
        page.evaluate(WATCH, below)
        act()
        page.wait_for_timeout(750)
        tops, frames = page.evaluate("() => { const seen = window.__seen; window.__seen = null; return [seen, window.__rowFrames]; }")
        # A busy browser can miss a paint. Measure speed per 60 Hz frame and
        # keep the raw displacement for the check that Undo returns to the start.
        moved = [(after - before, max(1, (frames[i + 1] - frames[i]) * .06))
                 for i, (before, after) in enumerate(zip(tops, tops[1:])) if abs(after - before) >= .1]
        return [distance / elapsed for distance, elapsed in moved], tops[-1] - tops[0]
    try:
        page.set_viewport_size({"width": 1280, "height": 1100})
        page.wait_for_timeout(300)
        point(page, title)
        shut, closed = steps(lambda: (page.mouse.down(), page.mouse.up()))
        back, opened = steps(lambda: notice(page).get_by_role("button", name="Rückgängig").click())
        for moved, sign in ((shut, -1), (back, 1)):
            assert all(step * sign > 0 for step in moved), ("one way", moved)
            assert len(moved) >= 8 and max(map(abs, moved)) < 8 and abs(moved[-1]) <= 1, ("no jump", moved)
        assert abs(closed + opened) < 1
    finally:
        context.close()


def test_a_double_click_settles_one_chat_and_opens_none(browser, phase4_server):
    context, page, computer = desk(browser, phase4_server)
    try:
        before = titles(page)
        point(page, PLAIN[0])
        for pause in (90, 0):
            page.mouse.down()
            page.mouse.up()
            page.wait_for_timeout(pause)
        page.wait_for_timeout(700)
        assert titles(page) == [name for name in before if name != PLAIN[0]]
        assert computer.sent == [("archive", 1)]
        expect(page.locator("#bookmarksContainer .is-active")).to_have_count(0)
        # The next one has its check under the pointer that never moved.
        expect(check(page, PLAIN[1])).to_have_css("opacity", "1")
    finally:
        context.close()


def test_a_chat_at_work_has_no_check(browser, phase4_server):
    context, page, _ = desk(browser, phase4_server, tasks=[task(5, FILES[1])])
    try:
        expect(row(page, FILES[1])).to_have_attribute("data-task", "running")
        row(page, FILES[1]).hover()
        expect(check(page, FILES[1])).to_have_count(0)
        row(page, FILES[1]).locator(".bookmark-menu-button").click()
        expect(page.locator(".bookmark-menu")).to_be_visible()
        expect(page.locator('.bookmark-menu-item[data-action="settle"]')).to_have_count(0)
        page.keyboard.press("Escape")
        # It begins while the pointer rests there.
        point(page, FILES[2])
        expect(check(page, FILES[2])).to_be_visible()
        page.evaluate("t => window.__tasks({ tasks: [t] })", task(6, FILES[2]))
        expect(check(page, FILES[2])).to_be_hidden()
    finally:
        context.close()


def test_the_keyboard_goes_on_to_the_next_row(browser, phase4_server):
    context, page, computer = desk(browser, phase4_server)
    try:
        row(page, PLAIN[0]).locator("> p").focus()
        page.keyboard.press("Tab")
        expect(check(page, PLAIN[0])).to_be_focused()
        page.keyboard.press("Enter")
        expect(check(page, PLAIN[1])).to_be_focused()
        page.keyboard.press("Enter")
        expect(check(page, PLAIN[2])).to_be_focused()
        assert computer.sent == [("archive", 1)] * 2
        expect(notice(page)).to_contain_text("2 Chats erledigt")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK], ids=suffix)
def test_the_name_gives_way_without_wrapping_anew(browser, phase4_server, view):
    context, page, _ = desk(browser, phase4_server, view)
    try:
        for title in (LONG, PROJECT[1], PLAIN[2]):
            row(page, title).scroll_into_view_if_needed()
            before = row(page, title).bounding_box(), row(page, title).locator("> p").bounding_box()
            point(page, title)
            page.wait_for_timeout(200)
            assert (row(page, title).bounding_box(), row(page, title).locator("> p").bounding_box()) == before
            shot(page, f"erledigen-{[LONG, PROJECT[1], PLAIN[2]].index(title)}-{suffix(view)}")
    finally:
        context.close()


def test_a_finger_gets_no_check(browser, phase4_server):
    context, page, _ = desk(browser, phase4_server, PHONE)
    try:
        row(page, PLAIN[0]).locator("> p").focus()
        assert page.locator(".bookmark-settle-button:visible").count() == 0
    finally:
        context.close()


def test_the_open_chat_is_settled_by_its_command(browser, phase4_server):
    context, page, computer = desk(browser, phase4_server)
    try:
        assert page.evaluate("() => App.commands.run('settle')") is False
        row(page, FILES[1]).click()
        expect(row(page, FILES[1])).to_have_class(re.compile("is-active"))
        page.wait_for_function("() => App.commands.run('settle')")
        expect(row(page, FILES[1])).to_have_count(0)
        assert computer.sent == [("archive", 1)]
    finally:
        context.close()
