"""A computer whose program finds a chat's folder by itself (GET /access
`auto_folder`): the built page shows the folder in the list of chats alone, and
the choice of access is a row in the (+) menu until less than everything is
picked. What an older program gets is in test_connect_access.py.

With FOLDER_SHOTS=<directory> the views are kept there as pictures.
"""
import base64
import os
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from test_connect_access import PLACES, WEBSITE, Station, start
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    DESKTOP, MAC, PHONE, _json, chat_row, phase4_server, settled, turn)

TITLE = "Kontaktseite umbauen"
PLACE = {"id": WEBSITE, "name": "website", "access": "all", "keyed": True}
SIZES = pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=["desktop", "handy"])


class Finder(Station):
    def __init__(self):
        rows = [chat_row(1, TITLE, provider="claude", project=PLACE), chat_row(2, "Zug oder Flug", provider="claude")]
        answer = turn(1, "Bau die Kontaktseite um.", "Die Kontaktseite hat jetzt ein Formular.", "claude")
        answer["agent_settings"]["project"] = PLACE
        super().__init__(chats=rows, turns={rows[0]["id"]: [answer]})

    def list(self, key):
        return {**super().list(key), "auto_folder": True}


class Located(Finder):
    def list(self, key):
        return {**super().list(key), "folders": [], "folder_icons": True}

    def reach(self, route):
        line = f"/access/folders/{WEBSITE}/icon"
        if urlsplit(route.request.url).path.endswith(line):
            assert self.check("POST " + line, route.request.post_data_json) is None
            png = Path("static/favicon.png").read_bytes()
            return _json(route, {"image": "data:image/png;base64," + base64.b64encode(png).decode()})
        return super().reach(route)


def test_located_folder_has_an_icon_without_an_extra_grant(browser, phase4_server):
    context, page, _ = start(browser, phase4_server, DESKTOP, Located())
    try:
        row = page.locator(".sidebar .bookmark", has_text=TITLE)
        expect(row.locator(".folder-art img")).to_be_visible()
        assert page.evaluate("id => App.connectAccess.of(id).folders", MAC) == []
        page.evaluate("id => App.connectFolders.start(App.connectFolders.of(id))", row.get_attribute("data-id"))
        assert page.evaluate("id => App.connectAccess.forMessage(id)", MAC) == {"id": WEBSITE, "access": "all"}
    finally:
        context.close()


def keep(page, name):
    folder = os.environ.get("FOLDER_SHOTS")
    if not folder:
        return
    Path(folder).mkdir(parents=True, exist_ok=True)
    page.mouse.move(2, 2)
    page.wait_for_timeout(450)
    page.screenshot(path=str(Path(folder) / f"{name}.png"))


def nowhere(page):
    """No button for the folder, and no room kept for one."""
    expect(page.locator("#composerAccess")).to_have_count(0)
    expect(page.locator(".has-access-picker, .has-place, .has-choice")).to_have_count(0)
    assert page.evaluate("() => document.documentElement.scrollWidth <= document.documentElement.clientWidth")


def access_row(page):
    page.locator("#attachTrigger").click()
    row = page.locator("#attachPlaceOption")
    settled(page.locator("#attachMenu"))
    expect(row).to_be_visible()
    return row


@SIZES
def test_the_folder_stands_in_the_list_alone(browser, phase4_server, view):
    phone, name = view is PHONE, "handy" if view is PHONE else "desktop"
    context, page, _ = start(browser, phase4_server, view, Finder())
    try:
        nowhere(page)
        if phone:
            page.locator("#toggleSidebarButton").click()
        row = page.locator(".sidebar .bookmark", has_text=TITLE)
        expect(row.locator(".chat-place")).to_have_text("website")
        expect(row.locator(".folder-art svg")).to_be_visible()
        if phone:
            keep(page, "ordner-handy-verlauf")
        row.click()
        expect(page.locator("#agentAnswerBody")).to_contain_text("Formular")
        nowhere(page)
        keep(page, f"ordner-{name}-chat")
        option = access_row(page)
        expect(option).to_contain_text("Ganzer Computer")
        expect(option).not_to_contain_text("website")
        assert option.locator(".attach-menu-value span").evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        keep(page, f"ordner-{name}-menue")
    finally:
        context.close()


@SIZES
def test_the_access_can_be_narrowed_from_the_plus_menu_and_opened_again(browser, phase4_server, view):
    context, page, _ = start(browser, phase4_server, view, Finder())
    menu, button = page.locator(PLACES), page.locator("#composerAccess")
    try:
        row = access_row(page)
        expect(row).to_contain_text("Ordner")
        expect(row).to_contain_text("Ganzer Computer")
        row.click()
        settled(menu)
        expect(page.locator("#attachMenu")).to_be_hidden()
        expect(menu.locator('[aria-current="true"]')).to_contain_text("Ganzer Computer")
        menu.locator(f'[data-key="folder:{WEBSITE}"]').click()
        expect(menu).to_have_count(0)
        # Less than everything is said on the page again, and only there.
        expect(button).to_have_text("website")
        page.locator("#attachTrigger").click()
        expect(page.locator("#attachPlaceOption")).to_be_hidden()
        page.keyboard.press("Escape")
        expect(page.locator("#attachMenu")).to_be_hidden()
        button.click()
        settled(menu)
        menu.locator('[data-key="all"]').click()
        expect(menu).to_have_count(0)
        nowhere(page)
        assert page.evaluate("id => App.connectAccess.forMessage(id)", MAC) == {"id": "", "access": "all"}
    finally:
        context.close()


def test_the_keyboard_finds_the_access_and_comes_back(browser, phase4_server):
    context, page, _ = start(browser, phase4_server, DESKTOP, Finder())
    plus, row, menu = page.locator("#attachTrigger"), page.locator("#attachPlaceOption"), page.locator(PLACES)
    try:
        plus.focus()
        page.keyboard.press("Enter")
        settled(page.locator("#attachMenu"))
        for _ in range(12):
            if row.evaluate("node => node === document.activeElement"):
                break
            page.keyboard.press("ArrowDown")
        expect(row).to_be_focused()
        page.keyboard.press("Enter")
        settled(menu)
        assert menu.evaluate("node => node.contains(document.activeElement)")
        page.keyboard.press("Escape")
        expect(menu).to_have_count(0)
        expect(plus).to_be_focused()
        expect(plus).to_have_attribute("aria-expanded", "false")
    finally:
        context.close()
