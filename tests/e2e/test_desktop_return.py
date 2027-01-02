"""Desktop setup with the app's local receiver and test accounts."""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import subprocess
import time

import pytest
from playwright.sync_api import expect

from test_connect_frontend import APPS, CALL, DARK, DESKTOP, PHONE, PHONE_DARK, WINDOWS, Computer, device, open_app, opened, shot
from test_phase4_frontend import _json, _route_account_settings, phase4_server  # noqa: F401


@contextmanager
def receiver(base):
    script = """
        import {createInterface} from "node:readline";
        import {Arrival} from "./connect/arrival.mjs";
        import {readBrowser, pairingNumber} from "./connect/proof.mjs";
        const base = process.argv[1];
        const visit = new Arrival({base});
        console.log(await visit.start());
        const code = await visit.code;
        const input = createInterface({input: process.stdin});
        let matches = false;
        for await (const line of input) {
          const [outcome, spki] = line.split(" ");
          if (outcome === "compare") {
            const browser = readBrowser({spki});
            const number = browser && pairingNumber(code, browser.id);
            matches = visit.matches(code, "account-a@example.invalid", number);
            console.log(matches ? number : "unavailable");
          } else {
            visit.settle();
            console.log("settled");
          }
        }
    """
    with subprocess.Popen(["node", "--input-type=module", "-e", script, base], text=True,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as program:
        try:
            url = program.stdout.readline().strip()
            assert url.startswith(base + "/app?")
            yield url[len(base):], program
        finally:
            if program.poll() is None:
                program.terminate()


def answer(program, outcome):
    program.stdin.write(outcome + "\n")
    program.stdin.flush()
    return program.stdout.readline().strip()


def decide(computer, program, reason=""):
    """The app has decided, and the server knows how."""
    assert answer(program, "settle") == "settled"
    if reason:
        computer.reason = reason
    else:
        computer.devices.append(device())
        computer.pairing = "connected"


@pytest.mark.parametrize("language,view,agent", [
    (language, view, agent)
    for language in ("de", "en")
    for view, agent in [(DESKTOP, ""), (DARK, WINDOWS), (PHONE_DARK, WINDOWS), (PHONE, "")]
])
def test_desktop_confirmation_and_retry(browser, phase4_server, language, view, agent):
    computer = Computer()
    desktop = "PC" if agent else "Mac"
    name = f"desktop-{language}-{desktop}-{view[0]}-{view[2]}"
    confirm = "Konto bestätigen" if language == "de" else "Confirm account"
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
            assert dialog.evaluate("""element => getComputedStyle(element.querySelector('[data-focus=cancel]')).color ===
                getComputedStyle(element.querySelector('#connectTitle')).color""")
            assert page.evaluate("location.search") == ""
            shot(page, name + "-ask")
            page.keyboard.press("Enter")
            assert not attempts
            press.click()
            expect(dialog.locator("#connectTitle")).to_be_focused()
            expect(dialog.locator(".connect-retry")).to_have_text("Die Verbindung konnte nicht hergestellt werden." if language == "de" else "We couldn’t establish the connection.")
            expect(dialog).to_contain_text("selbst auf diesem Computer" if language == "de" else "yourself on this computer")
            assert len(attempts) == 1
            shot(page, name + "-retry")
            dialog.get_by_role("button", name="Erneut versuchen" if language == "de" else "Try again").click()
            expect(dialog.locator(".connect-comparison")).to_have_text(re.compile(r"^\d{4} \d{4}$"))
            page.wait_for_url(phase4_server + "/app")
            assert len(attempts) == 2 and attempts[0]["challenge"] == attempts[1]["challenge"]
            shot(page, name + "-waiting")
            key = attempts[1]["key"]
            number = answer(app, "compare " + key["spki"])
            assert number == dialog.locator(".connect-comparison").inner_text()
            check_window(browser, language, desktop, 320 if view[0] < 700 else 420, view[2], number, key["name"])
            if view[0] < 700:
                decide(computer, app, "cancelled")
                expect(dialog.locator("#connectTitle")).to_have_text("Verbindung nicht abgeschlossen" if language == "de" else "Connection not completed")
                shot(page, name + "-over")
            else:
                decide(computer, app)
                expect(dialog).to_have_attribute("data-step", "4", timeout=12000)
                assert page.evaluate("location.search") == ""
            page.goto(phase4_server + path)
            expect(dialog).to_have_attribute("data-view", "expired")
            expect(dialog).to_contain_text("schon verwendet" if language == "de" else "already been used")
            shot(page, name + "-used")
            assert len(attempts) == 2
        finally:
            context.close()


@pytest.mark.parametrize("zoom,agent", [(1, ""), (1.5, WINDOWS), (2, "")])
def test_comparison_has_room_for_the_app_and_survives_reload(browser, phase4_server, zoom, agent):
    computer = Computer()
    with receiver(phase4_server) as (path, app):
        view = (int(1280 / zoom), int(800 / zoom), "light")
        context, page = open_app(browser, phase4_server, computer, view, agent=agent, path=path)
        try:
            page.get_by_role("button", name="Konto bestätigen").click()
            number = page.locator(".connect-comparison")
            expect(number).to_be_visible()
            digits = number.inner_text()
            shot(page, f"desktop-room-{zoom}")
            right = number.evaluate("""el => {
                const range = document.createRange();
                range.selectNodeContents(el);
                return range.getBoundingClientRect().right;
            }""")
            assert right * zoom < 1280 - 460
            expect(number).to_be_in_viewport(ratio=1)
            page.add_init_script("window.__waiting = Boolean(sessionStorage.getItem('consensio.desktopCall.v1'))")
            page.reload()
            assert page.evaluate("window.__waiting")
            expect(number).to_have_text(digits, timeout=12000)
            assert computer.calls.count(("POST", "/agent/connect/pairings")) == 1
            decide(computer, app, "cancelled")
            expect(page.locator("#connectTitle")).to_have_text("Verbindung nicht abgeschlossen")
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
            first.get_by_role("button", name="Konto bestätigen").click()
            for _ in range(100):
                if pending:
                    break
                first.wait_for_timeout(50)
            assert len(pending) == 1
            second.get_by_role("button", name="Konto bestätigen").click()
            assert not computer.calls
            first.unroute("**/agent/connect/pairings")
            computer.manage(pending.pop())
            expect(first.locator(".connect-comparison")).to_be_visible()
            expect(second.locator("#connectDialog")).to_contain_text("schon verwendet")
            assert computer.calls.count(("POST", "/agent/connect/pairings")) == 1
            decide(computer, app, "cancelled")
            expect(first.locator("#connectDialog")).to_contain_text("Verbindung nicht abgeschlossen")
        finally:
            context.close()


def test_desktop_question_closes_when_the_account_changes(browser, phase4_server):
    computer = Computer()
    context, page = open_app(browser, phase4_server, computer, path=f"/app?connect=desktop&port=52431&state={CALL}{opened()}")
    try:
        dialog = page.locator("#connectDialog")
        expect(dialog.locator(".connect-identity")).to_have_text("account-a@example.invalid")
        expect(dialog.get_by_role("button", name="Konto wechseln")).to_be_visible()
        page.evaluate("() => window.__switchE2EUser('account-b')")
        expect(dialog).to_have_attribute("data-view", "expired")
        expect(dialog).to_contain_text("Dein Konto hat sich geändert")
        shot(page, "desktop-account-changed")
        assert not computer.calls
        assert page.evaluate("sessionStorage.getItem('consensio.desktopCall.v1')") is None
    finally:
        context.close()


def test_desktop_link_past_its_deadline(browser, phase4_server):
    computer = Computer()
    began = int(time.time() * 1000) - 610000
    context, page = open_app(browser, phase4_server, computer, DARK,
                             path=f"/app?connect=desktop&port=52431&state={CALL}&opened={began}")
    try:
        expect(page.locator("#connectDialog")).to_have_attribute("data-view", "expired")
        expect(page.locator("#connectDialog")).to_contain_text("Verbindungsanfrage")
        shot(page, "desktop-time")
        assert not computer.calls
    finally:
        context.close()


def test_one_app_accepts_one_browser(browser, phase4_server):
    computers = Computer(), Computer()
    with receiver(phase4_server) as (path, app):
        first, a = open_app(browser, phase4_server, computers[0], path=path)
        second, b = open_app(browser, phase4_server, computers[1], DARK, path=path, uid="account-b")
        try:
            for page, uid in [(a, "account-a"), (b, "account-b")]:
                expect(page.locator(".connect-identity")).to_have_text(uid + "@example.invalid")
            a.get_by_role("button", name="Konto bestätigen").click()
            expect(a.locator(".connect-comparison")).to_be_visible()
            b.get_by_role("button", name="Konto bestätigen").click()
            expect(b.locator("#connectTitle")).to_have_text("Dieser Link wurde schon verwendet")
            expect(b.get_by_role("button", name="Verbindungen öffnen")).to_be_visible()
            shot(b, "desktop-two-browsers")
            assert b.url == phase4_server + "/app"
            assert ("DELETE", "/agent/connect/pairings/p1") in computers[1].calls
            expect(a.locator(".connect-comparison")).to_be_visible()
            decide(computers[0], app, "cancelled")
            expect(a.locator("#connectTitle")).to_have_text("Verbindung nicht abgeschlossen")
        finally:
            first.close()
            second.close()


@pytest.mark.parametrize("language,view", [("de", DESKTOP), ("en", DARK)])
def test_the_next_step_after_the_app_has_gone(browser, phase4_server, language, view):
    """The browser shows its own error then. Back leads to a page that helps, and Reload does not ask the app twice."""
    computer = Computer()
    german = language == "de"
    with receiver(phase4_server) as (path, app):
        context, page = open_app(browser, phase4_server, computer, view, language=language, path=path)
        try:
            dialog = page.locator("#connectDialog")
            press = dialog.get_by_role("button", name="Konto bestätigen" if german else "Confirm account")
            expect(press).to_be_visible()
            app.kill()
            app.wait()
            with page.expect_event("requestfailed", lambda request: request.url.startswith("http://127.0.0.1") and "/pair?" in request.url):
                press.click()
            page.wait_for_timeout(300)
            page.go_back(wait_until="commit")
            expect(dialog).to_contain_text("nicht erreichen" if german else "couldn’t reach", timeout=20000)
            expect(dialog).to_contain_text("„Mein Konto verbinden“" if german else "“Connect my account”")
            expect(dialog.locator(".connect-comparison")).to_have_count(0)
            shot(page, f"desktop-{language}-app-gone")
            assert computer.calls.count(("POST", "/agent/connect/pairings")) == 1
            assert ("DELETE", "/agent/connect/pairings/p1") in computer.calls
            page.reload()
            page.wait_for_function("() => App.connect?.fresh() === true")
            page.wait_for_timeout(500)
            expect(page.locator("#connectDialog[open]")).to_have_count(0)
        finally:
            context.close()


@pytest.mark.parametrize("language,view", [("de", DESKTOP), ("en", DARK)])
@pytest.mark.parametrize("offered", ["1.17.20", "1.17.31"])
def test_an_older_download_leads_to_an_app_that_helps(browser, phase4_server, language, view, offered):
    computer = Computer(device(), apps={"mac": f"/files/consens-{offered}-abcdef0.dmg"})
    context, page = open_app(browser, phase4_server, computer, view, language=language, path="/app?connect=desktop-update&have=1.17.30")
    try:
        dialog = page.locator("#connectDialog")
        german, newer = language == "de", offered == "1.17.31"
        if newer:
            expect(dialog.locator("a[data-main]")).to_have_attribute("href", computer.apps["mac"])
        else:
            expect(dialog.locator("#connectTitle")).to_have_text("Noch gibt es keine neuere App" if german else "There’s no newer app yet")
            expect(dialog).to_contain_text("unverändert weiter" if german else "keeps running")
            expect(dialog.locator("a[data-main]")).to_have_count(0)
        shot(page, f"desktop-{language}-{'newer' if newer else 'none'}")
    finally:
        context.close()


@pytest.mark.parametrize("link", ["done&state=" + CALL, "mac&port=52431&state=" + "a" * 64])
def test_desktop_link_needs_its_own_request(browser, phase4_server, link):
    computer = Computer(device())
    context, page = open_app(browser, phase4_server, computer, path="/app?connect=" + link)
    try:
        dialog = page.locator("#connectDialog")
        expect(dialog).to_have_attribute("data-view", "expired")
        expect(dialog.locator("code")).to_have_count(0)
        if link.startswith("done"):
            expect(dialog.get_by_role("button", name="Verbindungen öffnen")).to_be_visible()
        else:
            expect(dialog).to_contain_text("Aktualisiere die App von consens auf diesem Computer.")
        expect(dialog).not_to_contain_text("MacBook Pro")
        shot(page, "desktop-" + link.split("&")[0])
        background = {("GET", f"/connect/d/{computer.devices[0]['id']}/{item}") for item in ("tasks", "bookmarks")}
        assert set(computer.calls) <= background
    finally:
        context.close()


def check_window(browser, language, platform, width, theme, number, browser_name):
    """Render the desktop window with its production copy and a simulated native bridge."""
    import json

    root = Path(__file__).resolve().parents[2] / "desktop"
    source = (root / "src/words.rs").read_text(encoding="utf-8")
    words = {key: json.loads(de if language == "de" else en).replace("{}", platform)
             for key, de, en in re.findall(r'^    (\w+): (".*?"), (".*?");$', source, re.MULTILINE)}
    digits = number.replace(" ", "")
    view = {
        "title": words["connect_title"], "name": "account-a@example.invalid", "text": words["compare"],
        "code": number, "next_step": words["next_step"], "back": words["pair_back"], "change_access": words["pair_change"],
        "careful": True, "busy": False, "full_access": [words["pair_full"], words["access_all"]], "choices": [
            {"title": words[f"level_{level}"], "text": words["pair_all_text" if level == "all" else f"level_{level}_text"],
             "command": f"confirm {level} test " + ("confirmed-2:" if level == "all" else "") + digits, "confirm": words["confirm_all"] if level == "all" else None}
            for level in ("own", "folder", "all")],
        "facts": [{"icon": "browser", "text": browser_name + "\n" + words["also_allowed"]}],
        "button": {"text": words["match_account"], "command": ""}, "cancel": {"text": words["cancel"], "command": "decline test"},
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
        expect(page.locator(".code")).to_have_text(number)
        expect(page.get_by_role("radio", checked=True)).to_have_count(0)
        expect(page.locator(".go")).to_be_disabled()
        page.keyboard.press("Enter")
        assert not page.evaluate("sent.some(value => value.startsWith('do '))")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.set_viewport_size({"width": width, "height": int(page.evaluate("sent[0].split(' ')[1]"))})
        expect(page.locator(".cancel")).to_be_in_viewport(ratio=1)
        name = f"desktop-window-{language}-{platform}-{width}-{theme}"
        shot(page, name)
        page.get_by_role("radio").first.click()
        expect(page.locator(".go")).to_be_enabled()
        page.wait_for_timeout(700)
        page.locator(".go").click()
        assert page.evaluate("sent.at(-1)") == f"do confirm own test {digits}"
        page.get_by_role("radio").last.click()
        page.wait_for_timeout(700)
        page.locator(".go").click()
        expect(page.locator(".back")).to_be_focused()
        expect(page.locator("h1")).to_have_text(words["pair_full"])
        expect(page.locator(".text")).to_have_text(words["access_all"])
        height = page.evaluate("sent.filter(m => m.startsWith('height ')).at(-1).split(' ')[1]")
        page.set_viewport_size({"width": width, "height": int(height)})
        shot(page, name + "-all")
        page.locator(".back").click()
        expect(page.get_by_role("radio").last).to_be_checked()
        assert page.evaluate("sent.filter(m => m.startsWith('do '))") == [f"do confirm own test {digits}"]
        page.wait_for_timeout(700)
        page.locator(".go").click()
        page.wait_for_timeout(700)
        page.locator(".go").click()
        assert page.evaluate("sent.at(-1)") == f"do confirm all test confirmed-2:{digits}"
    finally:
        context.close()


@pytest.mark.parametrize("language,view", [("de", DESKTOP), ("en", DARK), ("de", PHONE_DARK), ("en", PHONE)])
def test_steps_after_a_desktop_message(browser, phase4_server, language, view):
    computer = Computer(apps=APPS)
    computer.help = True
    with receiver(phase4_server) as (path, app):
        context, page = open_app(browser, phase4_server, computer, view, language=language, path=path)
        try:
            dialog = page.locator("#connectDialog")
            press = dialog.get_by_role("button", name="Konto bestätigen" if language == "de" else "Confirm account")
            for code, status, de, en in [
                ("too_many_computers", 409, "fünf Computer", "Five computers"),
                ("rate_limited", 429, "Zu viele Versuche", "Too many attempts"),
                ("unauthorized", 401, "erneut an", "Log in again"),
            ]:
                page.route("**/agent/connect/pairings", lambda route: _json(route, {"code": code}, status), times=1)
                press.click()
                expect(dialog).to_contain_text(de if language == "de" else en)
                expect(dialog).to_have_attribute("data-view", "expired")
                expect(dialog.locator("code, .connect-comparison")).to_have_count(0)
                shot(page, f"desktop-{language}-{view[0]}-{code}")
                page.goto(phase4_server + path)
            press.click()
            expect(dialog.locator(".connect-comparison")).to_be_visible()
            decide(computer, app, "window")
            expect(dialog).to_contain_text("nicht anzeigen" if language == "de" else "couldn’t display")
            shot(page, f"desktop-{language}-{view[0]}-window")
            expect(dialog.get_by_role("button", name="Hilfe öffnen" if language == "de" else "Open help")).to_be_visible()
        finally:
            context.close()


@pytest.mark.parametrize("language,theme", [("de", "light"), ("de", "dark"), ("en", "light"), ("en", "dark")])
def test_access_question_in_the_guide_starts_without_a_choice(browser, language, theme):
    from scripts.render_connect_guide import Shots, ROOT

    shots = Shots(browser, None, None, ROOT, ROOT / "desktop", None, None)
    for system in ("mac", "windows"):
        picture = shots.window_picture(system, language, theme)
        if folder := os.environ.get("AGENT_SCREENSHOTS"):
            Path(folder).mkdir(parents=True, exist_ok=True)
            (Path(folder) / f"confirm-{system}-{language}-{theme}.png").write_bytes(picture)
