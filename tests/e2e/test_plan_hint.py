"""The start screen's line about the user's own plans and its row in the account
menu (static/js/plan-hint.js), in the built page. The computers and the account's
settings are answered here; nothing reaches Firestore or a provider."""
import pytest
from playwright.sync_api import expect
from test_connect_frontend import APPS, DARK, DESKTOP, IPHONE, PHONE, PHONE_DARK, Computer, device, open_app, shot, suffix
from test_ios_navigation import host
from test_phase4_frontend import _json, _route_account_settings, phase4_server  # noqa: F401 - pytest finds the server here

# Where the start screen stands, without the line itself.
PLACES = """() => Object.fromEntries(['.hero-greeting-main', '.chat-input-container', '#composerStarters', '.composer-starter:not([hidden])']
  .map(selector => { const box = document.querySelector(selector).getBoundingClientRect(); return [selector, [box.x, box.y, box.width, box.height]]; }))"""


def held(computer):
    """The list of computers waits until the test lets it go: the start screen without the line."""
    waiting = []

    def routes(page):
        page.route("**/agent/connect", lambda route: waiting.append(route))

    def release():
        while waiting:
            _json(waiting.pop(), computer.state())
    return routes, release


def start(browser, server, computer, view, **options):
    return open_app(browser, server, computer, view, ready="() => App.userSettings.status().loaded", **options)


def at_rest(page):
    page.wait_for_function("() => document.querySelector('.input-section').getAnimations({ subtree: true }).every(one => one.playState !== 'running')")


@pytest.mark.parametrize("view", [DESKTOP, DARK, (1280, 660, "light"), PHONE, PHONE_DARK, (390, 664, "light"), (320, 720, "light")],
                         ids=lambda view: "x".join(map(str, view)))
def test_the_line_comes_and_goes_without_moving_anything(browser, phase4_server, view):
    computer = Computer(apps=APPS)
    routes, release = held(computer)
    context, page = start(browser, phase4_server, computer, view, extra=routes)
    hint = page.locator("#planHint")
    try:
        page.wait_for_function("() => document.body.classList.contains('single-agent-active')")
        page.wait_for_timeout(800)
        expect(hint).to_have_count(0)
        before = page.evaluate(PLACES)
        release()
        expect(hint).to_be_visible()
        expect(hint).to_contain_text("ChatGPT Free")
        expect(hint).to_contain_text("Claude Code")
        at_rest(page)
        assert page.evaluate(PLACES) == before
        assert page.evaluate("() => document.documentElement.scrollHeight <= innerHeight")
        # Clear of all of it, as wide as the field.
        box = hint.bounding_box()
        field = before[".chat-input-container"]
        assert abs(box["x"] - field[0]) < 1 and abs(box["width"] - field[2]) < 1
        for name in (".hero-greeting-main", ".chat-input-container", "#composerStarters"):
            _x, y, _width, height = before[name]
            assert box["y"] >= y + height + 8 or box["y"] + box["height"] + 8 <= y, name
        shot(page, f"abo-hinweis-{view[0]}x{view[1]}-{view[2]}")
        page.locator("#questionInput").evaluate("node => { node.value = 'Hallo'; node.dispatchEvent(new Event('input', { bubbles: true })); }")
        expect(hint).to_be_hidden()
        page.locator("#questionInput").evaluate("node => { node.value = ''; node.dispatchEvent(new Event('input', { bubbles: true })); }")
        expect(hint).to_be_visible()
        at_rest(page)
        hint.locator(".start-plans-close").click()
        expect(hint).to_be_hidden()
        at_rest(page)
        assert page.evaluate(PLACES) == before
    finally:
        context.close()


@pytest.mark.parametrize("view", [(320, 568, "light"), (1280, 560, "light")], ids=lambda view: "x".join(map(str, view)))
def test_a_window_without_room_goes_without(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Computer(apps=APPS), view)
    try:
        page.wait_for_selector("#planHint", state="attached")
        expect(page.locator("#planHint")).to_be_hidden()
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE], ids=suffix)
def test_it_leads_to_the_set_up_and_takes_a_finger(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Computer(apps=APPS, mail=True), view, handheld=view is PHONE)
    try:
        way = page.locator("#planHint .start-plans-connect")
        expect(way).to_have_accessible_name("Claude oder ChatGPT verbinden")
        if view is PHONE:
            # The whole line but its ×, and 44 px of that.
            box = page.locator(".start-plans-box").bounding_box()
            hit = "([x, y]) => document.elementFromPoint(x, y).closest('button')?.className || ''"
            assert box["height"] >= 44
            assert "start-plans-connect" in page.evaluate(hit, [box["x"] + 20, box["y"] + 3])
            assert "start-plans-close" in page.evaluate(hit, [box["x"] + box["width"] - 33, box["y"] + 4])
        way.click()
        dialog = page.locator("#connectDialog")
        expect(dialog).to_be_visible()
        expect(dialog.get_by_role("heading")).to_have_text("Verbinde Claude oder ChatGPT mit consens")
    finally:
        context.close()


def test_putting_it_away_holds_after_a_reload_and_the_menu_keeps_the_way(browser, phase4_server):
    account = {}
    context, page = open_app(browser, phase4_server, Computer(apps=APPS), extra=lambda page: account.update(_route_account_settings(page)))
    hint = page.locator("#planHint")
    try:
        close = page.get_by_role("button", name="Nicht mehr anzeigen")
        close.focus()
        page.keyboard.press("Enter")
        expect(hint).to_be_hidden()
        expect(page.locator("#questionInput")).to_be_focused()
        page.wait_for_function("() => !App.userSettings.status().pending.length")
        assert {"plan_hint_hidden": True} in account["patches"] and not account["rejected"]
        # Another browser of the account: only the account knows.
        page.evaluate("() => localStorage.removeItem('consensio.planHintHidden.v1')")
        page.reload()
        page.wait_for_function("() => App.connect?.fresh() && App.userSettings.status().loaded && App.later.ready('plan-hint')")
        page.wait_for_timeout(400)
        expect(hint).to_have_count(0)
        page.locator("#accountIdentity").click()
        row = page.locator("#emailPopup").get_by_role("menuitem", name="Claude oder ChatGPT verbinden")
        expect(row).to_be_visible()
        shot(page, "abo-hinweis-konto-menue")
        page.keyboard.press("End")
        page.keyboard.press("ArrowUp")
        page.keyboard.press("ArrowUp")
        expect(row).to_be_focused()
        page.keyboard.press("Enter")
        expect(page.locator("#emailPopup")).to_be_hidden()
        expect(page.locator("#connectDialog")).to_be_visible()
    finally:
        context.close()


@pytest.mark.parametrize("computer", [Computer(device(), apps=APPS), Computer(device(online=False), apps=APPS), Computer(access=())],
                         ids=["connected", "off", "no-plans"])
def test_who_has_a_computer_or_no_plan_sees_nothing_of_it(browser, phase4_server, computer):
    context, page = open_app(browser, phase4_server, computer, ready="() => App.userSettings.status().loaded && App.planAccess")
    try:
        page.wait_for_timeout(1200)
        expect(page.locator("#planHint")).to_have_count(0)
        page.locator("#accountIdentity").click()
        expect(page.locator("#logoutButton")).to_be_visible()
        expect(page.locator(".start-plans-row")).to_have_count(0)
    finally:
        context.close()


def test_a_temporary_chat_goes_without(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(apps=APPS))
    try:
        expect(page.locator("#planHint")).to_be_visible()
        page.locator("#temporaryChatButton").click()
        expect(page.locator("#planHint")).to_be_hidden()
        page.locator("#temporaryChatButton").click()
        expect(page.locator("#planHint")).to_be_visible()
    finally:
        context.close()


def test_the_iphone_app_starts_with_its_field_alone(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(apps=APPS), PHONE, agent=IPHONE, before=host())
    try:
        assert page.evaluate("() => Boolean(App.native)")
        page.wait_for_function("() => App.later.ready('plan-hint')")
        page.wait_for_timeout(300)
        expect(page.locator("#planHint")).to_have_count(0)
    finally:
        context.close()
