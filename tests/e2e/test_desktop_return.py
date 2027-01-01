"""Desktop setup with the app's local receiver and test accounts."""
from contextlib import contextmanager
import subprocess
import time
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect

from test_connect_frontend import CALL, DARK, DESKTOP, PHONE, PHONE_DARK, WINDOWS, Computer, device, open_app, shot
from test_phase4_frontend import _json, _route_account_settings, phase4_server  # noqa: F401


@contextmanager
def receiver(base):
    script = """
        import {Arrival} from "./connect/arrival.mjs";
        const base = process.argv[1];
        const visit = new Arrival({base});
        console.log(await visit.start());
        await visit.code;
        process.stdin.once("data", data => visit.settle(String(data).trim() === "done"
          ? {to: base + "/app?connect=done&state=" + visit.state} : {over:true}));
    """
    with subprocess.Popen(["node", "--input-type=module", "-e", script, base], text=True,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as program:
        try:
            url = program.stdout.readline().strip()
            assert url.startswith(base + "/app?")
            yield url[len(base):], program.stdin
        finally:
            if program.poll() is None:
                program.terminate()


def answer(pipe, outcome):
    pipe.write(outcome + "\n")
    pipe.flush()


@pytest.mark.parametrize("language,view,agent", [
    (language, view, agent)
    for language in ("de", "en")
    for view, agent in [(DESKTOP, ""), (DARK, WINDOWS), (PHONE_DARK, WINDOWS), (PHONE, "")]
])
def test_desktop_confirmation_and_retry(browser, phase4_server, language, view, agent):
    computer = Computer()
    desktop = "PC" if agent else "Mac"
    name = f"desktop-{language}-{desktop}-{view[0]}-{view[2]}"
    confirm = f"Diesen {desktop} verbinden" if language == "de" else f"Connect this {desktop}"
    attempts = []

    def make(route):
        attempts.append(route.request.post_data_json)
        if len(attempts) == 1:
            return _json(route, {"code": "unavailable"}, 503)
        return computer.manage(route)

    with receiver(phase4_server) as (path, app):
        context, page = open_app(browser, phase4_server, computer, view, language=language, agent=agent, path=path,
                                 extra=lambda p: p.route("**/agent/connect/pairings", make))
        try:
            page.set_extra_http_headers({"Accept-Language": language})
            dialog = page.locator("#connectDialog")
            press = dialog.get_by_role("button", name=confirm)
            expect(press).to_be_in_viewport(ratio=1)
            expect(dialog.locator("#connectTitle")).to_be_focused()
            expect(dialog.locator(".connect-identity")).to_have_text("account-a@example.invalid")
            assert page.evaluate("location.search") == ""
            shot(page, name + "-ask")
            page.keyboard.press("Enter")
            assert not attempts
            press.click()
            expect(dialog.locator("#connectTitle")).to_be_focused()
            expect(dialog).to_contain_text("noch einmal" if language == "de" else "try again")
            assert len(attempts) == 1
            shot(page, name + "-retry")
            press.click()
            page.wait_for_url("**/wait")
            expect(page.locator("main")).to_contain_text("consens")
            assert len(attempts) == 2 and attempts[0]["challenge"] == attempts[1]["challenge"]
            shot(page, name + "-waiting")
            if view[0] < 700:
                answer(app, "over")
                expect(page.locator("h1")).to_have_text("Verbindung nicht abgeschlossen" if language == "de" else "Connection not completed")
                shot(page, name + "-over")
            else:
                computer.devices.append(device())
                computer.pairing = "connected"
                answer(app, "done")
                expect(dialog).to_have_attribute("data-step", "4", timeout=12000)
                assert page.evaluate("location.search") == ""
            page.goto(phase4_server + path)
            expect(dialog).to_have_attribute("data-view", "expired")
            expect(dialog).to_contain_text("schon verwendet" if language == "de" else "already been used")
            shot(page, name + "-used")
            assert len(attempts) == 2
        finally:
            context.close()


def test_two_tabs_share_one_desktop_confirmation(browser, phase4_server):
    computer = Computer()
    with receiver(phase4_server) as (path, app):
        context, first = open_app(browser, phase4_server, computer, path=path)
        try:
            second = context.new_page()
            _route_account_settings(second)
            for pattern, handler in computer.routes().items():
                second.route(pattern, handler)
            second.goto(phase4_server + path)
            for page in [first, second]:
                expect(page.locator("#connectDialog")).to_have_attribute("data-view", "ask")
            pending = []
            first.route("**/agent/connect/pairings", lambda route: pending.append(route))
            first.get_by_role("button", name="Diesen Mac verbinden").click()
            for _ in range(100):
                if pending:
                    break
                first.wait_for_timeout(50)
            assert len(pending) == 1
            second.get_by_role("button", name="Diesen Mac verbinden").click()
            assert not computer.calls
            computer.manage(pending.pop())
            first.wait_for_url("**/wait")
            expect(second.locator("#connectDialog")).to_contain_text("schon verwendet")
            assert computer.calls == [("POST", "/agent/connect/pairings")]
            answer(app, "over")
            expect(first.locator("h1")).to_be_visible()
        finally:
            context.close()


def test_desktop_question_closes_when_the_account_changes(browser, phase4_server):
    computer = Computer()
    context, page = open_app(browser, phase4_server, computer, path=f"/app?connect=desktop&port=52431&state={CALL}")
    try:
        dialog = page.locator("#connectDialog")
        expect(dialog.locator(".connect-identity")).to_have_text("account-a@example.invalid")
        expect(dialog.get_by_role("button", name="Konto wechseln")).to_be_visible()
        page.evaluate("() => window.__switchE2EUser('account-b')")
        expect(dialog).to_be_hidden()
        expect(page.locator("#appToasts")).to_contain_text("Dein Konto hat sich geändert")
        shot(page, "desktop-account-changed")
        assert not computer.calls
        assert page.evaluate("sessionStorage.getItem('consensio.desktopCall.v1')") is None
    finally:
        context.close()


def test_desktop_link_past_its_deadline(browser, phase4_server):
    computer = Computer()
    opened = int(time.time() * 1000) - 610000
    context, page = open_app(browser, phase4_server, computer, DARK,
                             path=f"/app?connect=desktop&port=52431&state={CALL}&opened={opened}")
    try:
        expect(page.locator("#appToasts")).to_contain_text("Verbindungsanfrage")
        expect(page.locator("#connectDialog")).to_be_hidden()
        shot(page, "desktop-time")
        assert not computer.calls
    finally:
        context.close()


def test_one_app_accepts_one_browser(browser, phase4_server):
    with receiver(phase4_server) as (path, app):
        first, a = open_app(browser, phase4_server, Computer(), path=path)
        second, b = open_app(browser, phase4_server, Computer(), DARK, path=path, uid="account-b")
        try:
            for page, uid in [(a, "account-a"), (b, "account-b")]:
                expect(page.locator(".connect-identity")).to_have_text(uid + "@example.invalid")
                page.set_extra_http_headers({"Accept-Language": "de"})
            a.get_by_role("button", name="Diesen Mac verbinden").click()
            a.wait_for_url("**/wait")
            b.get_by_role("button", name="Diesen Mac verbinden").click()
            b.wait_for_url("**/over")
            expect(b.locator("h1")).to_have_text("Dieser Link wurde schon verwendet")
            expect(b.locator("main")).to_contain_text("Mach in der App von consens")
            shot(b, "desktop-two-browsers")
            assert urlsplit(a.url).path == "/wait"
            answer(app, "over")
            expect(a.locator("h1")).to_have_text("Verbindung nicht abgeschlossen")
        finally:
            first.close()
            second.close()


@pytest.mark.parametrize("link", ["done&state=" + CALL, "mac&port=52431&state=" + "Z" * 40])
def test_desktop_link_needs_its_own_request(browser, phase4_server, link):
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer, path="/app?connect=" + link)
    try:
        dialog = page.locator("#connectDialog")
        expect(dialog).to_have_attribute("data-view", "expired")
        expect(dialog.locator("code, [data-main]")).to_have_count(0)
        expect(dialog).not_to_contain_text("MacBook Pro")
        shot(page, "desktop-" + link.split("&")[0])
        background = {("GET", f"/connect/d/{computer.devices[0]['id']}/{item}") for item in ("tasks", "bookmarks")}
        assert set(computer.calls) <= background
    finally:
        context.close()


@pytest.mark.parametrize("language,platform,width,theme", [
    (language, platform, width, theme)
    for language in ("de", "en")
    for width in (320, 420)
    for platform, theme in [("Mac", "light"), ("PC", "dark")]
])
def test_desktop_window_needs_an_access_choice(browser, language, platform, width, theme):
    """Render the desktop window with its production copy and a simulated native bridge."""
    import json
    from pathlib import Path
    import re

    root = Path(__file__).resolve().parents[2] / "desktop"
    source = (root / "src/words.rs").read_text(encoding="utf-8")
    words = {key: json.loads(de if language == "de" else en).replace("{}", platform)
             for key, de, en in re.findall(r'^    (\w+): (".*?"), (".*?");$', source, re.MULTILINE)}
    view = {
        "title": words["connect_title"], "name": "alex@example.invalid", "text": words["right_account"],
        "careful": False, "busy": False, "full_access": [words["pair_full"], words["pair_full_text"]], "choices": [
            {"title": words[f"pair_{level}"], "text": words[f"pair_{level}_text"],
             "command": f"confirm {level} test", "confirm": words["confirm_all"] if level == "all" else None}
            for level in ("all", "folder", "own")],
        "facts": [{"icon": "browser", "text": words["also_allowed"] + (" Mac, Safari" if platform == "Mac" else " PC, Edge")}],
        "button": {"text": words["connect"], "command": ""}, "cancel": {"text": words["cancel"], "command": "decline test"},
    }
    context = browser.new_context(viewport={"width": width, "height": 800}, color_scheme=theme)
    try:
        page = context.new_page()
        page.evaluate("""({view,platform}) => {
            Object.defineProperty(navigator, 'platform', {value: platform});
            window.first = view;
            window.sent = [];
            window.ipc = {postMessage: value => window.sent.push(value)};
        }""", {"view": view, "platform": platform})
        page.add_style_tag(path=str(root / "ui/page.css"))
        page.add_script_tag(path=str(root / "ui/page.js"))
        expect(page.get_by_role("radio", checked=True)).to_have_count(0)
        expect(page.locator(".go")).to_be_disabled()
        page.keyboard.press("Enter")
        assert not page.evaluate("sent.some(value => value.startsWith('do '))")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.set_viewport_size({"width": width, "height": int(page.evaluate("sent[0].split(' ')[1]"))})
        expect(page.locator(".cancel")).to_be_in_viewport(ratio=1)
        name = f"desktop-window-{language}-{platform}-{width}-{theme}"
        shot(page, name)
        page.get_by_role("radio").last.click()
        expect(page.locator(".go")).to_be_enabled()
        page.locator(".go").click()
        assert page.evaluate("sent.at(-1)") == "do confirm own test"
        page.get_by_role("radio").first.click()
        page.locator(".go").click()
        expect(page.locator(".cancel")).to_be_focused()
        expect(page.locator("h1")).to_have_text(words["pair_full"])
        expect(page.locator(".text")).to_have_text(words["pair_full_text"])
        height = page.evaluate("sent.filter(m => m.startsWith('height ')).at(-1).split(' ')[1]")
        page.set_viewport_size({"width": width, "height": int(height)})
        shot(page, name + "-all")
    finally:
        context.close()
