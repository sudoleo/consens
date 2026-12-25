"""Chats on the user's computer in the projects of consens, in the built page
(docs/connect.md "Projekte von consens")."""
import json
import re
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from test_connect_access import FOLDERS, WEBSITE, Station
from test_connect_frontend import CHATS, DARK, DESKTOP, MAC, OPUS, PHONE, PHONE_DARK, SAVED, _json, device, frame, leaks, open_app, phase4_server, pick, shot, suffix  # noqa: F401
from test_connect_tasks_frontend import TASKS, task

VIEWS = pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
LEASE, COSTS, LETTER = (row["id"] for row in CHATS)
MOVE, TAX = "p_umzug0000001", "p_steuer000002"
TEXT = "Wir ziehen am 1. März nach Leipzig.\nPreise in Euro."
IN_FOLDER = {"id": WEBSITE, "name": "website", "access": "folder", "keyed": True}


class Shelf(Station):
    """A station whose chats stand in projects of the account."""

    def __init__(self, *, filed=None, guides=1, online=True, text=TEXT, chats=None):
        super().__init__({**device(online=online), "access": 1, "chats": 1, **({"guides": guides} if guides else {})},
                         chats=chats or [dict(row) for row in CHATS], saved=[dict(row) for row in SAVED])
        self.filed, self.text, self.moves = dict(filed or {}), text, []

    def routes(self):
        return {**super().routes(), re.compile(r"^https?://[^/]+/bookmarks\?"): lambda route: _json(route, {
            "status": "success", "bookmarks": self.saved, "pinned": [], "has_more": False, "next_cursor": None, "plan_chats": self.filed,
            "projects": [{"id": TAX, "name": "Steuer 2026", "instructions": False}, {"id": MOVE, "name": "Umzug", "instructions": bool(self.text)}]}),
            re.compile(r"^https?://[^/]+/projects(/|$)"): self.project}

    def project(self, route):
        path = urlsplit(route.request.url).path
        if path == "/projects/plan-chats":
            body = route.request.post_data_json
            self.moves.append(body)
            for chat in body["chats"]:
                self.filed.pop(chat, None)
                if body["project_id"]:
                    self.filed[chat] = body["project_id"]
            return _json(route, {"status": "success"})
        if path.endswith("/instructions"):
            return _json(route, {"status": "success", "instructions": self.text})
        return _json(route, {"status": "success", "bookmarks": []})


def opened(browser, server, view, shelf):
    context, page = open_app(browser, server, shelf, view, before=TASKS + f"localStorage.setItem('projects_open', JSON.stringify(['{MOVE}']));")
    if view[0] < 700:
        page.locator("#toggleSidebarButton").click()
    expect(page.locator("#bookmarksContainer .chat-project")).to_have_count(2)
    page.wait_for_timeout(500)
    return context, page


def on(chat):
    return f"pc_{MAC}_{chat}"


def row(page, chat):
    return page.locator(f'#bookmarksContainer .bookmark[data-id="{on(chat)}"]')


def folder(page, id):
    return page.locator(f'#bookmarksContainer .chat-project[data-project-id="{id}"]')


def pull(page, node, target, name=None):
    """From the middle of one row onto another, as a hand does it."""
    start, end = node.bounding_box(), target.bounding_box()
    page.mouse.move(start["x"] + 60, start["y"] + start["height"] / 2)
    page.mouse.down()
    page.mouse.move(start["x"] + 62, start["y"] + start["height"] / 2 + 10, steps=3)
    page.mouse.move(end["x"] + 70, end["y"] + end["height"] / 2, steps=8)
    page.wait_for_timeout(60)
    if name:
        shot(page, name)
    page.mouse.up()


@VIEWS
def test_a_project_holds_chats_from_consens_and_from_the_computer(browser, phase4_server, view):  # noqa: F811
    shelf = Shelf(filed={LEASE: MOVE})
    shelf.saved[0]["project_id"] = MOVE
    context, page = opened(browser, phase4_server, view, shelf)
    try:
        seen = leaks(page)
        inside = page.locator("#bookmarksContainer .bookmark.in-project:not(.is-folded) > p")
        expect(inside).to_have_text([SAVED[0]["title"], "Mietvertrag prüfen"])
        shot(page, f"projekt-{suffix(view)}")
        # The menu of a chat on the computer offers what every other one has.
        row(page, COSTS).locator(".bookmark-menu-button").dispatch_event("click", {"detail": 1})
        page.locator('.bookmark-menu-item[data-action="move"]').click()
        page.get_by_role("menuitemradio", name="Umzug").click()
        expect(inside).to_have_count(3)
        assert shelf.moves == [{"chats": [COSTS], "project_id": MOVE}]
        assert not [path for _, path, body in seen if not path.startswith("/connect/") and "Ausgaben" in body]
        # Out again, with the way back.
        row(page, LEASE).locator(".bookmark-menu-button").dispatch_event("click", {"detail": 1})
        page.locator('.bookmark-menu-item[data-action="unproject"]').click()
        expect(inside).to_have_count(2)
        # The line about the move before is still on its way out.
        page.locator("#appToasts .toast.is-shown button", has_text="Rückgängig").click()
        expect(inside).to_have_count(3)
        assert shelf.filed == {LEASE: MOVE, COSTS: MOVE}
    finally:
        context.close()


@VIEWS
def test_a_closed_project_shows_that_an_answer_is_there(browser, phase4_server, view):  # noqa: F811
    shelf = Shelf(filed={LEASE: TAX, COSTS: MOVE})
    done = json.dumps([task(int(LEASE, 16), "Mietvertrag prüfen", "done")])
    context, page = open_app(browser, phase4_server, shelf, view, before=f"window.__firstTasks = {done};{TASKS}")
    try:
        if view[0] < 700:
            page.locator("#toggleSidebarButton").click()
        dot = folder(page, TAX).locator(".task-dot")
        expect(dot).to_be_visible()
        expect(page.locator(".chat-project > .task-dot")).to_have_count(1)
        shot(page, f"projekt-fertig-{suffix(view)}")
        folder(page, TAX).locator(".chat-project-toggle").click()
        expect(dot).to_have_count(0)
        expect(row(page, LEASE).locator(".task-dot")).to_be_visible()
    finally:
        context.close()


def test_a_chat_is_pulled_onto_a_project(browser, phase4_server):  # noqa: F811
    shelf = Shelf()
    context, page = opened(browser, phase4_server, DESKTOP, shelf)
    try:
        pull(page, row(page, LEASE), folder(page, TAX), "ziehen-desktop-hell")
        expect(row(page, LEASE)).to_have_class(re.compile("in-project"))
        assert shelf.moves == [{"chats": [LEASE], "project_id": TAX}]
        expect(page.locator("[data-drop], .sidebar-drag-ghost")).to_have_count(0)
        expect(page.locator("#appToasts")).to_contain_text("Steuer 2026")
        # Let go where no project is, it stays.
        pull(page, row(page, COSTS), page.locator(".chat-list-heading").last)
        assert len(shelf.moves) == 1
    finally:
        context.close()


def test_a_project_stays_whole_while_the_computer_is_away(browser, phase4_server):  # noqa: F811
    shelf = Shelf(filed={LEASE: MOVE})
    context, page = opened(browser, phase4_server, DESKTOP, shelf)
    try:
        expect(row(page, LEASE)).to_have_class(re.compile("in-project"))
        page.wait_for_timeout(300)
        shelf.devices[0]["online"] = False
        page.reload()
        expect(row(page, LEASE)).to_have_class(re.compile("in-project"))
        page.wait_for_function("() => App.connect?.status() === 'ready'")
        expect(row(page, LEASE)).to_have_class(re.compile("is-away"))
        shot(page, "rechner-aus-desktop-hell")
    finally:
        context.close()


@VIEWS
def test_a_new_chat_begins_in_the_folder_and_shows_the_instructions_once(browser, phase4_server, view):  # noqa: F811
    shelf = Shelf(filed={LEASE: MOVE}, chats=[{**CHATS[0], "project": IN_FOLDER}, *(dict(row) for row in CHATS[1:])])
    context, page = opened(browser, phase4_server, view, shelf)
    try:
        pick(page, OPUS)
        page.wait_for_function("id => App.connectAccess.of(id)?.status === 'ready'", arg=MAC)
        page.evaluate("id => App.chatProjects.arm(id)", MOVE)
        if view[0] < 700:
            page.evaluate("() => document.querySelector('.sidebar').classList.contains('active') && document.getElementById('toggleSidebarButton').click()")
        expect(page.locator("#composerAccess")).to_have_text(FOLDERS[0]["name"])
        page.locator("#questionInput").fill("Was fehlt noch?")
        page.locator("#sendButton").click()
        dialog = page.locator("#appConfirmDialog[open]")
        expect(dialog).to_contain_text("Anweisungen von „Umzug“ mitschicken?")
        expect(dialog.locator("#appConfirmBody")).to_have_text(TEXT)
        assert not page.evaluate("() => window.__asked"), "nothing goes out before the answer"
        shot(page, f"anweisungen-{suffix(view)}")
        dialog.get_by_role("button", name="Mitschicken").click()
        page.wait_for_function("() => window.__asked?.length === 1")
        body = page.evaluate("() => window.__asked[0].body")
        assert body["project_instructions"] == TEXT and body["project"] == {"id": WEBSITE, "access": "folder"}
        chat = body["chat_id"]
        assert shelf.moves == [{"chats": [chat], "project_id": MOVE}]
        assert page.evaluate("text => !localStorage.getItem('consensio.planProject.v1').includes(text)", "Leipzig")
    finally:
        context.close()


def test_a_computer_that_knows_no_instructions_is_named_once(browser, phase4_server):  # noqa: F811
    shelf = Shelf(filed={LEASE: MOVE}, guides=0)
    context, page = opened(browser, phase4_server, DESKTOP, shelf)
    try:
        pick(page, OPUS)
        page.wait_for_function("id => App.connectAccess.of(id)?.status === 'ready'", arg=MAC)
        page.evaluate("id => App.chatProjects.arm(id)", MOVE)
        page.locator("#questionInput").fill("Was fehlt noch?")
        page.locator("#sendButton").click()
        page.wait_for_function("() => window.__asked?.length === 1")
        assert "project_instructions" not in page.evaluate("() => window.__asked[0].body")
        expect(page.locator("#appToasts")).to_contain_text("sobald consens dort aktuell ist")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, (320, 568, "light")], ids=["desktop", "handy-klein"])
def test_long_instructions_leave_the_answer_in_sight(browser, phase4_server, view):  # noqa: F811
    context, page = opened(browser, phase4_server, view, Shelf())
    try:
        page.evaluate("text => { App.confirm({ title: 'Anweisungen', body: text, confirmLabel: 'Mitschicken', cancelLabel: 'Weglassen' }); }", "Preise in Euro. " * 500)
        page.wait_for_timeout(600)
        for name in ("Mitschicken", "Weglassen"):
            box = page.locator("#appConfirmDialog").get_by_role("button", name=name).bounding_box()
            assert box["y"] > 0 and box["y"] + box["height"] <= view[1]
        assert page.locator("#appConfirmBody").evaluate("node => node.scrollHeight > node.clientHeight")
    finally:
        context.close()


@pytest.mark.parametrize("filled", [True, False], ids=["projekte", "leer"])
@pytest.mark.parametrize("view", [(1440, 900, "light"), PHONE_DARK, (320, 640, "light")], ids=lambda view: str(view[0]))
def test_the_chats_of_computers_never_reached_are_named_once(browser, phase4_server, view, filled):  # noqa: F811
    shelf = Shelf(filed={LEASE: MOVE} if filled else {}, online=False)
    shelf.devices.append({**shelf.devices[0], "id": "b" * 16, "name": "Mac mini"})
    if not filled:
        shelf.saved.clear()
    context, page = opened(browser, phase4_server, view, shelf)
    try:
        page.route("**/bookmarks/search", lambda route: _json(route, {"results": []}))
        note = page.locator("#planChatsAway")
        name = f"{'projekte' if filled else 'leer'}-{view[0]}"
        search = page.locator("#chatSearch")
        both = "Chats auf 2 deiner Computer erscheinen, sobald sie erreichbar sind."

        def look(words):
            search.evaluate("(field, words) => { field.value = words; field.dispatchEvent(new Event('input', { bubbles: true })); }", words)

        expect(note).to_have_text(both)
        assert page.evaluate("() => document.getElementById('bookmarksContainer').lastElementChild.id") == "planChatsAway"
        shot(page, f"rechner-aus-{name}")
        # A search did not look there either.
        look("zzz")
        expect(page.locator("#bookmarksSearchEmpty")).to_be_visible()
        expect(note).to_have_text(both)
        expect(page.locator("#bookmarksSearchNote")).to_have_count(0)
        shot(page, f"rechner-aus-suche-{name}")
        look("")
        expect(note).to_have_text(both)
        # Folding the project or its chats changes nothing about it.
        folder(page, MOVE).locator("button").first.click()
        expect(note).to_have_count(1)
        # One came: its chats stand in the list, the line names the other.
        shelf.devices[0]["online"] = True
        page.evaluate("() => App.connect.load({ force: true })")
        expect(row(page, COSTS)).to_have_count(1)
        expect(note).to_have_text("Chats auf Mac mini erscheinen, sobald der Computer erreichbar ist.")
        shot(page, f"rechner-aus-eins-da-{name}")
    finally:
        context.close()
