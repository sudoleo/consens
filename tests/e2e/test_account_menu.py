"""The account menu of the sidebar: its head, its rows by mouse and keyboard,
and the number at "Archived chats", there and in Settings on a phone."""
import json
import os
from datetime import datetime, timezone
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_mobile_navigation import with_agent_access
from test_phase4_frontend import FIREBASE_AUTH_STUB, _json, _real_firebase_page, phase4_server  # noqa: F401

ROWS = ["archivedChatsButton", "sharedLinksButton", "watchedLinksButton", "websiteLink", "logoutButton"]
LONG = ("Maximiliane von Hohenzollern-Sigmaringen", "maximiliane.von.hohenzollern-sigmaringen@verwaltung.example.com")
# Where everything a number could push aside is drawn, and whether it is cut. A label's
# box may end sooner: what it gives up is empty.
PLACES = """() => [...document.querySelectorAll('#emailPopup, #emailPopup *')].filter(node => !node.matches('.archive-count'))
  .map(node => { const box = node.getBoundingClientRect(); return [box.x, box.y, box.height, node.scrollWidth > node.clientWidth].map(Number).map(Math.round).join(); })"""


def shot(page, name):
    if folder := os.environ.get("AGENT_SCREENSHOTS"):
        Path(folder).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(Path(folder) / f"{name}.png"))


class Account:
    """The account's chats at consens and what was asked about its archive."""

    def __init__(self, settled=0, status=200):
        now = datetime.now(timezone.utc).isoformat()
        row = {"mode": "Agent", "has_consensus": True, "timestamp": now}
        self.chats = {f"open{at}": {**row, "id": f"open{at}", "title": f"Open chat {at}", "query": "Q"} for at in (1, 2)}
        self.settled = {f"old{at}": {**row, "id": f"old{at}", "title": f"Old chat {at}", "query": "Q", "archived": True, "archived_at": now}
                        for at in range(settled)}
        self.status, self.counted, self.held = status, 0, None

    def count(self, route):
        self.counted += 1
        if self.held is not None:
            self.held.append(route)
            return
        self.answer(route)

    def answer(self, route):
        _json(route, {"status": "success", "count": len(self.settled)}, self.status)

    def archive(self, route):
        archived = route.request.post_data_json["archived"]
        chat = route.request.url.split("/bookmarks/")[1].split("/")[0]
        source, target = (self.chats, self.settled) if archived else (self.settled, self.chats)
        target[chat] = {**source.pop(chat), "archived": archived, "archived_at": datetime.now(timezone.utc).isoformat() if archived else None}
        _json(route, {"status": "success", "bookmark": target[chat]})

    def routes(self, page):
        page.route("**/bookmarks?*", lambda route: _json(route, {"bookmarks": list(self.chats.values()), "pinned": [], "next_cursor": None}))
        page.route("**/bookmarks/*/archive", self.archive)
        page.route("**/bookmarks/archived", lambda route: _json(route, {"status": "success", "bookmarks": list(self.settled.values())}))
        page.route("**/bookmarks/archived/count", self.count)


def open_app(browser, server, account, *, user=("Max Plack", "max@example.com"), theme="light", agent=False):
    stub = (FIREBASE_AUTH_STUB.replace('uid + "@example.invalid"', json.dumps(user[1]))
            .replace("displayName: uid", "displayName: " + json.dumps(user[0])))

    def before(page):
        page.context.route("**/firebasejs/9.22.0/firebase-auth.js",
                           lambda route: route.fulfill(content_type="application/javascript", body=stub))
        account.routes(page)
        if agent:
            with_agent_access(page)
    return _real_firebase_page(browser, server, before_goto=before, init_script=f"localStorage.setItem('theme', '{theme}')")


def open_menu(page):
    page.locator("#accountIdentity").click()
    menu = page.locator("#emailPopup")
    expect(menu).to_be_visible()
    # Measured at rest: it comes out of the row it belongs to.
    page.wait_for_function("() => document.getElementById('emailPopup').getAnimations({subtree: true}).length === 0")
    return menu


def number(page):
    return page.locator("#archivedChatsButton .archive-count")


@pytest.mark.parametrize("theme,tier,plan", [("light", "free", "Free"), ("dark", "pro", "Pro")])
def test_the_menu_stands_whole_over_a_narrow_sidebar(browser, phase4_server, theme, tier, plan):
    context, page = open_app(browser, phase4_server, Account(settled=3), user=LONG, theme=theme)
    try:
        page.evaluate("tier => App.accountTier.set(tier)", tier)
        page.evaluate("() => document.documentElement.style.setProperty('--sidebar-width', '230px')")
        page.wait_for_function("() => document.getElementById('appSidebar').getBoundingClientRect().width === 230")
        menu = open_menu(page)
        box, row = menu.bounding_box(), page.locator(".sidebar-account").bounding_box()
        assert box["width"] > 230 and box["x"] == row["x"]
        assert 0 < box["y"] and 0 <= row["y"] - box["y"] - box["height"] <= 12
        # Not cut off by the sidebar: its right edge takes a click.
        assert page.evaluate("([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest('#archivedChatsButton'))",
                             [box["x"] + box["width"] - 14, page.locator("#archivedChatsButton").bounding_box()["y"] + 20])
        expect(menu.locator(".account-card-plan")).to_have_text(plan)
        name, mail = menu.locator(".account-card-name"), menu.locator(".account-card-email")
        expect(name).to_have_text(LONG[0])
        expect(mail).to_have_text(LONG[1])
        # One left and one right edge for the head and the rows.
        edges = page.evaluate("""() => { const at = (selector, side) => Math.round(document.querySelector('#emailPopup ' + selector).getBoundingClientRect()[side]);
          return [[at('.email-icon', 'left'), at('#archivedChatsButton svg', 'left'), at('#logoutButton svg', 'left')],
            [at('.account-card-plan', 'right'), at('.archive-count', 'right'), at('.bookmark-menu-divider', 'right')]]; }""")
        assert all(len(set(edge)) == 1 for edge in edges), edges
        mail.hover()
        tip = page.locator(".global-tooltip.visible")
        expect(tip).to_have_text(LONG[1])
        expect(tip).to_have_css("opacity", "1")
        # In front of the menu, not under it.
        assert tip.evaluate("node => Boolean(node.closest('#emailPopup'))")
        shot(page, f"menu-narrow-{theme}")
    finally:
        context.close()


def test_without_a_name_the_address_stands_once_and_a_low_window_scrolls_the_menu(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Account(), user=("", "anna.lang@example.com"))
    try:
        menu = open_menu(page)
        assert menu.locator(".account-card").inner_text().split() == ["A", "anna.lang@example.com", "Free"]
        shot(page, "menu-no-name")
        page.keyboard.press("Escape")
        page.set_viewport_size({"width": 1280, "height": 320})
        box = open_menu(page).bounding_box()
        assert box["y"] >= 8
        page.keyboard.press("End")
        expect(page.locator("#logoutButton")).to_be_in_viewport(ratio=1)
        # The drawer of a smaller window moves by a transform, which would hold a fixed menu.
        page.keyboard.press("Escape")
        page.set_viewport_size({"width": 700, "height": 820})
        page.locator("#toggleSidebarButton").click()
        page.wait_for_function("() => Math.abs(document.getElementById('appSidebar').getBoundingClientRect().left) < .01")
        box, row = open_menu(page).bounding_box(), page.locator(".sidebar-account").bounding_box()
        assert box["x"] == row["x"] and 0 <= row["y"] - box["y"] - box["height"] <= 12
    finally:
        context.close()


def test_the_keyboard_walks_the_menu_and_gives_the_focus_back(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Account(settled=1))
    try:
        opener, menu = page.locator("#accountIdentity"), page.locator("#emailPopup")
        opener.focus()
        page.keyboard.press("ArrowDown")
        for row in ROWS + ROWS[:1]:
            expect(page.locator(f"#{row}")).to_be_focused()
            page.keyboard.press("ArrowDown")
        page.keyboard.press("End")
        expect(page.locator("#logoutButton")).to_be_focused()
        page.keyboard.press("Home")
        expect(page.locator("#archivedChatsButton")).to_be_focused()
        page.keyboard.press("ArrowUp")
        expect(page.locator("#logoutButton")).to_be_focused()
        expect(opener).to_have_attribute("aria-expanded", "true")
        page.keyboard.press("Escape")
        expect(menu).to_be_hidden()
        expect(opener).to_be_focused()
        page.keyboard.press("ArrowUp")
        expect(page.locator("#logoutButton")).to_be_focused()
        page.keyboard.press("Tab")
        expect(menu).to_be_hidden()
        open_menu(page)
        page.mouse.click(900, 300)
        expect(menu).to_be_hidden()
    finally:
        context.close()


def test_the_number_comes_without_moving_anything_and_is_there_the_next_time(browser, phase4_server):
    account = Account(settled=12)
    account.held = []
    context, page = open_app(browser, phase4_server, account)
    try:
        page.wait_for_function("() => (window.bookmarksData || []).length === 2")
        assert account.counted == 0
        open_menu(page)
        row = page.locator("#archivedChatsButton")
        expect(row).to_have_accessible_name("Archived chats")
        before = page.evaluate(PLACES)
        page.wait_for_function("() => true")
        assert len(account.held) == 1
        account.answer(account.held.pop())
        expect(number(page)).to_have_text("12")
        expect(row).to_have_accessible_name("Archived chats, 12")
        expect(number(page)).to_have_css("opacity", "1")
        assert page.evaluate(PLACES) == before
        page.keyboard.press("Escape")
        # The second time it stands in the first frame, and nobody is asked.
        assert page.evaluate("""() => { document.getElementById('accountIdentity').click();
          const node = document.querySelector('#archivedChatsButton .archive-count'); return [node.textContent, getComputedStyle(node).opacity]; }""") == ["12", "1"]
        assert account.counted == 1
        shot(page, "menu-count")
    finally:
        context.close()


def test_the_number_follows_what_is_settled_and_brought_back(browser, phase4_server):
    account = Account()
    context, page = open_app(browser, phase4_server, account)

    def settle(chat):
        row = page.locator(f'.bookmark[data-id="{chat}"]')
        row.hover()
        row.locator(".bookmark-menu-button").click()
        page.locator(".bookmark-menu").get_by_role("menuitem", name="Settle").click()
        # Those settled one after the other share a line.
        expect(page.locator("#appToasts .toast.is-shown")).to_contain_text("settled.")

    def holds(text):
        open_menu(page)
        expect(number(page)).to_have_text(text)
        label = f"Archived chats, {text}" if text else "Archived chats"
        expect(page.locator("#archivedChatsButton")).to_have_accessible_name(label)
        page.keyboard.press("Escape")
    try:
        holds("")
        settle("open1")
        holds("1")
        page.locator("#appToasts .toast.is-shown").get_by_role("button", name="Undo").click()
        expect(page.locator('.bookmark[data-id="open1"]')).to_be_visible()
        holds("")
        settle("open1")
        settle("open2")
        holds("2")
        assert account.counted == 1
        open_menu(page)
        page.locator("#archivedChatsButton").click()
        dialog = page.locator("#chatArchiveDialog")
        dialog.locator('li[data-id="open1"]').get_by_role("button", name="Unarchive").click()
        expect(dialog.locator(".chat-archive-name")).to_have_count(1)
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        holds("1")
        assert account.counted == 1
        # Another account starts with none of it.
        account.status = 500
        page.evaluate("() => window.__switchE2EUser('someone-else')")
        page.wait_for_function("() => App.authState.uid === 'someone-else'")
        with page.expect_response(lambda r: r.url.endswith("/bookmarks/archived/count") and r.status == 500):
            holds("")
        # A failed question is asked again.
        account.status = 200
        holds("1")
    finally:
        context.close()


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_a_phone_has_the_number_in_settings(browser, phase4_server, theme):
    account = Account(settled=12)
    context, page = open_app(browser, phase4_server, account, theme=theme, agent=True)
    try:
        page.set_viewport_size({"width": 390, "height": 844})
        page.locator("#toggleSidebarButton").click()
        page.locator("#editSystemPromptBtn").click()
        expect(page.locator("#settingsAccountRow")).to_be_visible()
        assert account.counted == 0
        page.locator("#settingsAccountRow").click()
        row = page.locator("#settingsArchiveRow")
        expect(row.locator(".archive-count")).to_have_text("12")
        expect(row).to_have_accessible_name("Archived chats, 12")
        assert account.counted == 1
        assert row.bounding_box()["height"] == page.locator("#settingsLogoutRow").bounding_box()["height"]
        page.wait_for_timeout(500)
        shot(page, f"settings-phone-{theme}")
    finally:
        context.close()
